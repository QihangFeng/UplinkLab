"""Recompute the comparison from raw observations, without running a trial."""

from hashlib import sha256
import json
import re
from statistics import mean

from .definition import POLICIES, duration, policies, resolve, schedule
from .shared import analyze_shared


def checked(path, expected):
    data = path.read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"checksum mismatch for {path}")
    return data


def load_run(folder):
    manifest = json.loads((folder / "manifest.json").read_bytes())
    if manifest["schema_version"] != 1 or manifest["analysis_version"] != 1:
        raise ValueError("unsupported run version")
    raw = checked(folder / "definition.yaml", manifest["definition_sha256"])
    config = resolve(raw)
    if list(schedule(config)) != [a["trial"] for a in manifest["attempts"]]:
        raise ValueError("incomplete or inconsistent trial matrix")
    return manifest, config, raw


def check_events(events, window):
    changes = re.findall(rb"rate_mbit=([\d.]+) scheduled_s=(\d+) requested_us=(\d+) applied_us=(\d+)", events)
    if len(changes) != len(window["rates_kbit_s"]) - 1:
        raise ValueError("missing or extra rate changes")
    for i, (rate, seconds, request, applied) in enumerate(changes, 1):
        target = i * window["stage_seconds"]
        if int(seconds) != target or round(float(rate) * 1000) != window["rates_kbit_s"][i]:
            raise ValueError("wrong rate schedule")
        if not target * 10**6 <= int(request) <= int(applied) < target * 10**6 + 250_000:
            raise ValueError("rate change outside 250 ms tolerance")


def measure(data, seconds, deadline):
    alarms, series = data["alarms"], data["tcp_bytes_per_second"]
    if len(alarms) != seconds * 50 or len(series) != seconds:
        raise ValueError("incomplete measurements")
    if any(type(n) is not int or n < 0 for n in series):
        raise ValueError("invalid byte count")
    delays = []
    for seq, alarm in enumerate(alarms):
        sent, received = alarm["sent_us"], alarm["received_us"]
        if alarm["seq"] != seq or not 0 <= sent - seq * 20_000 < 20_000:
            raise ValueError("invalid alarm sequence or sender missed a slot")
        if received is not None:
            if not sent <= received <= (seconds + 1) * 10**6:
                raise ValueError("invalid arrival time")
            delays.append(received - sent)
    return dict(sent=len(alarms), lost=len(alarms) - len(delays),
                on_time=sum(d <= deadline for d in delays),
                p99=sorted(delays)[(99 * len(delays) - 1) // 100] / 1000 if delays else None,
                jitter=mean(abs(a - b) for a, b in zip(delays, delays[1:])) / 1000
                if len(delays) > 1 else None, goodput=sum(series) * 8e-6 / seconds)


def analyze(config, trial, raw, events):
    window = config["link_profile"]["windows"][trial["window"]]
    check_events(events, window)
    data = json.loads(raw)
    policy = trial["policy"]
    if config["scenario"] == "shared_uplink":
        return analyze_shared(config, policy, window, data, events, measure)
    deadline = config["alarm_deadline_ms"] * 1000
    expected = dict(schema_version=1, queue=policy, deadline_us=deadline, alarm_interval_ms=20,
                    stage_seconds=window["stage_seconds"], delay_ms=config["delay_ms"],
                    jitter_ms=config["jitter_ms"], loss_pct=config["loss_pct"],
                    rates_mbit_s=[r / 1000 for r in window["rates_kbit_s"]])
    if any(data[k] != v for k, v in expected.items()):
        raise ValueError("trial settings differ from definition")
    installed = {q["handle"]: q["kind"] for q in data["qdiscs"]}
    if installed.get("2:") != POLICIES[policy]["kind"]:
        raise ValueError("unexpected queue discipline")
    return measure(data, duration(window), deadline)


def report(folder):
    manifest, config, _ = load_run(folder)
    rows, rejected = {}, {}
    for i, attempt in enumerate(manifest["attempts"], 1):
        trial = attempt["trial"]
        block = trial["window"], trial["repetition"]
        group = rows.setdefault(block, {})
        raw = checked(folder / f"{i}.json", attempt["raw_sha256"])
        events = checked(folder / f"{i}.events", attempt["events_sha256"])
        try:
            if attempt["error"]:
                raise ValueError(attempt["error"])
            group[trial["policy"]] = analyze(config, trial, raw, events)
        except (ValueError, TypeError, KeyError, IndexError) as exc:
            rejected.setdefault(block, []).append(f"[trial {i}]({i}.events) {exc}")

    shared = config["scenario"] == "shared_uplink"
    unit = "one gateway within a trial" if shared else "one trial"
    lines = ["# UplinkLab comparison", "",
             f"Profile `{config['link_profile']['id']}` · deadline {config['alarm_deadline_ms']} ms · "
             f"{len(rows) - len(rejected)}/{len(rows)} complete matched blocks", "",
             "Only complete blocks enter the table. Lost alarms count as misses. "
             f"P99 and jitter use delivered alarms. Each row is {unit}.", "",
             "| Window | Repeat | Policy | Sent | Lost | On time % | P99 ms | Jitter ms | TCP Mbit/s |",
             "|---|---:|---|---:|---:|---:|---:|---:|---:|"]
    def fmt(value):
        return "—" if value is None else f"{value:.3f}"

    coordination = []
    for (window, rep), group in rows.items():
        if (window, rep) in rejected:
            continue
        for policy in policies(config):
            result = group[policy]
            for i, m in enumerate(result["gateways"] if shared else [result]):
                label = policy
                if shared:
                    label += " / " + "AB"[i]
                lines.append(f"| {window} | {rep} | {label} | {m['sent']} | {m['lost']} | "
                             f"{100*m['on_time']/m['sent']:.2f} | {fmt(m['p99'])} | "
                             f"{fmt(m['jitter'])} | {fmt(m['goodput'])} |")
            if shared:
                a, b = result["gateways"]
                coordination.append(f"| {window} | {rep} | {policy} | "
                                    f"{a['early_mbit_s'] + b['early_mbit_s']:.3f} | "
                                    f"{a['fallback_ms']:.1f} / {b['fallback_ms']:.1f} | "
                                    f"{fmt(a['max_fallback_lag_ms'])} / {fmt(b['max_fallback_lag_ms'])} | "
                                    f"{result['above_ms']:.1f} | {result['peak_kbit']} | "
                                    f"{result['unused_kbit']:.0f} |")
    if coordination:
        lines.extend(["", "## Shared uplink", "",
                      "Early TCP covers the first three seconds before demand shifts. "
                      "Excess and unused budget compare installed ceilings with the provider rate.", "",
                      "Fallback lag measures the time from grant expiry to the local limit taking effect.", "",
                      "| Window | Repeat | Policy | Early TCP Mbit/s | Fallback A/B ms | Max fallback lag A/B ms | "
                      "Above budget ms | Peak excess kbit/s | Mean unused kbit/s |",
                      "|---|---:|---|---:|---:|---:|---:|---:|---:|", *coordination])
    if rejected:
        lines.extend(["", "## Excluded blocks", ""])
        for (window, rep), reasons in rejected.items():
            lines.append(f"- {window} repeat {rep} — {', '.join(reasons)}")
    lines.extend(["", "[Definition](definition.yaml) · [Manifest and execution order](manifest.json)", ""])
    return "\n".join(lines), not rejected
