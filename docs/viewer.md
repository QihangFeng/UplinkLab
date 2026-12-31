# Replay viewer

The viewer uses React, TypeScript, Vite and D3. The paired controls follow [PushT](https://github.com/QihangFeng/efficient-robotic-pushing-with-diffusion-policy). The typography and blue navigation follow [Qihang Feng’s portfolio](https://github.com/QihangFeng/portfolio).

## Run the recorded demo

Use Node 24 and npm from the repository root. No Linux services are needed for these recordings.

```sh
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open the printed loopback address. For an offline copy, run `npm --prefix frontend run portable` and open `frontend/dist/UplinkLab.html` directly. It includes all recordings, diagrams, styles and fonts. The standard static build starts at `frontend/dist/index.html` and needs HTTP.

- **Queue policies** opens on a 12 → 4 → 12 Mbps drop. Choose **Follow alarm #103** to watch the first trial in slow motion. The device is backing up files while sending urgent alarms. The route stays fixed. FIFO serves packets in arrival order, strict priority serves waiting alarms first, and DRR alternates byte budgets between queues. The dot on each delay chart stays on the selected alarm. Switch to the FjordLink upload to inspect the trade-off on a measured rate profile. The recorded UDP throughput shapes the link. The TCP traffic and alarms were generated in the lab.
- **Gateways** opens during an injected controller outage. Select A or B, then compare fixed caps, equal shares or weighted demand. The purple line shows the installed limit. The dashed line shows the provider capacity. The TCP trace shows the receiver's one-second averages. At three seconds A switches from a light upload to continuous demand. B stays busy.
- **Worker recovery** follows one trial through the scheduler pool. Worker A stops renewing its lease and B takes over. Watch the PostgreSQL count change from zero to one when B finishes. It stays at one when A returns late. Click any event to inspect the diagram at that time.

### How to read the animation

The diagram uses the same clock as the plots. Each side replays a separate Linux trial. On both **Queue policies** and **Gateways**, one moving dash passes a point for every megabyte of TCP payload received. The viewer spreads each second's bytes evenly over that second. If TCP goodput falls from 12 to 4 Mbps, the dashes move at one-third speed. Link capacity and gateway limits can differ from the rate the receiver actually sees.

Alarm departure and arrival times come from the recording. Positions between those events illustrate the queue policy. Blue blocks widen as link capacity falls to suggest congestion while their centers keep pace with the upload. The lab does not record queue depth or per-hop delays. Lost alarms have no known arrival and appear only in the chart and totals. Final counts include arrivals after the upload ends.

Choose **Watch the outage** to follow the controller stopping, grants expiring and coordination resuming. Purple pulses show a sample of demand reports and returning grants. Grant application times come from the recording. Signal travel times are illustrative. A red shared link means the installed limits exceed capacity. The blue and teal bar shows the combined TCP payload received from A and B during the labeled second. It can differ from the instantaneous limits, especially during a change. Selecting a gateway changes its charts while the bar continues to cover both uploads.

In **Worker recovery**, the recording places lease expiry and reassignment about one millisecond apart. **Slow down key events** gives the handoff and the gap between the two result submissions 1.5 seconds each at 1×. Uncheck it to play at the selected speed throughout. The timeline and event list always use recorded time. The expiry event marks when the database recorded expiry on reassignment. The diagram illustrates the injected pause and message paths. The recording does not identify every heartbeat or the precise time the worker paused.

Slow motion changes playback only. Metrics still cover the labeled interval. Use **Back to full replay** to start from the beginning. During zoom, counters include only alarms sent within the selected interval. At its end, the link stays on the last selected second and the final counters include later arrivals from those sends. Each gateway panel follows its own trial's controller timestamps. A single-policy batch displays and exports one trial at a time.

Under **Run details and data**, download the selected trials as JSON. The original definition and full measurements stay intact. The `view` object records the displayed alarm deadline in milliseconds, the inclusive `start_s`, the exclusive `end_s` and, for a shared link, the selected gateway (A or B). Trial order matches the comparison from left to right.

Use Play, the time slider or a chart click to move both cursors. The summary covers the displayed interval. Drag across a chart to zoom both policies to whole seconds. The byte counters cannot resolve fractions of a second. A selected interval includes its start and excludes its end. Alarm delivery uses actual send times and an inclusive deadline. The orange markers indicate late arrivals. A red cross and a gap indicate a lost alarm. Adjusting the deadline changes the classification in the browser without changing the recordings. The axes for alarm delay scale independently so small variations remain visible.

## Run a new experiment

Start the [local service and worker](service.md) first. Enable the gateway build to submit shared-uplink trials. Run `npm --prefix frontend run lab` and open the **Local lab** tab. Choose a template or import a self-contained YAML file created with `python3 -m experiments export`. Edit or export it, then submit the definition. The browser follows the batch, can cancel unfinished trials and reopens complete matched blocks using the same viewer. It remembers the most recent experiment ID on this browser origin.

The Vite dev server proxies experiment requests to `http://127.0.0.1:8080` by default. Set `UPLINK_API` to point to another trusted local scheduler. For Windows with the service inside WSL and no localhost forwarding, use this instead in PowerShell.

```powershell
$env:UPLINK_WSL = 'Ubuntu'
$env:UPLINK_PORT = '8080'
npm --prefix frontend run lab
```

This optional transport runs curl inside the named distribution for experiment routes only. Keep Vite and the service on loopback. Neither the proxy nor the local editor is included in the public site.

## Verify and release

```sh
npm --prefix frontend test
npm --prefix frontend run portable
npm --prefix frontend run e2e
```

The Playwright suite uses installed Chrome locally and Chromium in CI. It checks synchronized plots, threshold changes, zoom, recovery events, small screens, offline playback and a local API fixture. The production build contains only the four designated recordings under `frontend/public/replays`. The [exporter](../experiments/export_demo.py) requires the original local run folders and a successful takeover capture. Run `UPLINK_CAPTURE_TAKEOVER=build/takeover.json python3 tests/service_check.py Service.test_takeover` from the configured WSL shell to record a new recovery, then `python3 -m experiments.export_demo`. Review any change to the public recordings.

The [Replay viewer workflow](../.github/workflows/viewer.yml) verifies pushes and pull requests. Release is a separate manual dispatch on main with GitHub Pages configured for Actions. The site serves the contents of `frontend/dist` only. It has no dependency on the scheduler or laptop.

## Recording sources

The capacity drop and shared uplink are synthetic workloads executed on Linux. The measured profile comes from [FjordLink](https://doi.org/10.1145/3748749.3749085), Birkan Denizer, Nils Dohse and Olaf Landsiedel (2025), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [profile](../experiments/profiles/fjordlink.yaml) records the archive, member checksum and rounding to integer kbit/s. The run details in the viewer include this attribution and a download of the selected measurements.
