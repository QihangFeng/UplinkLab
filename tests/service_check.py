"""End-to-end scheduler tests with a disposable local PostgreSQL cluster."""

from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import socket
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

    def worker(self, url, name):
        child = subprocess.Popen(["build/uplink-worker", url, name])
        self.addCleanup(stop, child)
        return child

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
