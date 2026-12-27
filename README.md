# UplinkLab

A Linux lab for comparing queueing and bandwidth policies under changing uplink conditions. See the [project proposal](docs/PROJECT_PROPOSAL.md) for the design and later milestones.

**[Interactive replay viewer](docs/viewer.md)** · Compare two queue policies, replay a gateway outage or inspect a worker takeover. Run `npm --prefix frontend ci` followed by `npm --prefix frontend run dev` to explore the recorded trials without Linux services.

| Experiment | What to inspect |
|---|---|
| [Single router](#compare-policies-from-yaml) | Alarm deadlines and TCP goodput under FIFO, strict priority and DRR |
| [Experiment service](docs/service.md) | Spring Boot, PostgreSQL, worker failover and duplicate result handling |
| [Shared uplink](docs/gateways.md) | Two gateways, gRPC grants, fallback and a controller restart |

[Engineering notes](docs/ENGINEERING_NOTES.md) document observed timing issues, failure tests and measured trade-offs.

## Build on Linux or WSL2

Run the following in a Linux shell at the repository root. On Ubuntu the dependencies are a C++20 compiler, CMake 3.20+, Make, Python 3, iproute2, ethtool, procps, util-linux and iperf3. The kernel needs user and network namespaces, veth, HTB, NetEm, pfifo, PRIO, DRR and the u32 classifier.

If using a locally extracted Ubuntu toolchain, set these paths in the current shell first. Adjust the prefix to match the installation.

```sh
tools=/mnt/d/DevTools/UplinkLab-WSL/usr
export PATH="$PATH:$tools/bin"
export LD_LIBRARY_PATH="$tools/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
```

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
```

The network tests use `unshare -Ur` to obtain capabilities inside a private user namespace. No sudo or host routing changes are needed. If namespace creation is blocked, use a Linux environment that supports unprivileged user namespaces. A failed setup exits before changing any host interface.

The built `uplink-trial` executable needs no CMake or iperf3 environment. For measurements, use a fresh shell without the temporary tool paths. Loading libraries from a mounted Windows drive can add latency to each `tc` invocation. Inspect the request and acknowledgment timestamps in the events file.

## Compare policies from YAML

Use Python 3.10+ with PyYAML 6 (`python3-yaml` on Ubuntu). Run from the repository root after building.

```sh
python3 -m experiments run experiments/scenarios/quick.yaml
python3 -m experiments run experiments/scenarios/fjordlink.yaml
```

The first command runs six trials in two matched blocks. The second uses a complete 30-second [FjordLink upload](experiments/profiles/fjordlink.yaml) once per policy with a 30 ms deadline. The measured UDP throughput is a proxy for the bottleneck rate. Each trial starts a live TCP connection. The seed controls policy order only. Repeat the measured example before drawing conclusions.

Each run prints its directory first. Substitute that path below. The report command only reads saved files.

```sh
dir=runs/REPLACE_WITH_RUN_ID
python3 -m experiments report "$dir" | cmp - "$dir/report.md"
python3 -m experiments rerun "$dir"
python3 -m experiments export experiments/scenarios/quick.yaml > runs/portable.yaml
python3 -m experiments run runs/portable.yaml
python3 -m unittest discover -s tests
```

The exported definition embeds the profile, including the source and window start in seconds (Unix time for FjordLink, relative time for synthetic data). Each rate lasts `stage_seconds`. Separate windows run independently. A rerun gets a new ID and records environment differences. The manifest lists trials in execution order. Trial 1 writes `1.json` and `1.events`. Checksums detect changed evidence.

The report excludes a whole window/repetition if a trial fails, a rate change takes 250 ms or more from its scheduled time, an alarm misses its 20 ms send slot, or the measurements are incomplete. Exclusions return a nonzero exit code. A late **arrival** still counts as a measured deadline miss. Each row shows one repetition so variation stays visible.

For API submission, cancellation, PostgreSQL persistence and worker setup, see the [local service guide](docs/service.md).

## Run an upload with alarms

The C++20 trial sends a four-byte UDP sequence number every 20 ms alongside a backlogged TCP CUBIC connection. Each run uses the same 12 → 4 → 12 Mbit/s profile. This example runs each policy once, with four seconds per stage.

```sh
mkdir -p runs
out=$(mktemp -d runs/trial-XXXXXX)
for q in fifo prio drr; do
  unshare -Ur build/uplink-trial --queue "$q" --seconds 4 \
    > "$out/$q.json" 2> "$out/$q.events" || break
done
echo "$out"
```

Each JSON file contains the configuration, per-second TCP payload bytes, aggregate metrics and the timestamps for every alarm. Events record the two rate changes. Check the exit status and events before using a result. One run per policy can expose issues but cannot establish a reliable ranking.

- **Alarm delivery** uses a shared monotonic clock on one host. Delay includes endpoint scheduling. An alarm counts as on time if it arrives within 100 ms. Missing arrivals after the one-second drain period are null and count as misses.
- **P99 delay** uses the nearest rank among delivered alarms. Jitter is the mean absolute change in delay between successive delivered alarms in send order. Undefined statistics are null.
- **TCP goodput** counts application bytes read during the three stages, excluding connection setup and the drain period. TCP timings and packet losses may vary between runs.

To check the metric calculations without Linux network privileges, run `ctest --test-dir build -LE linux --output-on-failure` after building. The full suite also checks the recorded alarm and throughput summaries against the raw samples for all three policies.

## Check the network independently

```text
sender                 router                      receiver
192.0.2.2  -- NetEm --> lan .1 | wan .5 -- HTB --> 192.0.2.6
```

The three nodes live in anonymous network namespaces. NetEm applies delay, jitter and loss to the outbound sender link. The router shapes forward traffic on its WAN interface. Reverse traffic is unshaped. A single invocation owns the whole topology. The kernel releases the namespaces on exit, including when the process is killed.

```sh
mkdir -p runs
unshare -Ur build/link-probe --queue fifo --seconds 4 \
  > runs/probe.json 2> runs/probe.events
```

The probe runs a private one-shot iperf3 server and one continuous TCP upload. Read `intervals[].sum.bits_per_second` in the receiver JSON. The rate starts at 12 Mbit/s, drops to 4 and returns to 12. The events file records each update's target time in seconds and its request and acknowledgment times in microseconds relative to the start of the profile.

| Option | Default | Meaning |
| --- | --- | --- |
| `--seconds` | 4 | Duration of each stage, from 1 to 60 seconds |
| `--rates-kbit` | 12000,4000,12000 | 1–300 comma-separated positive integer rates in kbit/s, up to 1800 seconds total |
| `--deadline-ms` | 100 | Alarm deadline for uplink-trial, from 1 to 1000 ms |
| `--queue` | fifo | `fifo`, `prio` (strict priority) or `drr` (equal 1,500-byte quanta) |
| `--delay-ms` | 10 | Forward delay, from 0 to 500 ms |
| `--jitter-ms` | 0 | Delay variation, no larger than the delay |
| `--loss-pct` | 0 | Random packet loss in whole percent, from 0 to 100 |

FIFO has a 100-packet limit. The two-class policies each have two 50-packet queues. UDP destination port 45000 identifies alarms. All other traffic uses the second queue. The probe sends only TCP traffic. Extreme loss can prevent TCP setup.

The default network check allows 250 ms for rate updates and 25% deviation from each rate in steady receiver intervals. This is a smoke test. TCP startup, headers, buffering and iperf3 reporting granularity affect measured application throughput. The check also kills active probes to verify that their endpoints release the isolated networks.
