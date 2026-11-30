# FaultLab

FaultLab lets us see what happens to an HTTP request when something goes wrong. Our client sends the number 10 to a small Flask server and expects 20 back. We repeat that request before, during, and after a fault to see which requests slow down, which fail, and how quickly the service recovers.

## Run an experiment from the dashboard

Start Docker Desktop in Linux container mode. From the root of this checkout, install the Python dependencies and start the dashboard:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m dashboard.service
```

Open **http://127.0.0.1:8071** on the same computer. Keep the terminal open during the experiment. FaultLab uses the local Compose project named `faultlab` and its demo server on port 5000.

1. **Home** opens the latest experiment saved on this computer. A fresh installation shows a labeled, recorded example. Open **Run**, choose a fault, and set its duration and request count. **Schedule** shows when the fault and cleanup should begin, measured from the start of the experiment.
2. Click **Run Experiment**. The dashboard starts the demo server if needed. The status history follows the controller through injection and cleanup. When the workload finishes, the results open automatically.
3. Read **Observed fault impact** and **Before / During fault / After fault**. For example, a 25% packet-loss setting applies to network packets. The failure and timeout counts tell you how many HTTP requests actually failed. If requests ran out before cleanup, recovery is marked unmeasured.
4. In **Replay**, select a saved run and click **Replay This Run**. Choose up to ten replays of the same original. Afterward, the Replay tab offers **Compare runs** for the latest pair and **Trial results** for that batch. Coverage is the number of matched IDs divided by the larger request count. Agreement considers only matched IDs.
5. In **Settings**, **Check server** checks the demo server's health. **Reset Environment** rebuilds it and verifies its health, response to a known request, and network queue. You can also save workload defaults in your browser.

For a group update, open **Reports**. Choose a date to list that Monday through Sunday in your browser's time zone. Each row opens the experiment behind it. **Download JSON** includes the run IDs, counts and files used for the report. Only experiments saved by the local dashboard appear in the weekly totals. The built-in example is always excluded.

**Results → Saved files and reports** lets you download the selected experiment's logs, measurements and available replay reports. New runs record the elapsed experiment time through writing the workload configuration and the time spent writing the observations and configuration. Older runs still open with their original evidence.

The timeline plots request completion times. Its shaded window runs from fault confirmation to the start of cleanup. The phase table follows the recorder's convention: it groups requests by when they *started*, and the middle phase lasts until cleanup *finished*. A request near a boundary can therefore appear outside the shaded area even when it belongs to the middle phase.

## Try the saved example offline

1. Open [dashboard/index.html](dashboard/index.html) on GitHub and click **Download raw file**.
2. Open the downloaded file in your browser. The chart shows a run we recorded in Docker. You can explore it offline.
3. Click **View example replay comparison** to see what happened when the runner repeated the experiment.

In the November 28 run, we set a 250 ms delay with 25 ms of jitter (variation) on packets leaving the server. The table shows the time for a complete HTTP request. That includes more than the delay on a single packet.

| Median HTTP response time | Before the delay | During the delay | After cleanup |
| --- | ---: | ---: | ---: |
| Original run | 8.36 ms | 513.38 ms | 7.18 ms |
| Replay | 8.71 ms | 519.72 ms | 17.89 ms |

The original recorded **29 requests** and the replay recorded **30**. The recorder matched them by request ID. All 29 matched requests succeeded in both runs. The extra request appears only in the replay. The controller verified cleanup after each run.

That pair covers latency. The team is still evaluating reproducibility across all four fault types.

## Open your own results

Choose **Open run folder** and select one run under `results/experiments/`. The dots show when successful requests finished. Crosses mark failures. Shading shows the interval between the controller confirming a fault and starting cleanup. Expand **Controller timing details** to see how long Docker took to apply and remove it.

| File in the run folder | What it tells you |
| --- | --- |
| `summary.json` | Whether the controller finished, how its timing compared with the plan, and whether cleanup passed. |
| `observations.json` | Each request's ID, response time, and outcome. If a run failed before saving this file, you can still open its controller summary. |
| `events.jsonl` | When the controller applied each fault and started cleanup, in UTC. |
| `scenario.json` | Which fault was configured and how long it was supposed to last. |
| `workload_config.json` | The request settings the runner saves for a replay. |
| `replay_metadata.json` | For a replay, the ID of the original run. |

If you have a saved comparison or aggregate report, choose **Open comparison JSON**. The dashboard displays the numbers Chidera's recorder calculated. The dashboard and the experiment folder can be in different places on your computer.

## Run FaultLab locally

This checkout includes Chidera's experiment runner, replay, and comparison code. The built-in example came from [backend commit 0ee0b14](https://github.com/DuBaem/FaultLab/tree/0ee0b1462dc8a974bf5535638335d2393e01391b). The following commands are also available for running the components individually.

Start Docker Desktop. From the repository folder, run these commands in PowerShell. The project uses Linux containers and tests with Python 3.12 in CI.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt
docker compose up -d --build --wait server
docker compose run --rm --build client
```

