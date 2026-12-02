"""Local controls for the FaultLab dashboard. Start with python -m dashboard.service."""
import json
import math
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path

import requests
from flask import Flask, abort, jsonify, request, send_file

import reset
from faultlab.controller import ScenarioExecutionError, check_schedule
from faultlab.docker_cli import DockerCompose
from faultlab.local_stack import LOCAL_URL, ensure_local_engine, stack_lock
from recording.aggregate_results import aggregate_experiments
from recording.comparator import compare_experiments
from recording.experiment_runner import run_experiment
from recording.replay import replay_experiment

ROOT = Path(__file__).resolve().parents[1]
ADDRESS = "127.0.0.1:8071"
TEMPLATES = {"latency": "latency", "packet_loss": "packet-loss",
             "disconnect": "disconnect", "process_failure": "process-failure"}
RUN_ID = re.compile(r"dashboard-(latency|packet_loss|disconnect|process_failure)-\d{8}T\d{6}Z-[0-9a-f]{8}")
MESSAGES = {"run_started": "Sending requests", "fault_apply_started": "Applying fault",
            "fault_applied": "Fault active", "fault_cleanup_started": "Cleaning up",
            "fault_cleaned": "Cleanup verified", "run_completed": "Finishing request measurements"}


def number(data, key, low, high, integer=False):
    value = data.get(key)
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError(f"{key} must be between {low} and {high}.")
    if integer and type(value) is not int:
        raise ValueError(f"{key} must be a whole number.")
    return value


def make_settings(data):
    fault = data.get("fault")
    if not isinstance(fault, str) or fault not in TEMPLATES:
        raise ValueError("Choose one of the four FaultLab faults.")
    required = {"fault", "start", "duration", "requests", "interval", "timeout"}
    parameter = {"latency": "latency_ms", "packet_loss": "loss_percent"}.get(fault)
    if parameter:
        required.add(parameter)
    if set(data) != required:
        raise ValueError("Send only the settings shown for the selected fault.")
    start = number(data, "start", 0, 60)
    duration = number(data, "duration", 0.1, 60)
    scenario = read(ROOT / "scenarios" / f"valid-{TEMPLATES[fault]}.json")
    scenario["scenario_id"] = f"dashboard-{fault}"
    scenario["safety"]["max_total_duration_seconds"] = max(1, math.ceil(start + duration))
    action = scenario["actions"][0]
    action.update(start_after_seconds=start, duration_seconds=duration)
    if fault == "latency":
        action["parameters"] = {"latency_ms": number(data, parameter, 1, 5000)}
    elif fault == "packet_loss":
        action["parameters"] = {"loss_percent": number(data, parameter, 0.1, 100)}
    elif fault == "process_failure":
        action["parameters"]["restart_after_seconds"] = duration
    check_schedule(scenario)
    workload = dict(server_url=LOCAL_URL, request_count=number(data, "requests", 1, 300, True),
                    request_interval=number(data, "interval", 0.05, 5),
                    request_timeout=number(data, "timeout", 0.1, 10),
                    recovery_seconds=2, collect_all_requests=True)
    return scenario, workload


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def prepare_server():
    """Bring up only the demo service before handing the stack to the runner."""
    with stack_lock():
        docker = DockerCompose(command_timeout_seconds=240)
        ensure_local_engine(docker)
        if not docker.compose(["ps", "--status", "running", "-q", "server"]).stdout.strip():
            docker.compose(["up", "-d", "--wait", "server"])

def bundle(folder):
    data = {name: read(folder / name) for name in
            ("summary.json", "scenario.json", "observations.json", "replay_metadata.json", "workload_config.json", "measurement_timing.json")
            if (folder / name).is_file()}
    events = folder / "events.jsonl"
    if events.is_file():
        data["events.jsonl"] = [json.loads(line) for line in events.read_text(encoding="utf-8").splitlines() if line]
    return data


