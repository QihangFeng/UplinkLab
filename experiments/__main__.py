"""Local batch runner. Each native process owns exactly one isolated trial."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import uuid

import yaml

from .definition import ALLOCATIONS, POLICIES, policies, duration, resolve, schedule
from .report import load_run, report


def version(*args):
    try:
        return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def environment(binary):
    return dict(kernel=platform.release(), arch=platform.machine(), cpus=os.cpu_count(),
                python=platform.python_version(), yaml=yaml.__version__, tc=version("tc", "-V"),
                revision=version("git", "rev-parse", "HEAD"),
                dirty=bool(version("git", "status", "--porcelain")),
                runner_sha256=sha256(binary.read_bytes()).hexdigest())


def arguments(config, trial):
    w = config["link_profile"]["windows"][trial["window"]]
    mode = ([trial["policy"], config["controller_fault"]] if "allocation_policies" in config
            else ["--queue", trial["policy"]])
    return [*mode, "--seconds", str(w["stage_seconds"]),
            "--rates-kbit", ",".join(map(str, w["rates_kbit_s"])),
            "--deadline-ms", str(config["alarm_deadline_ms"]), "--delay-ms", str(config["delay_ms"]),
            "--jitter-ms", str(config["jitter_ms"]), "--loss-pct", str(config["loss_pct"])]


def run(submitted, config, parent=None, root=Path("runs")):
    shared = config["scenario"] == "shared_uplink"
    binary = Path("build/uplink-shared" if shared else "build/uplink-trial")
    env = environment(binary)
    if shared:
        env["controller_sha256"] = sha256(Path("build/uplink-controller").read_bytes()).hexdigest()
    folder = root / str(uuid.uuid4())
    folder.mkdir(parents=True)
    print(folder, flush=True)
    (folder / "submitted.yaml").write_bytes(submitted)
    export = yaml.safe_dump(config, sort_keys=False).encode()
    (folder / "definition.yaml").write_bytes(export)
    profile = config["link_profile"]
    manifest = dict(schema_version=1, analysis_version=1, id=folder.name,
                    started=datetime.now(timezone.utc).isoformat(), environment=env,
                    definition_sha256=sha256(export).hexdigest(),
                    profile_sha256=sha256(json.dumps(profile, sort_keys=True).encode()).hexdigest(),
                    policies={p: (ALLOCATIONS if shared else POLICIES)[p] for p in policies(config)}, attempts=[])
    if parent:
        manifest["parent"] = parent["id"]
        manifest["environment_changes"] = {k: [parent["environment"].get(k), v]
                                           for k, v in env.items() if parent["environment"].get(k) != v}
    for i, trial in enumerate(schedule(config), 1):
        window = profile["windows"][trial["window"]]
        raw, events = folder / f"{i}.json", folder / f"{i}.events"
        error = None
        command = ["unshare", "-Ur", str(binary), *arguments(config, trial)]
        print(i, trial, flush=True)
        with raw.open("xb") as out, events.open("xb") as log:
            try:
                result = subprocess.run(command, stdout=out, stderr=log, timeout=duration(window) + 20)
                if result.returncode:
                    error = f"exit code {result.returncode}"
            except (OSError, subprocess.TimeoutExpired) as exc:
                error = str(exc)
        manifest["attempts"].append(dict(trial=trial, error=error,
            raw_sha256=sha256(raw.read_bytes()).hexdigest(),
            events_sha256=sha256(events.read_bytes()).hexdigest()))
    with (folder / "manifest.json").open("x") as f:
        json.dump(manifest, f, indent=2)
    result, success = report(folder)
    (folder / "report.md").write_bytes(result.encode())
    print(result, end="")
    return success


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["run", "export", "report", "rerun"])
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    if args.command == "report":
        text, success = report(args.path)
        sys.stdout.buffer.write(text.encode())
        return success
    if args.command == "rerun":
        parent, config, raw = load_run(args.path)
        return run(raw, config, parent)
    raw = args.path.read_bytes()
    config = resolve(raw, args.path.parent)
    if args.command == "export":
        print(yaml.safe_dump(config, sort_keys=False), end="")
        return True
    return run(raw, config)


if __name__ == "__main__":
    try:
        sys.exit(0 if main() else 1)
    except (ValueError, KeyError, OSError, yaml.YAMLError) as exc:
        sys.exit(f"experiment: {exc}")
