"""Local service bridge. Only embedded profiles are allowed over HTTP."""

import json
import sys

import yaml

from .__main__ import arguments
from .definition import duration, resolve, schedule
from .report import analyze


def plan(raw):
    config = resolve(raw)
    windows = config["link_profile"]["windows"]
    trials = [dict(trial=t, scenario=config["scenario"], seconds=duration(windows[t["window"]]), args=arguments(config, t))
              for t in schedule(config)]
    return {"definition": config, "trials": trials}


def verify(request):
    evidence = request["evidence"]
    return analyze(request["definition"], request["spec"]["trial"],
                   evidence["raw"].encode(), evidence["events"].encode())


if __name__ == "__main__":
    try:
        data = sys.stdin.buffer.read()
        result = plan(data) if sys.argv[1] == "plan" else verify(json.loads(data))
        print(json.dumps(result, allow_nan=False))
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, yaml.YAMLError) as exc:
        sys.exit(str(exc))
