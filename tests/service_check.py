"""End-to-end scheduler tests with a disposable local PostgreSQL cluster."""

from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import socket
import signal
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import yaml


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
    if status != expected:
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

    def test_takeover(self):
        first, server = self.service(lease=3)
        second, _ = self.service(lease=3)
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
        body = dict(worker="b", attempt=2, evidence=dict(sorted(accepted["evidence"].items())))
        receipt = call(second, endpoint, body)
        self.assertEqual(receipt["receipt"], accepted["receipt"])
        body["evidence"]["events"] += "changed"
        call(second, endpoint, body, expected=409)
        self.assertEqual(call(second, path + "/results"), [accepted])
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
        for gateway in raw["gateways"]:
            changes = gateway["decisions"]
            self.assertTrue(any(d["installed_kbit"] == 1000 and d["kind"] == "fallback" for d in changes))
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