Look for `Health: PASS` and `Process: PASS`. The client calls `GET /health`, then sends a request to `POST /process` and checks the answer. It exits after those checks. The server stays up for experiments. Inside Compose the server is at `http://server:5000`. On your computer it is at `http://127.0.0.1:5000`.

### Take a baseline

```powershell
docker compose run --rm --build baseline
```

By default, the baseline sends 20 requests and saves a timestamped JSON file in `results/`. Check the success count and response times. For a quick check, use `docker compose run --rm -e BASELINE_REQUESTS=5 baseline`. The [integration reference](docs/INTEGRATION.md) lists the settings and explains the fields in the results.

### Record a run and replay it

The [sample scenarios](scenarios/) cover delay, packet loss, a disconnected network, and a stopped server. Each one targets the local Compose server. The validator checks the settings and rejects overlapping actions. You can check a file or preview its schedule first:

```powershell
python -m faultlab.scenario_validator scenarios/valid-latency.json
python -m faultlab.controller scenarios/demo-latency-packet-loss.json --dry-run
```

To record a live run like the dashboard example, paste this into PowerShell while the server is running:

```powershell
@'
from pathlib import Path
from faultlab.scenario_validator import load_and_validate
from recording.experiment_runner import run_experiment

scenario = load_and_validate(Path("scenarios/valid-latency.json"))
run = run_experiment(
    scenario, "http://127.0.0.1:5000",
    request_count=100, request_interval=0.2, request_timeout=2,
    recovery_seconds=2, observation_duration=14,
)
print(Path(run["observation_path"]).parent)
'@ | python -
```

Open the folder printed at the end in the dashboard. To repeat the experiment, run `python -m recording.replay "path-to-your-run-folder"` with that folder's actual path. The replay gets its own run ID.

For the two-fault controller demo, run a baseline, then start a longer workload in a second terminal with `docker compose run --rm -e BASELINE_REQUESTS=30 -e REQUEST_INTERVAL_SECONDS=0.5 -e REQUEST_TIMEOUT_SECONDS=1 baseline`. While it runs, use `python -m faultlab.controller scenarios/demo-latency-packet-loss.json` in the first terminal. The controller saves the fault events and timing summary. The baseline saves what the client experienced.

### Reset and test

The controller attempts cleanup after each fault. To rebuild the local server and check it from scratch, run `python reset.py`. Look for `RESET PASSED`. Reset checks the health endpoint, the response to a known request, and the server's network queue. Run another baseline to show how the server behaves after recovery.

With the server running and the development dependencies installed, this command runs the dashboard, backend, and recorder tests.

```powershell
python -m pytest tests recording
```

When you finish, run `docker compose down` to stop the local stack. The [event format](docs/integration-contract.md) and [network emulation notes](docs/tc-netem-research-notes.md) explain the timing and cleanup in more detail.

## Team

| Team member | Responsibility |
| --- | --- |
| Dubem Akukwe | Docker environment, client and server, baseline measurements, reset, and end-to-end integration. |
| Fidel Anyanwu | Scenario validation, fault timing, fault cleanup and verification, and the dashboard for saved results. |
| Chidera Chuka | Experiment runner, request recording, replay, and comparison. Chidera integrated the fault-verification work into the recording pipeline. |

We work on separate branches and ask a teammate to review changes before merging into `main`. The [earlier project plan](https://github.com/DuBaem/FaultLab/blob/a327151fe68679883248c9c17c15f719a65a1da6/README.md#planned-development-milestones) records the original milestones.

## Development assistance

On November 30, 2026, Codex helped implement and test the tabbed dashboard, weekly reports and save-time measurements using the team's meeting sketches.

On November 29, 2026, OpenAI Codex assisted with the local dashboard controls, results views, integration tests, and setup instructions.

OpenAI Codex generated the initial scenario-validator scaffold, examples, tests, and related README text on October 4, 2026. It assisted with the fault adapters, controller, examples, and tests on October 22, and with fault-reliability work on November 20 and 22. On November 27–28, it helped build and test the dashboard, check the saved results, and edit this guide. Under the course policy, these contributions count as AI-assisted work. Each student must personally review, modify, test, understand, and document any assisted work they retain.