def journal_entry(folder):
    data = bundle(folder)
    summary = data["summary.json"]
    if summary["run_id"] != folder.name:
        raise ValueError("Run ID differs from its folder")
    if datetime.fromisoformat(summary["started_at"]).utcoffset() is None:
        raise ValueError("Run start time needs a time zone")
    events = data.get("events.jsonl")
    if events is not None and any(event["run_id"] != folder.name for event in events):
        raise ValueError("Event log belongs to another run")
    requests_record = data.get("observations.json")
    if requests_record is not None and requests_record.get("run_id") != folder.name:
        raise ValueError("Observation IDs differ")
    rows = requests_record["observations"] if requests_record is not None else None
    timeout_count = None
    if rows is not None and all(r["success"] or isinstance(r.get("timed_out"), bool) for r in rows):
        timeout_count = sum(r.get("timed_out") is True for r in rows)
    live_events = events is not None and summary.get("dry_run") is False
    actions = summary["actions"]
    cleaned = (bool(actions) and len(actions) == summary.get("actions_requested", len(actions))
               and not summary.get("cleanup_errors") and all(a.get("cleanup_verified") is True for a in actions))
    return dict(run_id=folder.name, fault=summary["scenario_id"].removeprefix("dashboard-"),
                started=summary["started_at"], status=summary["status"],
                replay_of=data.get("replay_metadata.json", {}).get("original_run_id"),
                confirmed=sum(e["event_type"] == "fault_applied" for e in events) if live_events else None,
                requests=len(rows) if rows is not None else None,
                failures=sum(not r["success"] for r in rows) if rows is not None else None,
                timeouts=timeout_count, cleanup=cleaned and summary.get("dry_run") is False,
                timing=data.get("measurement_timing.json"), files=list(data))


def check_replay(folder):
    # Only replay a dashboard-created, single-server workload with the same bounded settings.
    data = bundle(folder)
    s, w = data.get("scenario.json", {}), data.get("workload_config.json", {})
    if data["summary.json"].get("status") != "passed" or not w or len(s.get("actions", [])) != 1:
        raise ValueError("Replay needs a completed run with a saved workload.")
    a = s["actions"][0]
    settings = dict(fault=a["type"], start=a["start_after_seconds"], duration=a["duration_seconds"],
                    requests=w.get("request_count"), interval=w.get("request_interval"), timeout=w.get("request_timeout"))
    for key in ("latency_ms", "loss_percent"):
        if key in a["parameters"]:
            settings[key] = a["parameters"][key]
    expected_scenario, expected_workload = make_settings(settings)
    expected_workload.update(observation_duration=None, input_value=10)
    if s != expected_scenario or w != expected_workload or data["summary.json"].get("dry_run") is not False:
        raise ValueError("The saved settings do not match a live dashboard experiment.")


