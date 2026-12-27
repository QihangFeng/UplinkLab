# UplinkLab

A Linux lab for comparing queueing and bandwidth policies under changing uplink conditions. See the [project proposal](docs/PROJECT_PROPOSAL.md) for the design and later milestones.

## Build on Linux or WSL2

Run the following in a Linux shell at the repository root. On Ubuntu the dependencies are a C++20 compiler, CMake 3.20+, Make, Python 3, iproute2, ethtool, procps, util-linux and iperf3. The kernel needs user and network namespaces, veth, HTB, NetEm, pfifo, PRIO, DRR and the u32 classifier.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
```

The network tests use `unshare -Ur` to obtain capabilities inside a private user namespace. No sudo or host routing changes are needed. If namespace creation is blocked, use a Linux environment that supports unprivileged user namespaces. A failed setup exits before changing any host interface.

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
| `--seconds` | 4 | Duration of **each** of the three stages, from 1 to 60 seconds |
| `--queue` | fifo | `fifo`, `prio` (strict priority) or `drr` (equal 1,500-byte quanta) |
| `--delay-ms` | 10 | Forward delay, from 0 to 500 ms |
| `--jitter-ms` | 0 | Delay variation, no larger than the delay |
| `--loss-pct` | 0 | Random packet loss in whole percent, from 0 to 100 |

FIFO has a 100-packet limit. The two-class policies each have two 50-packet queues. UDP destination port 45000 identifies alarms. All other traffic uses the second queue. The probe sends only TCP traffic. Extreme loss can prevent TCP setup.

The default network check allows 250 ms for rate updates and 25% deviation from each rate in steady receiver intervals. This is a smoke test. TCP startup, headers, buffering and iperf3 reporting granularity affect measured application throughput. The check also kills active probes to verify that their endpoints release the isolated networks.
