# FaultLab

FaultLab lets us see what happens to an HTTP request when something goes wrong. Our client sends the number 10 to a small Flask server and expects 20 back. We repeat that request before, during, and after a fault to see which requests slow down, which fail, and how quickly the service recovers.

## Try the dashboard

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

The runnable backend is on [chidera-reliability-integration](https://github.com/DuBaem/FaultLab/tree/chidera-reliability-integration). Use that checkout for the commands below. The dashboard example came from [backend commit 0ee0b14](https://github.com/DuBaem/FaultLab/tree/0ee0b1462dc8a974bf5535638335d2393e01391b).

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

To record a live run like the dashboard example, paste this into PowerShell on the **backend branch** while the server is running:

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

With the server running, these commands run the backend and recorder tests. The recorder's schema checker also needs `jsonschema`.

```powershell
python -m pip install "jsonschema[format]"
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

OpenAI Codex generated the initial scenario-validator scaffold, examples, tests, and related README text on October 4, 2026. It assisted with the fault adapters, controller, examples, and tests on October 22, and with fault-reliability work on November 20 and 22. On November 27–28, it helped build and test the dashboard, check the saved results, and edit this guide. Under the course policy, these contributions count as AI-assisted work. Each student must personally review, modify, test, understand, and document any assisted work they retain.
