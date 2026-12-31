"""End-to-end scheduler tests with a disposable local PostgreSQL cluster."""

from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deploy.host import free_slots


def metrics(url):
    with urlopen(url + "/metrics", timeout=5) as response:
        return {name: float(value) for name, value in
                (line.split() for line in response.read().decode().splitlines()
                 if line.startswith("uplink_"))}


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def call(url, path, data=None, key=None, method=None, expected=200):
    headers = {"Content-Type": "application/json"}
    if key:
        headers = {"Idempotency-Key": key, "Content-Type": "application/yaml"}
    if data is not None:
        data = (data if isinstance(data, str) else json.dumps(data)).encode()
    try:
        with urlopen(Request(url + path, data, headers, method=method), timeout=15) as response:
            status, body = response.status, response.read()
    except HTTPError as exc:
        with exc:
            status, body = exc.code, exc.read()
    if status not in (expected if isinstance(expected, tuple) else (expected,)):
        raise AssertionError((path, status, body[:800]))
    if status == 200 and body:
        return json.loads(body)


def wait_for(check, seconds=45):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := check():
            return result
        time.sleep(.2)
    raise TimeoutError("condition not reached")


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(6)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


class Service(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stack = ExitStack()
        cls.addClassCleanup(cls.stack.close)
        tmp = Path(cls.stack.enter_context(tempfile.TemporaryDirectory()))
        password = secrets.token_hex(24)
        (tmp / "secret").write_text(password)
        db_port = port()
        cls.env = dict(os.environ, UPLINK_USER="tester", UPLINK_PASSWORD=password,
                       UPLINK_DB=f"jdbc:postgresql://127.0.0.1:{db_port}/postgres")
        subprocess.run(["initdb", "-D", tmp / "pg", "-U", "tester", "--auth=scram-sha-256",
                        "--pwfile", tmp / "secret", "--no-sync", "--no-locale", "-E", "UTF8"],
                       check=True, stdout=subprocess.DEVNULL)
        ctl = ["pg_ctl", "-D", tmp / "pg"]
        subprocess.run([*ctl, "-o", f"-k {tmp} -h 127.0.0.1 -p {db_port} -c jit=off",
                        "-l", "build/postgres.log", "-w", "start"], check=True)
        cls.stack.callback(subprocess.run, [*ctl, "-m", "fast", "-w", "stop"], check=True)

    def service(self, lease=8):
        number = port()
        url = f"http://127.0.0.1:{number}"
        log = self.enterContext(open(f"build/scheduler-{number}.log", "w"))
        child = subprocess.Popen(["java", "-jar", "backend/target/scheduler-0.1.0.jar",
                                  f"--server.port={number}", f"--uplink.lease-seconds={lease}"],
                                 env=self.env, stdout=log, stderr=subprocess.STDOUT)
        self.addCleanup(stop, child)

        def ready():
            if child.poll() is not None:
                raise RuntimeError(f"see {log.name}")
            try:
                call(url, "/experiments/00000000-0000-0000-0000-000000000000", expected=404)
                return True
            except URLError:
                return False
        wait_for(ready, 90)
        return url, child

    def submit(self, url, key, policies):
        definition = json.loads(subprocess.check_output(
            ["python3", "-m", "experiments.protocol", "plan"],
            input=subprocess.check_output(["python3", "-m", "experiments", "export",
                                           "experiments/scenarios/quick.yaml"])))["definition"]
        definition.update(queue_policies=policies, repetitions=1)
        definition["link_profile"]["windows"]["drop"]["stage_seconds"] = 1
        data = yaml.safe_dump(definition)
        response = call(url, "/experiments", data, key)
        self.assertEqual(call(url, "/experiments", data, key), response)
        call(url, "/experiments", data + "\n", key, expected=409)
        return "/experiments/" + response["id"]

    def worker(self, url, name, *others, slots=1):
        child = subprocess.Popen(["build/uplink-worker", url, name, *others],
                                 env=dict(os.environ, UPLINK_SLOTS=str(slots)))
        self.addCleanup(stop, child)
        return child

    def test_claim_race(self):
        # No Linux network privileges required. Race two real scheduler processes.
        urls, servers = zip(self.service(lease=3), self.service(lease=3))
        path = self.submit(urls[0], "claim-race", ["fifo"])
        self.assertEqual(metrics(urls[1])["uplink_pending"], 1)
        barrier = threading.Barrier(2)

        def claim(i):
            barrier.wait(timeout=5)
            request = Request(urls[i] + "/work/claim", json.dumps({"worker": f"r{i}"}).encode(),
                              {"Content-Type": "application/json"})
            with urlopen(request, timeout=5) as response:
                return response.status

        with ThreadPoolExecutor(2) as pool:
            statuses = list(pool.map(claim, (0, 1)))
        self.assertEqual(sorted(statuses), [200, 204])
        winner = statuses.index(200)
        survivor = urls[1 - winner]
        stop(servers[winner])
        start = time.monotonic()
        job = wait_for(lambda: call(survivor, "/work/claim", dict(worker="replacement"),
                                    expected=(200, 204)), 10)
        self.assertEqual(job["attempt"], 2)
        self.assertEqual(metrics(survivor)["uplink_running"], 1)
        call(survivor, f"/work/{job['id']}/heartbeat",
             dict(worker=f"r{winner}", attempt=1), expected=409)
        call(survivor, path, method="DELETE")
        print(f"Reclaimed {time.monotonic()-start:.3f}s after scheduler exit")

    def test_result_takeover(self):
        # Use the recorded FIFO trial and its rate-change log so CI only needs
        # HTTP clients, two worker identities and a real scheduler/database.
        replay = json.loads(Path("frontend/public/replays/drop.json").read_bytes())
        trial = next(t for t in replay["trials"] if t["policy"] == "fifo" and t["repetition"] == 1)
        definition = dict(replay["definition"], queue_policies=["fifo"], repetitions=1)
        evidence = dict(raw=json.dumps(trial["raw"]), events=(
            "rate_mbit=4 scheduled_s=2 requested_us=2000107 applied_us=2001761\n"
            "rate_mbit=12 scheduled_s=4 requested_us=4000183 applied_us=4001926\n"
        ))
        url, _ = self.service(lease=3)
        experiment = call(url, "/experiments", yaml.safe_dump(definition), "result-takeover")
        path = "/experiments/" + experiment["id"]
        first = call(url, "/work/claim", dict(worker="a"))
        second = wait_for(lambda: call(url, "/work/claim", dict(worker="b"), expected=(200, 204)), 12)
        self.assertEqual(first["id"], second["id"])
        self.assertEqual((first["attempt"], second["attempt"]), (1, 2))
        endpoint = f"/work/{first['id']}/result"
        late = dict(worker="a", attempt=1, evidence=evidence)
        current = dict(worker="b", attempt=2, evidence=evidence)
        call(url, endpoint, late, expected=409)
        self.assertEqual(call(url, path + "/results"), [])
        receipt = call(url, endpoint, current)
        self.assertEqual(call(url, endpoint, current), receipt)
        reordered = dict(current, evidence=dict(reversed(evidence.items())))
        self.assertEqual(call(url, endpoint, reordered), receipt)
        call(url, endpoint, late, expected=409)
        conflict = dict(current, evidence=dict(evidence, events=evidence["events"] + "changed"))
        call(url, endpoint, conflict, expected=409)
        saved, = call(url, path + "/results")
        self.assertEqual(saved["receipt"], receipt["receipt"])
        self.assertEqual(saved["evidence"], evidence)
        history = call(url, path)["trials"][0]["history"]
        self.assertEqual([a["outcome"] for a in history], ["expired", "accepted"])
        self.assertIsNotNone(history[0]["rejected_at"])

    def test_lost_response(self):
        url, _ = self.service()
        path = self.submit(url, "lost-response", ["fifo"])
        committed = []

        class DropReply(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                reply = call(url, self.path, body, expected=(200, 204))
                if self.path.endswith("/result"):
                    committed.append(reply)
                    if len(committed) == 1:
                        self.close_connection = True
                        return
                if reply is None:
                    self.send_response(204)
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())

        proxy = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), DropReply))
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        self.addCleanup(proxy.shutdown)
        worker = self.worker(f"http://127.0.0.1:{proxy.server_port}", "retry")
        wait_for(lambda: len(committed) >= 2)
        stop(worker)
        result, = call(url, path + "/results")
        self.assertEqual(committed, [{"receipt": result["receipt"]}] * 2)
        self.assertEqual(call(url, path)["trials"][0]["attempt"], 1)

    def test_takeover(self):
        first, server = self.service(lease=3)
        second, _ = self.service(lease=3)
        before = metrics(second)
        path = self.submit(first, "takeover", ["fifo"])
        a = self.worker(first, "a", second, slots=2)

        def state():
            return call(second, path)["trials"][0]
        wait_for(lambda: state()["owner"] == "a")
        wait_for(lambda: Path(f"/proc/{a.pid}/task/{a.pid}/children").read_text().strip())
        a.send_signal(signal.SIGSTOP)  # management frozen, native traffic continues
        try:
            self.worker(second, "b", first, slots=2)
            wait_for(lambda: state()["owner"] == "b")
            stop(server)
            accepted, = wait_for(lambda: call(second, path + "/results"))
        finally:
            a.send_signal(signal.SIGCONT)
        wait_for(lambda: state()["history"][0].get("rejected_at"))
        self.assertEqual([h["outcome"] for h in state()["history"]], ["expired", "accepted"])
        snapshot = state()
        endpoint = f"/work/{snapshot['id']}/result"
        body = dict(worker="b", attempt=2, evidence=accepted["evidence"].copy())
        receipt = call(second, endpoint, body)
        self.assertEqual(receipt["receipt"], accepted["receipt"])
        body["evidence"]["events"] += "changed"
        call(second, endpoint, body, expected=409)
        self.assertEqual(call(second, path + "/results"), [accepted])
        after = metrics(second)
        self.assertEqual(after["uplink_expired_attempts"], before["uplink_expired_attempts"] + 1)
        self.assertEqual(after["uplink_rejected_attempts"], before["uplink_rejected_attempts"] + 2)
        self.assertGreater(after["uplink_last_recovery_seconds"], 0)
        print("Reassignment to acceptance (s):", after["uplink_last_recovery_seconds"])
        if target := os.environ.get("UPLINK_CAPTURE_TAKEOVER"):
            # Keep the first rejection timestamp, before the conflicting retry.
            snapshot["accepted"] = accepted["accepted"]
            snapshot["result_count"] = 1
            Path(target).write_text(json.dumps(snapshot, indent=2), encoding="utf-8")

    def test_host_limit(self):
        first, _ = self.service()
        second, _ = self.service()
        path = self.submit(first, "slots", ["fifo", "prio"])
        self.worker(first, "slot-a")
        self.worker(second, "slot-b")
        wait_for(lambda: len(call(second, path + "/results")) == 2)
        # Idle workers should release their lock during poll backoff.
        samples = []
        for _ in range(15):
            time.sleep(.04)
            samples.append(free_slots(1))
        self.assertGreater(sum(samples), 7)
        one, two = call(first, path)["trials"]
        self.assertLessEqual(one["history"][0]["ended"], two["history"][0]["started"])

    @unittest.skipUnless(Path("build/uplink-shared").exists(), "requires UPLINK_GATEWAYS")
    def test_shared_uplink(self):
        url, _ = self.service()
        definition = yaml.safe_load(subprocess.check_output(
            ["python3", "-m", "experiments", "export", "experiments/scenarios/shared.yaml"]))
        definition["allocation_policies"] = ["weighted_demand"]
        definition["controller_fault"] = "restart_and_delay"
        experiment = call(url, "/experiments", yaml.safe_dump(definition), "shared")
        path = "/experiments/" + experiment["id"]
        self.worker(url, "gateway-worker")
        result, = wait_for(lambda: call(url, path + "/results"), 85)
        self.assertEqual([g["sent"] for g in result["metrics"]["gateways"]], [600, 600])
        raw = json.loads(result["evidence"]["raw"])
        for gateway, metrics in zip(raw["gateways"], result["metrics"]["gateways"], strict=True):
            changes = gateway["decisions"]
            self.assertTrue(any(d["installed_kbit"] == 1000 and d["kind"] == "fallback" for d in changes))
            lag = max(d["applied_us"] - d["expires_us"] for d in changes if d["kind"] == "fallback")
            self.assertEqual(metrics["max_fallback_lag_ms"], lag / 1000)
            self.assertEqual(changes[-1]["generation"], 2)
            stale = next(d for d in changes if d["kind"] == "rejected")
            self.assertLess(stale["rejected_version"], stale["version"])
            self.assertGreater(stale["rejected_kbit"], stale["installed_kbit"])
            self.assertGreater(stale["rejected_expiry_us"], stale["us"])
        self.assertGreater(result["metrics"]["above_ms"], 0)

    def test_restart(self):
        url, server = self.service()
        call(url, "/experiments", "invalid: true", "bad", expected=400)
        done = self.submit(url, "once", ["fifo"])
        worker = self.worker(url, "local")
        evidence = wait_for(lambda: call(url, done + "/results"))
        self.assertEqual(evidence[0]["metrics"]["sent"], 150)
        stop(worker)
        pending = self.submit(url, "later", ["prio", "drr"])
        stop(server)
        url, _ = self.service()
        self.assertEqual(call(url, done + "/results"), evidence)
        self.assertEqual([t["state"] for t in call(url, pending)["trials"]], ["pending"] * 2)
        self.worker(url, "restarted")
        wait_for(lambda: len(call(url, pending + "/results")) == 2)
        cancelled = self.submit(url, "cancel", ["fifo"])
        wait_for(lambda: call(url, cancelled)["trials"][0]["state"] == "running")
        self.assertEqual(call(url, cancelled, method="DELETE")["trials"][0]["state"], "cancelled")
        self.assertEqual(call(url, cancelled + "/results"), [])


if __name__ == "__main__":
    unittest.main()
