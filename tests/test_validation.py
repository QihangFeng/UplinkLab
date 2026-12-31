"""Checks for release evidence. No scheduler, namespaces or third-party test runner needed."""
import copy
import json
from pathlib import Path
import unittest

import yaml

from benchmark_report import qualifies, summarize
from experiments.definition import duration
from experiments.report import measure
from experiments.shared import analyze_shared


class Validation(unittest.TestCase):
    def test_recorded_fallback_lag(self):
        batch = json.loads(Path("frontend/public/replays/shared.json").read_bytes())
        config = batch["definition"]
        expected = {"fixed_caps": [None, None], "equal_shares": [31.824, 6.083],
                    "weighted_demand": [5.384, 5.428]}
        for trial in batch["trials"]:
            window = config["link_profile"]["windows"][trial["window"]]
            result = analyze_shared(config, trial["policy"], window, trial["raw"], b"", measure)
            self.assertEqual([g["max_fallback_lag_ms"] for g in result["gateways"]],
                             expected[trial["policy"]])

    def test_report_matches_viewer_interval(self):
        # Rebase the selected two seconds to the standalone report's zero origin.
        batch = json.loads(Path("frontend/public/replays/drop.json").read_bytes())
        trials = [t for t in batch["trials"] if t["repetition"] == 1]
        self.assertCountEqual([t["policy"] for t in trials], ["fifo", "prio", "drr"])
        for t in trials:
            raw = t["raw"]
            alarms = []
            for a in raw["alarms"]:
                if 2_000_000 <= a["sent_us"] < 4_000_000:
                    alarms.append(dict(seq=len(alarms), sent_us=a["sent_us"] - 2_000_000,
                                       received_us=None if a["received_us"] is None
                                       else a["received_us"] - 2_000_000))
            interval = dict(alarms=alarms, tcp_bytes_per_second=raw["tcp_bytes_per_second"][2:4])
            stats = measure(interval, 2, 100_000)
            self.assertEqual(len(alarms), 100)
            self.assertEqual(stats["on_time"], 2 if t["policy"] == "fifo" else 100)
            self.assertEqual(stats["lost"], 1 if t["policy"] == "fifo" else 0)
            self.assertAlmostEqual(stats["goodput"] * 2 / 8e-6, 954232)

    def test_distinct_fjordlink_windows(self):
        profiles = Path("experiments/profiles")
        first, later = [yaml.safe_load((profiles / (name + ".yaml")).read_text())
                        for name in ("fjordlink", "later")]
        a, b = first["windows"]["w01"], later["windows"]["w02"]
        self.assertNotEqual(first["source"].split("member ")[1].split()[0],
                            later["source"].split("member ")[1].split()[0])
        self.assertLessEqual(a["start_s"] + duration(a), b["start_s"])
        self.assertNotEqual(a["rates_kbit_s"], b["rates_kbit_s"])

    def test_rate_and_timing_limits(self):
        ref = {p: dict(misses=0, mbps=10, send_p99_us=500)
               for p in ("fifo", "prio", "drr")}
        for key, value in [("misses", 8), ("mbps", 10.51), ("send_p99_us", 5001)]:
            changed = copy.deepcopy(ref)
            changed["fifo"][key] = value
            self.assertFalse(qualifies(ref, changed))
        self.assertTrue(qualifies(ref, ref))

    def test_retried_or_missing_blocks_are_inconclusive(self):
        rows = [dict(slots=2, seed=i, monitored=True, valid=i != 43, peak=2)
                for i in (42, 43, 44)]
        cell = summarize(rows)[2, True]
        self.assertEqual(cell["blocks"], 2)
        self.assertFalse(qualifies({}, cell["policies"]))
