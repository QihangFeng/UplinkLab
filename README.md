# <img src="frontend/public/mark.svg" width="32" height="32" align="absmiddle" alt=""> UplinkLab

[![Native checks](https://github.com/QihangFeng/UplinkLab/actions/workflows/native.yml/badge.svg?branch=main)](https://github.com/QihangFeng/UplinkLab/actions/workflows/native.yml)
[![Replay viewer](https://github.com/QihangFeng/UplinkLab/actions/workflows/viewer.yml/badge.svg?branch=main)](https://github.com/QihangFeng/UplinkLab/actions/workflows/viewer.yml)

A device is backing up files when it needs to send an urgent alarm. If its internet connection slows down, will the alarm arrive within **100 ms**?

**UplinkLab** runs that experiment on Linux. It sends alarms alongside a real TCP upload, varies the available bandwidth, and compares how different queue policies affect both alarm delivery and upload speed.

[Live demo](https://qihangfeng.github.io/UplinkLab/) **|** [Recorded trials](frontend/public/replays) **|** [Engineering notes](docs/ENGINEERING_NOTES.md) **|** [Original design proposal](docs/PROJECT_PROPOSAL.md)

[Getting started](#getting-started) **|** [Results](#results) **|** [System architecture](#system-architecture) **|** [Tech stack](#tech-stack) **|** [How it works](#how-it-works) **|** [Benchmarks](docs/validation.md) **|** [Credits](#credits)

[![Alarm 103 is overdue with FIFO and arrived in 12.4 ms with strict priority](docs/alarm-replay.png)](https://qihangfeng.github.io/UplinkLab/#queues)

When the link drops from 12 to 4 Mbps, alarm #103 arrives in **12.4 ms** with strict priority. In the FIFO run, the same alarm is still in transit at 143.9 ms and reaches the receiver after **242.2 ms**.

## Getting started

### 1. Follow an alarm in your browser

Open the [queue replay](https://qihangfeng.github.io/UplinkLab/#queues) and click **Follow alarm #103**. The left router serves packets in arrival order. The right router gives waiting alarms priority over backup traffic. Drag the slider to follow both runs in slow motion.

Choose **Back to full replay**, then **Play** to see the entire upload. Change the alarm deadline to recalculate how many alarms arrived on time. The animation uses recorded send and receive times. Packet positions between those events are illustrative.

### 2. Run the viewer locally

For the recorded experiments, you only need Git, Node.js 24 and npm.

```sh
git clone https://github.com/QihangFeng/UplinkLab.git
cd UplinkLab
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open the local URL printed by Vite. To create an offline copy, run `npm --prefix frontend run portable` and open `frontend/dist/UplinkLab.html`. See the [viewer guide](docs/viewer.md) for playback controls and local experiment submission.

### 3. Run a new experiment

Use a Linux or WSL2 shell at the repository root. The [Linux setup guide](docs/experiments.md#build-on-linux-or-wsl2) lists the required tools and kernel features. The Python runner needs Python 3.10+ and PyYAML 6.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
python3 -m experiments run experiments/scenarios/quick.yaml
```

The [quick scenario](experiments/scenarios/quick.yaml) runs each of three queue policies twice. Each upload lasts six seconds, with two seconds at each rate in the 12 → 4 → 12 Mbps profile. Open `report.md` in the printed run directory to compare results. The numbered JSON files contain the original measurements.

To try a measured rate profile, run `python3 -m experiments run experiments/scenarios/fjordlink.yaml`. The [experiment guide](docs/experiments.md#compare-policies-from-yaml) covers reruns, data validation and independent network checks.

## Results

We sent one UDP alarm every 20 ms while a TCP connection continuously uploaded data. Each policy ran against the same sequence of link rates. The table shows the first repetition of each recorded scenario.

| Scenario | Queue policy | Alarms on time | P99 alarm delay | TCP goodput |
|---|---|---:|---:|---:|
| [Capacity drop](frontend/public/replays/drop.json) · 100 ms deadline | FIFO | 186/300 | 276.46 ms | 8.887 Mbps |
| | Strict priority | **300/300** | 13.14 ms | 8.887 Mbps |
| | Deficit round robin | **300/300** | 13.71 ms | 8.887 Mbps |
| [FjordLink](frontend/public/replays/fjordlink.json) · 30 ms deadline | FIFO | 764/1,500 | 40.00 ms | **45.288 Mbps** |
| | Strict priority | **1,500/1,500** | 10.93 ms | 43.893 Mbps |
| | Deficit round robin | **1,500/1,500** | 11.03 ms | 43.630 Mbps |

During the capacity drop experiment, strict priority delivered **114 more alarms on time** than FIFO at the same measured upload speed. On the 30-second FjordLink trace, it delivered **736 more alarms on time** while the upload averaged **1.395 Mbps less**.

Lost alarms count as misses. P99 is the 99th percentile of delay among delivered alarms. TCP goodput counts payload bytes received during the upload. FIFO uses one 100-packet buffer, while the other policies split that space into two 50-packet queues. These results compare complete configurations over short runs. Buffer allocation and scheduling both affect the outcome.

**Can we run trials in parallel?** Across [72 benchmark trials](docs/validation.md) on one WSL2 laptop, two worker slots increased throughput by 47–49% over serial execution. With three slots, FIFO missed 14 more deadlines per 150 alarms in the first comparison and showed no change in the repeat. The default stays at one slot.

## System architecture

The public demo reads saved measurements in the browser. The local lab runs new experiments through the scheduler and workers shown below.

![The local viewer submits experiments to Spring Boot. PostgreSQL tracks trial ownership while C++ workers run isolated Linux networks. A controller coordinates the two gateways over gRPC.](docs/architecture.svg)

The scheduler decides **which worker owns a trial**. Inside a shared uplink trial, a separate controller decides **how much bandwidth each gateway can use**. Watch a [worker take over an expired lease](https://qihangfeng.github.io/UplinkLab/#recovery) or [gateways fall back to local limits](https://qihangfeng.github.io/UplinkLab/#gateways) during a controller outage.

### Tech stack

| Component | Technologies |
|---|---|
| [Replay viewer](frontend/src) | React, TypeScript, D3.js, Playwright |
| [Scheduling](backend) and [validation](experiments) | Java 21, Spring Boot, PostgreSQL, Python |
| [Workers and network trials](native) | C++20, Linux network namespaces, `tc`, TCP, UDP |
| [Gateway coordination](docs/gateways.md) | gRPC, Protocol Buffers |
| [Operations](docs/operations.md) | Docker Compose, Prometheus, Grafana, GitHub Actions |

## How it works

### One router, two kinds of traffic

The [C++20 runner](native) creates a sender, router and receiver in separate Linux network namespaces. The route stays fixed. Linux traffic control changes the router’s outgoing rate while TCP adjusts to congestion. FIFO uses one queue, strict priority serves alarms first, and deficit round robin gives each queue a turn with a byte budget.

The [Python runner](experiments) reads a YAML scenario, varies the policy order and checks each trial’s timing before producing a comparison. A historical trace supplies the link rates. Each trial generates fresh TCP traffic, so the sender can respond to the queue it encounters.

### Two gateways sharing one link

In the [gateway replay](https://qihangfeng.github.io/UplinkLab/#gateways), two clients upload through separate gateways. When the provider drops to 8 Mbps, fixed limits of 6 Mbps each still allow 12 Mbps in total. The coordinated gateways report demand over gRPC and apply short-lived bandwidth grants from a controller.

Click **Watch the outage**. When the controller stops renewing grants, each gateway falls back to 1 Mbps. After the restart, their combined limit returns to 8 Mbps. The [gateway guide](docs/gateways.md) explains how the controller reallocates capacity and how gateways reject stale grants.

### Two workers finishing the same trial

The [Spring Boot scheduler](backend) stores experiments and worker leases in PostgreSQL. In the [worker recovery test](https://qihangfeng.github.io/UplinkLab/#recovery), we pause worker A until its lease expires. Worker B takes over and finishes the trial. When A resumes, the scheduler rejects its late result. The [recording](frontend/public/replays/recovery.json) shows two attempts and one accepted result.

The [local service guide](docs/service.md) covers the scheduler and workers. The public [React, TypeScript and D3 viewer](frontend/src) replays saved measurements. Running new experiments requires the local lab.

## Credits

UplinkLab provides the experiment runner, gateway coordination, worker recovery and interactive replay. The queue disciplines come from Linux traffic control.

The [FjordLink dataset](https://doi.org/10.1145/3748749.3749085) by Birkan Denizer, Nils Dohse and Olaf Landsiedel (2025) is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We rounded one-second UDP upload measurements to kbit/s and used them as a proxy for available bandwidth. The [replay window](experiments/profiles/fjordlink.yaml) and [later window](experiments/profiles/later.yaml) record the source files, checksums and conversion.
