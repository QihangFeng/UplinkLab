"""Run under unshare -Ur. Only the child creates network namespaces."""

import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import time
import unittest

PROBE = Path(sys.argv.pop(1)).resolve()


def namespace_ids(pid):
    """Track only the trial's own namespace handles."""
    fds = Path(f"/proc/{pid}/fd")
    return {name for fd in fds.iterdir() if (name := os.readlink(fd)).startswith("net:[")}


def wait_for_exit(namespaces, children):
    # A killed endpoint can briefly remain as a zombie without its network.
    for _ in range(100):
        live = set()
        for pid in children:
            try:
                live.add(os.readlink(f"/proc/{pid}/ns/net"))
            except FileNotFoundError:
                pass
        if not live.intersection(namespaces):
            return
        time.sleep(0.02)
    raise AssertionError(f"trial endpoints still holding {live}")


class NetworkCheck(unittest.TestCase):
    def launch(self, *args):
        child = subprocess.Popen([PROBE, *args], stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.cleanup_child, child)
        self.assertTrue(select.select([child.stderr], [], [], 10)[0], "trial startup timed out")
        self.assertEqual(child.stderr.readline().strip(), "ready")
        ids = namespace_ids(child.pid)
        self.assertEqual(len(ids), 3)
        self.assertNotIn(os.readlink("/proc/self/ns/net"), ids)
        children = Path(f"/proc/{child.pid}/task/{child.pid}/children").read_text().split()
        self.assertEqual(len(children), 2)
        return child, ids, children

    @staticmethod
    def cleanup_child(child):
        if child.poll() is None:
            child.kill()
        child.wait()
        child.stdout.close()
        child.stderr.close()

    def test_profile(self):
        # Ignore the startup/transition second and the final partial interval.
        child, ids, children = self.launch("--seconds", "4")
        output, events = child.communicate(timeout=26)
        self.assertEqual(child.returncode, 0, events)
        wait_for_exit(ids, children)
        updates = re.findall(r"rate_mbit=(\d+) scheduled_s=(\d+) requested_us=(\d+) applied_us=(\d+)", events)
        self.assertEqual([u[:2] for u in updates], [("4", "4"), ("12", "8")])
        for _, seconds, requested, applied in updates:
            scheduled = int(seconds) * 1_000_000
            self.assertTrue(scheduled <= int(requested) <= int(applied) < scheduled + 250_000)
        report = json.loads(output)
        self.assertNotIn("error", report)
        intervals = [item["sum"] for item in report["intervals"]]
        for start, expected in [(0, 12), (4, 4), (8, 12)]:
            steady = [i for i in intervals if start + 0.8 <= i["start"] < start + 3.5
                      and 0.8 <= i["seconds"] <= 1.2]
            self.assertGreaterEqual(len(steady), 2)
            rate = 8e-6 * sum(i["bytes"] for i in steady) / sum(i["seconds"] for i in steady)
            print(f"iperf3 receiver: {rate:.2f} Mbit/s (limit {expected})")
            self.assertAlmostEqual(rate, expected, delta=expected * 0.25)

    def test_interruption(self):
        for queue in ("prio", "drr"):
            with self.subTest(queue=queue):
                child, ids, children = self.launch("--queue", queue, "--jitter-ms", "1",
                                                    "--loss-pct", "1")
                time.sleep(0.25)
                child.kill()
                self.assertEqual(child.wait(timeout=3), -signal.SIGKILL)
                wait_for_exit(ids, children)

    def test_invalid_profile(self):
        for args in (["--queue", "invalid"], ["--jitter-ms", "20"], ["--seconds", "0"],
                     ["--rates-kbit", "23,0"], ["--rates-kbit", "1000,"], ["--deadline-ms", "1001"]):
            result = subprocess.run([PROBE, *args], text=True, capture_output=True, timeout=3)
            self.assertEqual(result.returncode, 1)
            self.assertNotIn("ready", result.stderr)


if __name__ == "__main__":
    unittest.main()