def create_app(results=None):
    results = Path(results or ROOT / "results" / "experiments")
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 4096
    lock = threading.Lock()
    state = dict(job=0, busy=False, message="Ready", history=[], run_id=None, error=None)

    def update(**values):
        with lock:
            state.update(values)

    def progress(message):
        with lock:
            if message != state["message"]:
                state["message"] = message
                state["history"] = [*state["history"], message]

    def on_event(event):
        message = MESSAGES.get(event["event_type"])
        if message:
            progress(message)

    def folder_for(run_id):
        if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
            raise ValueError("Choose a run saved by this dashboard.")
        folder = results / run_id
        if folder.resolve().parent != results.resolve() or not (folder / "summary.json").is_file():
            raise ValueError("This run is no longer in the results folder.")
        return folder

    def start(action, first):
        with lock:
            if state["busy"]:
                return jsonify(error="An experiment or reset is already running."), 409
            state.update(job=state["job"]+1, busy=True, message=first, history=[first], run_id=None, error=None)

        def work():
            try:
                message = action()
                progress(message)
            except Exception as exc:
                if isinstance(exc, ScenarioExecutionError):
                    update(run_id=exc.summary_path.parent.name)
                update(error=str(exc))
                progress("Stopped with an error")
            finally:
                update(busy=False)

        threading.Thread(target=work, daemon=False).start()
        return jsonify(accepted=True), 202

    @app.before_request
    def local_only():
        if request.host != ADDRESS or request.remote_addr != "127.0.0.1":
            abort(403)
        if request.method == "POST":
            if (request.headers.get("Origin") != f"http://{ADDRESS}"
                    or request.headers.get("X-FaultLab") != "dashboard" or not request.is_json):
                abort(403)
            if not isinstance(request.get_json(), dict):
                raise ValueError("Send a JSON object with the experiment settings.")

    @app.after_request
    def local_headers(response):
        response.headers.update({"Cache-Control": "no-store", "X-Frame-Options": "DENY",
                                 "X-Content-Type-Options": "nosniff"})
        return response

    @app.errorhandler(ValueError)
    def invalid(exc):
        return jsonify(error=str(exc)), 400

    @app.get("/")
    def index():
        html = (ROOT / "dashboard/index.html").read_text(encoding="utf-8")
        html = html.replace("<!-- local controls panel -->", (ROOT / "dashboard/controls.html").read_text(encoding="utf-8"))
        html = html.replace("<!-- local styles -->", '<link rel="stylesheet" href="/workspace.css">')
        return html.replace("<!-- local controls script -->", '<script src="/journal.js"></script><script src="/controls.js"></script>')

    @app.get("/workspace.css")
    def styles():
        return send_file(ROOT / "dashboard/workspace.css")

    @app.get("/journal.js")
    def journal_script():
        return send_file(ROOT / "dashboard/journal.js")

    @app.get("/api/journal")
    def journal():
        entries, unreadable = [], []
        for report in results.glob("dashboard-*/summary.json"):
            if RUN_ID.fullmatch(report.parent.name):
                try:
                    entries.append(journal_entry(folder_for(report.parent.name)))
                except (OSError, ValueError, KeyError, TypeError, AttributeError):
                    unreadable.append(report.parent.name)
        return jsonify(entries=sorted(entries, key=lambda row: row["started"], reverse=True), unreadable=unreadable)

    @app.get("/api/health-check")
    def health_check():
        start = time.perf_counter()
        try:
            reply = requests.get(LOCAL_URL + "/health", timeout=2, allow_redirects=False)
            healthy = reply.status_code == 200 and reply.json().get("status") == "healthy"
        except (requests.RequestException, ValueError, AttributeError):
            healthy = False
        return jsonify(healthy=healthy, elapsed_ms=round((time.perf_counter()-start)*1000, 1))

    @app.get("/controls.js")
    def script():
        return send_file(ROOT / "dashboard/controls.js")

    @app.get("/api/status")
    def status():
        with lock:
            return jsonify(state)

    @app.get("/api/runs")
    def runs():
        items = [p.parent for p in results.glob("dashboard-*/summary.json") if RUN_ID.fullmatch(p.parent.name)]
        return jsonify([p.name for p in sorted(items, key=lambda p: p.stat().st_mtime_ns, reverse=True)])

    @app.get("/api/runs/<run_id>")
    def run_data(run_id):
        return jsonify(bundle(folder_for(run_id)))

    @app.post("/api/runs")
    def run():
        scenario, workload = make_settings(request.get_json())

        def perform():
            prepare_server()
            result = run_experiment(scenario, results_dir=results, on_event=on_event, **workload)
            update(run_id=result["summary"]["run_id"])
            if result["workload_errors"]:
                raise RuntimeError("Workload stopped early: " + ", ".join(result["workload_errors"]))
            return "Experiment completed"
        return start(perform, "Experiment starting")

    @app.post("/api/replay")
    def replay():
        data = request.get_json()
        if set(data) != {"run_id", "trials"}:
            raise ValueError("Choose a saved run and the number of replays.")
        original = folder_for(data["run_id"])
        count = number(data, "trials", 1, 10, True)
        check_replay(original)

        def perform():
            prepare_server()
            pairs = []
            for i in range(count):
                progress(f"Starting replay {i + 1} of {count}")
                summary = replay_experiment(original, results_dir=results, on_event=on_event)
                replay_folder = results / summary["run_id"]
                pairs.append((original, replay_folder))
                comparison = compare_experiments(original, replay_folder)
                aggregate = aggregate_experiments(pairs)
                for name, report in (("comparison", comparison), ("aggregate", aggregate)):
                    (replay_folder / f"{name}.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
                update(run_id=summary["run_id"])
            return "Replay completed" if count == 1 else f"Completed {count} replays"
        return start(perform, "Replay starting")

    @app.get("/api/runs/<run_id>/comparisons")
    def comparisons(run_id):
        folder = folder_for(run_id)
        return jsonify({name: read(folder / f"{name}.json") for name in ("comparison", "aggregate")
                        if (folder / f"{name}.json").is_file()})

    @app.post("/api/reset")
    def reset_stack():
        if request.get_json():
            raise ValueError("Reset does not take any settings.")

        def perform():
            with stack_lock():
                ensure_local_engine(DockerCompose())
                if reset.main(server_url_override=LOCAL_URL):
                    raise RuntimeError("Reset failed. Check Docker Desktop and the dashboard terminal for details.")
            return "Environment reset. Health, process response, and network cleanup passed."
        return start(perform, "Resetting the FaultLab environment")

    return app


if __name__ == "__main__":
    os.chdir(ROOT)
    os.environ["COMPOSE_FILE"] = str(ROOT / "compose.yaml")
    os.environ["COMPOSE_PROJECT_NAME"] = "faultlab"
    create_app().run(host="127.0.0.1", port=8071, debug=False, use_reloader=False)
