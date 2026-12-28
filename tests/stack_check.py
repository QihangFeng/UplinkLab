"""Smoke-test a running local Compose deployment from the Linux worker host."""
import json
import subprocess
from urllib.parse import urlencode
from urllib.request import urlopen
import uuid

from service_check import call, metrics, stop, wait_for


def query(expr):
    url = "http://127.0.0.1:9090/api/v1/query?" + urlencode({"query": expr})
    with urlopen(url, timeout=5) as response:
        return json.load(response)["data"]["result"]


def main():
    first, second = ("http://127.0.0.1:8080", "http://127.0.0.1:8081")
    if any(metrics(first)["uplink_" + field] for field in ("pending", "running")):
        raise RuntimeError("Use an idle local stack")
    dashboard = call("http://127.0.0.1:3000", "/api/dashboards/uid/uplinklab")["dashboard"]
    for panel in dashboard["panels"]:
        for target in panel["targets"]:
            query(target["expr"])
    targets = query('up{job="uplinklab"}')
    if len(targets) != 2 or any(t["value"][1] != "1" for t in targets):
        raise RuntimeError("Both schedulers must be healthy in Prometheus")
    data = subprocess.check_output(["python3", "-m", "experiments", "export",
                                    "experiments/scenarios/quick.yaml"], text=True)
    path = "/experiments/" + call(first, "/experiments", data, str(uuid.uuid4()))["id"]
    print(path, flush=True)
    children = []
    try:
        children.append(subprocess.Popen(["python3", "deploy/host.py"]))
        children.append(subprocess.Popen(["build/uplink-worker", second, "stack-check", first]))
        wait_for(lambda: query("max(uplink_slots)") and query("max(uplink_running) > 0"), 25)
        wait_for(lambda: all(t["state"] == "completed" for t in
                             call(first, path)["trials"]), 180)
        results = call(second, path + "/results")
        if len(results) != 6 or any(r["metrics"]["sent"] != 300 for r in results):
            raise RuntimeError("Unexpected trial matrix")
        print("Six results, both schedulers, native worker, host sampler and dashboard verified.")
    except BaseException:
        call(first, path, method="DELETE")
        raise
    finally:
        for child in children:
            stop(child)


if __name__ == "__main__":
    main()
