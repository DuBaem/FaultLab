import json
import threading
import time

import pytest

from dashboard import service


BASE = "http://" + service.ADDRESS
HEADERS = {"Origin": BASE, "X-FaultLab": "dashboard"}
SETTINGS = {"fault": "latency", "latency_ms": 50, "start": 1, "duration": 2,
            "requests": 20, "interval": 0.2, "timeout": 1}


@pytest.fixture
def client(tmp_path):
    return service.create_app(tmp_path).test_client()


@pytest.mark.parametrize("fault,extra", [
    ("latency", {"latency_ms": 250}), ("packet_loss", {"loss_percent": 25}),
    ("disconnect", {}), ("process_failure", {}),
])
def test_single_local_target_and_workload(fault, extra):
    data = dict(SETTINGS, fault=fault)
    del data["latency_ms"]
    scenario, workload = service.make_settings({**data, **extra})
    assert [t["service"] for t in scenario["targets"]] == ["server"]
    action, = scenario["actions"]
    assert (action["type"], action["duration_seconds"]) == (fault, 2)
    assert workload["server_url"] == service.LOCAL_URL
    assert workload["collect_all_requests"] is True


@pytest.mark.parametrize("change", [
    {"url": "https://example.org"}, {"requests": True}, {"interval": 0},
    {"requests": 1.5}, {"duration": 61}, {"latency_ms": float("nan")},
    {"fault": []}, {"loss_percent": 10},
])
def test_api_rejects_invalid_settings(client, change):
    response = client.post("/api/runs", base_url=BASE, headers=HEADERS, json={**SETTINGS, **change})
    assert response.status_code == 400


@pytest.mark.parametrize("headers,base_url", [
    ({}, BASE), ({"Origin": "http://example.org", "X-FaultLab": "dashboard"}, BASE),
    (HEADERS, "http://example.org"),
])
def test_controls_require_local_host_and_same_origin(client, headers, base_url):
    assert client.post("/api/reset", base_url=base_url, headers=headers, json={}).status_code == 403


def test_one_operation_at_a_time(client, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    def reset(**kwargs):
        entered.set()
        assert release.wait(3)
        return 0
    monkeypatch.setattr(service, "ensure_local_engine", lambda _: None)
    monkeypatch.setattr(service.reset, "main", reset)
    try:
        assert client.post("/api/reset", base_url=BASE, headers=HEADERS, json={}).status_code == 202
        assert entered.wait(2)
        assert client.post("/api/runs", base_url=BASE, headers=HEADERS, json=SETTINGS).status_code == 409
    finally:
        release.set()
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        state = client.get("/api/status", base_url=BASE).json
        if not state["busy"]:
            break
        time.sleep(0.01)
    assert state["message"].startswith("Environment reset.")


def test_replay_revalidates_saved_target_and_workload(tmp_path):
    scenario, workload = service.make_settings(SETTINGS)
    workload.update(observation_duration=None, input_value=10)
    def save(name, value):
        (tmp_path / name).write_text(json.dumps(value), encoding="utf-8")
    save("scenario.json", scenario)
    save("summary.json", {"status": "passed", "dry_run": False})
    save("workload_config.json", workload)
    service.check_replay(tmp_path)
    save("workload_config.json", {**workload, "server_url": "https://example.org"})
    with pytest.raises(ValueError):
        service.check_replay(tmp_path)


def test_dashboard_html_keeps_offline_viewer_separate(client):
    page = client.get("/", base_url=BASE).get_data(as_text=True)
    assert 'id="lab-form"' in page and 'src="/controls.js"' in page
    offline = (service.ROOT / "dashboard/index.html").read_text(encoding="utf-8")
    assert 'id="lab-form"' not in offline and 'src="/controls.js"' not in offline


def test_journal_reports_measured_outcomes_and_excludes_unrelated_events(client, tmp_path):
    name = "dashboard-packet_loss-20261130T020000Z-1234abcd"
    folder = tmp_path / name
    folder.mkdir()
    summary = dict(run_id=name, scenario_id="dashboard-packet_loss", started_at="2026-11-30T02:00:00Z",
                   status="passed", dry_run=False, actions=[{"cleanup_verified": True}])
    (folder / "summary.json").write_text(json.dumps(summary))
    observations = dict(run_id=name, observations=[{"success": True}, {"success": False}])
    (folder / "observations.json").write_text(json.dumps(observations))
    events = folder / "events.jsonl"
    events.write_text(json.dumps({"run_id": name, "event_type": "fault_applied"}))
    entry, = client.get("/api/journal", base_url=BASE).json["entries"]
    assert (entry["confirmed"], entry["failures"], entry["requests"]) == (1, 1, 2)
    assert entry["timeouts"] is None and entry["timing"] is None and entry["cleanup"]
    (folder / "summary.json").write_text(json.dumps({**summary, "dry_run": True}))
    simulated = service.journal_entry(folder)
    assert simulated["confirmed"] is None and not simulated["cleanup"]
    events.write_text(json.dumps({"run_id": "another-run", "event_type": "fault_applied"}))
    assert client.get("/api/journal", base_url=BASE).json == {"entries": [], "unreadable": [name]}


def test_health_check_uses_fixed_local_target(client, monkeypatch):
    def unavailable(url, *, timeout, allow_redirects):
        assert url == service.LOCAL_URL + "/health" and timeout == 2 and not allow_redirects
        raise service.requests.ConnectionError()

    monkeypatch.setattr(service.requests, "get", unavailable)
    response = client.get("/api/health-check", base_url=BASE).json
    assert response["healthy"] is False and response["elapsed_ms"] >= 0
