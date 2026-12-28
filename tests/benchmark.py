"""Run matched concurrency blocks on a private scheduler. Run from the repository root."""
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import random
import subprocess
import sys
import time
import unittest
from urllib.request import urlopen
import uuid

import yaml
import service_check as harness

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deploy.host import sample, send
from experiments.__main__ import environment


def instant(value):
    return datetime.fromisoformat(value).timestamp()


def describe(status, results):
    rows = []
    peak = 0
    for trial in status["trials"]:
        for attempt in trial["history"]:
            start = instant(attempt["started"])
            peak = max(peak, sum(instant(a["started"]) <= start < instant(a["ended"])
                                 for t in status["trials"] for a in t["history"]))
    for result in results:
        metrics = result["metrics"]
        data = json.loads(result["evidence"]["raw"])
        lag = sorted(a["sent_us"] - a["seq"] * 20000 for a in data["alarms"])
        rows.append(dict(policy=result["spec"]["trial"]["policy"],
                         misses=metrics["sent"] - metrics["on_time"],
                         p99_ms=metrics["p99"], mbps=round(metrics["goodput"], 4),
                         send_p99_us=lag[(99 * len(lag) - 1) // 100]))
    # Measure database submission through the last recorded attempt, excluding poll delay.
    duration = max(instant(a["ended"]) for t in status["trials"]
                   for a in t["history"]) - instant(status["created"])
    valid = len(rows) == 3 and all(t["attempt"] == 1 for t in status["trials"])
    return dict(seconds=round(duration, 3), per_minute=round(60 * len(rows) / duration, 2),
                peak=peak, valid=valid, attempts=sum(t["attempt"] for t in status["trials"]),
                results=rows)


class Benchmark(harness.Service):
    def study(self):
        folder = Path("runs") / str(uuid.uuid4())
        folder.mkdir(parents=True)
        print(folder, flush=True)
        url, _ = self.service(lease=12)
        meta = environment(Path("build/uplink-trial"))
        meta["worker_sha256"] = hashlib.sha256(Path("build/uplink-worker").read_bytes()).hexdigest()
        meta["scheduler_sha256"] = hashlib.sha256(Path("backend/target/scheduler-0.1.0.jar").read_bytes()).hexdigest()
        meta["python_implementation"] = platform.python_implementation()
        meta["logical_cpus"] = len(os.sched_getaffinity(0))
        (folder / "environment.json").write_text(json.dumps(meta, indent=2))
        definition = yaml.safe_load(subprocess.check_output(
            ["python3", "-m", "experiments", "export", "experiments/scenarios/quick.yaml"]))
        definition["repetitions"] = 1
        definition["link_profile"]["windows"]["drop"]["stage_seconds"] = 1
        output = folder / "blocks.jsonl"
        rng = random.Random(42)
        for rep in range(3):
            definition["seed"] = 42 + rep
            cells = [(1, False), (1, True), (2, True), (3, True)]
            rng.shuffle(cells)
            for slots, monitored in cells:
                key = f"{rep}-{slots}-{int(monitored)}"
                path = "/experiments/" + harness.call(url, "/experiments", yaml.safe_dump(definition), key)["id"]
                workers = []
                samples = []
                try:
                    for i in range(3):
                        workers.append(self.worker(url, f"bench-{i}", slots=slots))
                    start = due = time.monotonic()
                    while True:
                        status = harness.call(url, path)
                        if all(t["state"] in ("completed", "failed") for t in status["trials"]):
                            break
                        if time.monotonic() > start + 100:
                            raise TimeoutError(path)
                        if monitored and time.monotonic() >= due:
                            data = sample(slots, time.monotonic() - due)
                            send(url, data)
                            with urlopen(url + "/metrics", timeout=3) as response:
                                samples.append(response.read().decode())
                            due += 1
                        time.sleep(.2)
                finally:
                    for worker in workers:
                        harness.stop(worker)
                results = harness.call(url, path + "/results")
                raw = json.dumps(dict(status=status, results=results, samples=samples)).encode()
                (folder / (key + ".json")).write_bytes(raw)
                row = dict(seed=definition["seed"], slots=slots, monitored=monitored,
                           sha256=hashlib.sha256(raw).hexdigest(), **describe(status, results))
                print(key, row["valid"], row["seconds"], flush=True)
                with output.open("a") as f:
                    print(json.dumps(row), file=f)


if __name__ == "__main__":
    suite = unittest.TestSuite([Benchmark("study")])
    sys.exit(not unittest.TextTestRunner().run(suite).wasSuccessful())
