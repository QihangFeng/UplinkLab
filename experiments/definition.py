"""Resolve a versioned YAML scenario to a self-contained trial matrix."""

import hashlib
from pathlib import Path
import re

import yaml

POLICIES = {
    "fifo": {"version": 1, "kind": "pfifo", "limits_packets": [100]},
    "prio": {"version": 1, "kind": "prio", "limits_packets": [50, 50], "alarm_port": 45000},
    "drr": {"version": 1, "kind": "drr", "limits_packets": [50, 50], "alarm_port": 45000,
            "quantum_bytes": 1500},
}
ALLOCATIONS = {
    "fixed_caps": {"version": 1, "caps_kbit": [6000, 6000]},
    "equal_shares": {"version": 1, "fallback_kbit": 1000},
    "weighted_demand": {"version": 1, "fallback_kbit": 1000, "minimum_kbit": [1000, 1000],
                        "weights": [1, 2]},
}


def policies(config):
    return config.get("allocation_policies", config.get("queue_policies"))


DEFAULTS = {"delay_ms": 10, "jitter_ms": 0, "loss_pct": 0, "alarm_deadline_ms": 100}


class Loader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        keys = [self.construct_object(k) for k, _ in node.value]
        if not all(isinstance(k, str) for k in keys) or len(set(keys)) != len(keys):
            raise ValueError("YAML keys must be unique strings")
        return super().construct_mapping(node, deep)


def fields(obj, required, optional=()):
    if not isinstance(obj, dict):
        raise ValueError("expected a mapping")
    missing = set(required) - obj.keys()
    unknown = obj.keys() - set(required) - set(optional)
    if missing or unknown:
        raise ValueError(f"missing fields {sorted(missing)}, unknown fields {sorted(unknown)}")


def integer(name, value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} must be an integer from {low} to {high}")


def identifier(name):
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", name):
        raise ValueError("invalid profile or window identifier")


def duration(window):
    return window["stage_seconds"] * len(window["rates_kbit_s"])


def validate_profile(profile):
    fields(profile, ("id", "source", "windows"))
    identifier(profile["id"])
    if not isinstance(profile["source"], str) or not profile["source"].strip():
        raise ValueError("profile source required")
    if not isinstance(profile["windows"], dict):
        raise ValueError("expected a mapping of windows")
    for name, window in profile["windows"].items():
        identifier(name)
        fields(window, ("start_s", "stage_seconds", "rates_kbit_s"))
        integer("start_s", window["start_s"], 0, 2**63 - 1)
        integer("stage_seconds", window["stage_seconds"], 1, 60)
        rates = window["rates_kbit_s"]
        if not isinstance(rates, list) or not 1 <= len(rates) <= 300 or duration(window) > 1800:
            raise ValueError("expected 1–300 rates and at most 1800 seconds per window")
        for rate in rates:
            integer("rates_kbit_s", rate, 1, 1_000_000)


def resolve(data: bytes, directory: Path | None = None):
    config = yaml.load(data, Loader=Loader)
    shared = isinstance(config, dict) and config.get("scenario") == "shared_uplink"
    extra = ("allocation_policies", "gateways", "queue_policy", "controller_fault") if shared else ("queue_policies",)
    fields(config, ("schema_version", "scenario", "workload", "link_profile", "windows",
                    "repetitions", "seed", *extra), DEFAULTS)
    config = DEFAULTS | config
    integer("schema_version", config["schema_version"], 1, 1)
    if shared:
        integer("gateways", config["gateways"], 2, 2)
        if (config["workload"] != "demand_shift_v1" or config["queue_policy"] != "prio"
                or config["controller_fault"] not in ("none", "restart", "restart_and_delay")):
            raise ValueError("expected demand_shift_v1, prio and controller_fault none, restart or restart_and_delay")
    elif config["scenario"] != "single_router" or config["workload"] != "alarms_and_backup_v1":
        raise ValueError("expected single_router with alarms_and_backup_v1")
    integer("repetitions", config["repetitions"], 1, 100)
    integer("seed", config["seed"], 0, 2**63 - 1)
    integer("delay_ms", config["delay_ms"], 0, 500)
    integer("jitter_ms", config["jitter_ms"], 0, config["delay_ms"])
    integer("loss_pct", config["loss_pct"], 0, 100)
    integer("alarm_deadline_ms", config["alarm_deadline_ms"], 1, 1000)

    profile = config["link_profile"]
    if isinstance(profile, str) and directory is not None:
        profile = yaml.load((directory / profile).read_bytes(), Loader=Loader)
        config["link_profile"] = profile
    validate_profile(profile)
    choices = ("allocation_policies", ALLOCATIONS) if shared else ("queue_policies", POLICIES)
    for key, options in (("windows", profile["windows"]), choices):
        names = config[key]
        if (not isinstance(names, list) or not names
                or any(not isinstance(n, str) or n not in options for n in names)
                or len(names) != len(set(names))):
            raise ValueError(f"{key} must be a nonempty list of distinct known IDs")
    if shared:
        for name in config["windows"]:
            window = profile["windows"][name]
            if min(window["rates_kbit_s"]) < 2000 or duration(window) < 8:
                raise ValueError("shared trials need at least 8 seconds and a 2000 kbit/s floor")
    return config


def schedule(config):
    # Hash sorting keeps the seeded permutation stable across Python versions.
    for window in config["windows"]:
        for rep in range(1, config["repetitions"] + 1):
            def order(policy):
                key = f"{config['seed']}:{window}:{rep}:{policy}"
                return hashlib.sha256(key.encode()).digest()

            for policy in sorted(policies(config), key=order):
                yield {"window": window, "repetition": rep, "policy": policy}
