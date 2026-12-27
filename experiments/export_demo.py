"""Export only the designated local runs. Never publish the runs directory."""

import json
from pathlib import Path

from .report import load_run, report, checked

DEST = Path("frontend/public/replays")
RUNS = {
    "drop": "c129e706-aca0-49f1-9b3b-bd72812c0432",
    "fjordlink": "e24f8fc8-be17-45aa-9531-30df538d4533",
    "shared": "b91c439a-221f-43c6-a0b7-f8a5ab3df26c",
}


def export(folder):
    manifest, config, _ = load_run(folder)
    if not report(folder)[1]:
        raise ValueError(f"Incomplete comparison in {folder}")
    trials = []
    for i, attempt in enumerate(manifest["attempts"], 1):
        raw = json.loads(checked(folder / f"{i}.json", attempt["raw_sha256"]))
        trials.append(dict(id=f"{manifest['id']}/{i}", **attempt["trial"], raw=raw,
                           raw_sha256=attempt["raw_sha256"]))
    return dict(schema_version=1, id=manifest["id"], definition=config, trials=trials,
                profile_sha256=manifest["profile_sha256"], policies=manifest["policies"])


if __name__ == "__main__":
    DEST.mkdir(parents=True, exist_ok=True)
    for name, run in RUNS.items():
        payload = export(Path("runs") / run)
        (DEST / f"{name}.json").write_text(json.dumps(payload, separators=(",", ":")) + "\n")
    recovery = json.loads(Path("build/takeover.json").read_bytes())
    if [a["outcome"] for a in recovery["history"]] != ["expired", "accepted"] \
            or not recovery["history"][0]["rejected_at"] or recovery["result_count"] != 1:
        raise ValueError("Missing takeover evidence")
    (DEST / "recovery.json").write_text(json.dumps({"schema_version": 1, **recovery}, indent=2) + "\n")
