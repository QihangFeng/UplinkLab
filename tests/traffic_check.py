"""Cross-check C++ summaries using receiver bytes and raw UDP observations."""

import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import unittest

TRIAL = Path(sys.argv.pop(1)).resolve()


class TrafficCheck(unittest.TestCase):
    def test_upload_with_alarms(self):
        for queue in ("fifo", "prio", "drr"):
            with self.subTest(queue=queue):
                result = subprocess.run([TRIAL, "--queue", queue, "--seconds", "2"],
                                        text=True, capture_output=True, timeout=23)
                self.assertEqual(result.returncode, 0, result.stderr)
                data = json.loads(result.stdout)
                self.assertEqual(data["queue"], queue)
                kinds = {q["handle"]: q["kind"] for q in data["qdiscs"]}
                self.assertEqual(kinds["2:"], "pfifo" if queue == "fifo" else queue)
                self.assertEqual(data["rates_mbit_s"], [12, 4, 12])
                series = data["tcp_bytes_per_second"]
                self.assertEqual(len(series), 6)
                self.assertAlmostEqual(data["tcp_goodput_mbit_s"], sum(series) * 8e-6 / 6, places=4)
                # Skip the first one-second interval after each rate transition.
                for measured, limit in zip(series[1::2], data["rates_mbit_s"]):
                    self.assertAlmostEqual(measured * 8e-6, limit, delta=0.35 * limit)

                alarms = data["alarms"]
                self.assertEqual(data["sent"], 300)
                self.assertEqual([a["seq"] for a in alarms], list(range(300)))
                delays = [a["received_us"] - a["sent_us"] for a in alarms
                          if a["received_us"] is not None]
                self.assertGreater(len(delays), 150)
                self.assertGreaterEqual(min(delays), 0)
                self.assertEqual(data["delivered"], len(delays))
                self.assertEqual(data["lost"], len(alarms) - len(delays))
                self.assertEqual(data["on_time"], sum(v <= 100_000 for v in delays))
                self.assertEqual(data["p99_delay_us"], sorted(delays)[math.ceil(.99 * len(delays)) - 1])
                jitter = statistics.mean(abs(a - b) for a, b in zip(delays, delays[1:]))
                self.assertTrue(math.isclose(data["mean_abs_delay_change_us"], jitter, rel_tol=1e-5))


if __name__ == "__main__":
    unittest.main()
