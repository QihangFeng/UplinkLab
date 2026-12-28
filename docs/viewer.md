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
- **Worker recovery** uses actual attempt timestamps. Click an event to inspect it. The expiry timestamp is when PostgreSQL recorded expiry on reassignment. The pause is injected. The first rejection is preserved before the conflicting retry in the service test.

### How to read the animation

The diagram uses the same clock as the plots. Each side replays a separate Linux trial. Alarm departure and arrival times come from the recording. Positions between those events illustrate the queue policy. The lab does not record exact queue positions or per-hop delays. Lost alarms have no known arrival and appear only in the chart and totals. Final counts include arrivals after the upload ends. Moving dashes represent upload traffic averaged over each second.

Choose **Watch the outage** to follow the controller stopping, grants expiring and coordination resuming. Purple pulses illustrate grants ending at their recorded application times. Their travel time is illustrative. Both gateway limits remain visible while the selector changes which gateway's charts appear below. The limits show allowed rates. TCP goodput shows actual delivery.

Slow motion changes playback only. Metrics still cover the labeled interval. Use **Back to full replay** to start from the beginning.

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
