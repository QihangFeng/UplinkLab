"""Sample the native worker host without acquiring or disrupting its slot locks."""
import json
import os
from pathlib import Path
import sys
import time
from urllib.request import Request, urlopen


def free_slots(slots):
    locked = set()
    for line in Path("/proc/locks").read_text().splitlines():
        fields = line.split()
        if len(fields) >= 6 and fields[1] == "FLOCK":
            major, minor, inode = fields[5].split(":")
            locked.add((os.makedev(int(major, 16), int(minor, 16)), int(inode)))
    free = slots
    for index in range(slots):
        try:
            s = Path(f"/tmp/uplinklab-slot-{index}").stat(follow_symlinks=False)
        except FileNotFoundError:
            continue
        free -= (s.st_dev, s.st_ino) in locked
    return free


def sample(slots, delay):
    pressure = Path("/proc/pressure/cpu").read_text().split()[1]
    return dict(slots=slots, free=free_slots(slots), wakeupMs=delay * 1000,
                cpuPressure=float(pressure.split("=")[1]))


def send(url, data):
    request = Request(url + "/operations/host", json.dumps(data).encode(),
                      {"Content-Type": "application/json"})
    with urlopen(request, timeout=1):
        pass


if __name__ == "__main__":
    targets = sys.argv[1:] or ["http://127.0.0.1:8080", "http://127.0.0.1:8081"]
    slots = int(os.environ.get("UPLINK_SLOTS", "1"))
    while True:
        due = time.monotonic() + 1
        time.sleep(1)
        data = sample(slots, time.monotonic() - due)
        for url in targets:
            try:
                send(url, data)
            except OSError as error:
                print(url, error, file=sys.stderr, flush=True)
