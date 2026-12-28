"""Recalculate the slot decision from saved benchmark blocks without Linux privileges."""
import json
from pathlib import Path
from statistics import median
import sys

POLICIES = ("fifo", "prio", "drr")


def summarize(rows):
    cells = {}
    for slots, sampled in [(1, False), (1, True), (2, True), (3, True)]:
        group = [b for b in rows if (b["slots"], b["monitored"]) == (slots, sampled)]
        valid = [b for b in group if b["valid"] and b["peak"] == slots]
        info = {"blocks": len(valid), "policies": {}}
        cells[slots, sampled] = info
        if len(group) != 3 or sorted(b["seed"] for b in valid) != [42, 43, 44]:
            continue
        rates = [b["per_minute"] for b in valid]
        info.update(rate=median(rates), low=min(rates), high=max(rates))
        for p in POLICIES:
            trials = [t for b in valid for t in b["results"] if t["policy"] == p]
            if len(trials) != 3:
                raise ValueError("incomplete queue comparison")
            info["policies"][p] = {field: median(t[field] for t in trials)
                                    for field in ("misses", "mbps", "send_p99_us", "p99_ms")}
    return cells


def qualifies(reference, candidate):
    # 150 alarms per three-second trial. Five percentage points = 7.5 alarms.
    if not reference or not candidate:
        return False
    for p in POLICIES:
        a, b = reference[p], candidate[p]
        if (abs(a["misses"] - b["misses"]) > 7.5 or a["mbps"] <= 0
                or abs(b["mbps"] / a["mbps"] - 1) > .05 or b["send_p99_us"] > 5000):
            return False
        for q in POLICIES:
            if (a["misses"] + 7.5 < reference[q]["misses"] and
                    b["misses"] > candidate[q]["misses"] + 7.5):
                return False
    return True


def report(path):
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    cells = summarize(rows)
    base = cells[1, True]["policies"]
    passing = []
    for (slots, sampled), info in cells.items():
        ok = qualifies(base, info["policies"])
        if sampled and ok:
            passing.append(slots)
        print(slots, "monitored" if sampled else "control", "pass" if ok else "review", info)
    print("Highest qualifying monitored limit:", max(passing, default="inconclusive"))


if __name__ == "__main__":
    report(Path(sys.argv[1]))
