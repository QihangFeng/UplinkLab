"""Offline contract checks for standalone and worker experiments."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import subprocess

import yaml

from experiments.__main__ import run
from experiments.definition import resolve, schedule
from experiments.shared import budget
from experiments.report import check_events, load_run, measure, report


class Experiments(unittest.TestCase):
    def setUp(self):
        path = Path("experiments/scenarios/quick.yaml")
        self.raw = path.read_bytes()
        self.config = resolve(self.raw, path.parent)

    def test_export_is_portable(self):
        for path in Path("experiments/scenarios").glob("*.yaml"):
            config = resolve(path.read_bytes(), path.parent)
            restored = resolve(yaml.safe_dump(config).encode())
            self.assertEqual(restored, config)
            self.assertEqual(list(schedule(restored)), list(schedule(config)))
        trials = list(schedule(self.config))
        self.assertEqual(len(trials), 6)
        for rep in (1, 2):
            self.assertCountEqual([t["policy"] for t in trials if t["repetition"] == rep],
                                  ["fifo", "prio", "drr"])

    def test_reject_invalid_before_launch(self):
        for override in ({"repetitions": True}, {"seed": -1}, {"windows": ["missing"]},
                         {"queue_policies": ["fifo", "fifo"]}, {"allocation_policies": []},
                         {"delay_ms": 2, "jitter_ms": 3}, {"alarm_deadline_ms": "1s"}):
            with self.assertRaises(ValueError):
                resolve(yaml.safe_dump(self.config | override).encode())
        with self.assertRaisesRegex(ValueError, "unique"):
            resolve(self.raw + b"\nseed: 1")

    def test_raw_measurements(self):
        alarms = [dict(seq=i, sent_us=i * 20000, received_us=None) for i in range(50)]
        alarms[0]["received_us"] = 100000
        alarms[1]["received_us"] = 140000
        data = dict(alarms=alarms, tcp_bytes_per_second=[125000])
        self.assertEqual(measure(data, 1, 100000), dict(sent=50, on_time=1, lost=48,
                                                     p99=120, jitter=20, goodput=1))
        alarms[2]["sent_us"] += 20000
        with self.assertRaisesRegex(ValueError, "slot"):
            measure(data, 1, 100000)

    def test_installed_limits_and_generation(self):
        def grant(t, rate):
            return dict(kind="grant", generation=1, version=1, installed_kbit=rate, applied_us=t)
        a, b = grant(1100000, 4000), grant(1250000, 4000)
        data = dict(policy="equal_shares", initial_kbit=6000, rates_kbit_s=[12000, 8000],
                    gateways=[dict(decisions=[a]), dict(decisions=[b])])
        events = b"rate_mbit=8 scheduled_s=1 requested_us=1000000 applied_us=1000000"
        self.assertEqual(budget(data, events, 2), dict(above_ms=250, peak_kbit=4000, unused_kbit=0))
        data["gateways"][0]["decisions"].append(a)
        with self.assertRaisesRegex(ValueError, "order"):
            budget(data, events, 2)

    def test_shared_floor(self):
        path = Path("experiments/scenarios/shared.yaml")
        config = resolve(path.read_bytes(), path.parent)
        config["link_profile"]["windows"]["shift"]["rates_kbit_s"][1] = 1999
        with self.assertRaisesRegex(ValueError, "floor"):
            resolve(yaml.safe_dump(config).encode())

    def test_late_change(self):
        window = {"stage_seconds": 1, "rates_kbit_s": [2000, 1234]}
        with self.assertRaisesRegex(ValueError, "tolerance"):
            check_events(b"rate_mbit=1.234 scheduled_s=1 requested_us=1000000 applied_us=1250000", window)

    @patch("experiments.__main__.environment", return_value={"kernel": "test"})
    @patch("experiments.__main__.subprocess.run", return_value=subprocess.CompletedProcess([], 1))
    @patch("builtins.print")
    def test_failure_evidence_and_rerun(self, _, process, env):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.assertFalse(run(self.raw, self.config, root=root))
            folder, = root.iterdir()
            manifest, config, raw = load_run(folder)
            self.assertEqual(report(folder)[0], (folder / "report.md").read_text(encoding="utf-8"))
            self.assertIn("0/2 complete", report(folder)[0])
            env.return_value = {"kernel": "new"}
            run(raw, config, manifest, root)
            second, = set(root.iterdir()) - {folder}
            child = json.loads((second / "manifest.json").read_bytes())
            self.assertEqual(child["parent"], folder.name)
            self.assertEqual(child["environment_changes"]["kernel"], ["test", "new"])
            (folder / "1.events").write_bytes(b"edited")
            with self.assertRaisesRegex(ValueError, "checksum"):
                report(folder)
