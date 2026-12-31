"""Analyze installed shapers separately from receiver goodput."""

import re

from .definition import duration


def budget(data, events, seconds):
    # Replay actual tc acknowledgments in time order. A proposed grant alone
    # does not change a gateway's installed ceiling.
    initial = data["initial_kbit"]
    limits = [initial, initial, data["rates_kbit_s"][0]]
    changes = [(int(t), 2, round(float(rate) * 1000))
               for rate, t in re.findall(rb"rate_mbit=([\d.]+).*?applied_us=(\d+)", events)]
    for index, gateway in enumerate(data["gateways"]):
        previous = (0, 0)
        for decision in gateway["decisions"]:
            if decision["kind"] == "grant":
                version = decision["generation"], decision["version"]
                if version <= previous:
                    raise ValueError("grant order regressed")
                previous = version
            if decision["kind"] in ("grant", "fallback"):
                changes.append((decision["applied_us"], index, decision["installed_kbit"]))
        if data["policy"] != "fixed_caps" and previous == (0, 0):
            raise ValueError("missing controller traffic")
    end = seconds * 1_000_000
    above, spare, peak, last = 0, 0, 0, 0
    for time, index, rate in sorted(changes) + [(end, 2, 0)]:
        time = min(time, end)
        excess = sum(limits[:2]) - limits[2]
        if excess > 0:
            above += time - last
            peak = max(peak, excess)
        spare += max(-excess, 0) * (time - last)
        limits[index] = rate
        last = time
    return dict(above_ms=above / 1000, peak_kbit=peak, unused_kbit=spare / end)


def analyze_shared(config, policy, window, data, events, measure):
    if (data["schema_version"] != 1 or data["policy"] != policy
            or data["fault"] != config["controller_fault"] or len(data["gateways"]) != 2
            or data["deadline_us"] != config["alarm_deadline_ms"] * 1000
            or data["stage_seconds"] != window["stage_seconds"]
            or data["rates_kbit_s"] != window["rates_kbit_s"]
            or data["initial_kbit"] != (6000 if policy == "fixed_caps" else 1000)):
        raise ValueError("shared trial settings differ from definition")
    seconds = duration(window)
    result = budget(data, events, seconds)
    result["gateways"] = []
    for g in data["gateways"]:
        metrics = measure(g, seconds, data["deadline_us"])
        metrics["early_mbit_s"] = sum(g["tcp_bytes_per_second"][:3]) * 8e-6 / 3
        metrics["fallback_ms"] = 0
        metrics["max_fallback_lag_ms"] = None
        fallback = None
        for d in g["decisions"]:
            if d["kind"] == "fallback":
                fallback = d["applied_us"]
                lag = fallback - d["expires_us"]
                if lag < 0:
                    raise ValueError("fallback applied before grant expiry")
                metrics["max_fallback_lag_ms"] = max(metrics["max_fallback_lag_ms"] or 0, lag / 1000)
            if d["kind"] == "grant" and fallback is not None:
                metrics["fallback_ms"] += (d["applied_us"] - fallback) / 1000
                fallback = None
        if fallback is not None:
            metrics["fallback_ms"] += (seconds * 1e6 - fallback) / 1000
        result["gateways"].append(metrics)
    return result
