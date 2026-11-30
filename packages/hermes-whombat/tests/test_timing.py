"""Per-turn model request timing hooks (``whombat_hermes/timing.py``)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from whombat_hermes import settings, timing


@pytest.fixture(autouse=True)
def _reset_active_turns():
    with timing._lock:
        timing._active_turns.clear()
    yield
    with timing._lock:
        timing._active_turns.clear()


def _read_lines(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def test_records_first_and_further_model_requests_outside_pod(
    hermes_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ticks = iter([1000, 1450, 1600, 1950])
    monkeypatch.setattr(timing, "_now_ms", lambda: next(ticks))

    timing.on_pre_llm_call(session_id="sess_1", turn_id="turn_1", parent_session_id="")
    timing.on_pre_api_request(session_id="sess_1", turn_id="turn_1", api_call_count=1, retry_count=0)
    # Internal API retry on call 1 is ignored so it doesn't double-count.
    timing.on_pre_api_request(session_id="sess_1", turn_id="turn_1", api_call_count=1, retry_count=1)
    timing.on_post_api_request(session_id="sess_1", turn_id="turn_1")
    timing.on_pre_api_request(session_id="sess_1", turn_id="turn_1", api_call_count=2, retry_count=0)
    timing.on_post_api_request(session_id="sess_1", turn_id="turn_1")
    timing.on_post_llm_call(turn_id="turn_1")

    assert _read_lines(hermes_home / timing.PROFILE_TIMING_FILE) == [
        {"phase": "first_model_request", "atMs": 1000},
        {"phase": "model_response", "atMs": 1450},
        {"phase": "model_request", "atMs": 1600},
        {"phase": "model_response", "atMs": 1950},
    ]


def test_records_inside_session_dir_in_pod(hermes_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(settings.POD_ENV, "1")
    monkeypatch.setattr(timing, "_now_ms", lambda: 2500)

    timing.on_pre_llm_call(session_id="sess_pod", turn_id="turn_pod", parent_session_id="")
    timing.on_pre_api_request(session_id="sess_pod", turn_id="turn_pod", api_call_count=1, retry_count=0)
    timing.on_post_llm_call(turn_id="turn_pod")

    path = hermes_home / settings.TURNS_DIR / "sess_pod" / timing.SESSION_TIMING_FILE
    assert _read_lines(path) == [{"phase": "first_model_request", "atMs": 2500}]
    assert not (hermes_home / timing.PROFILE_TIMING_FILE).exists()


def test_ignores_background_review_and_subagent_calls(hermes_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timing, "_now_ms", lambda: 3000)

    # Background review fork never fires pre_llm_call.
    timing.on_pre_api_request(session_id="sess_1", turn_id="review_turn", api_call_count=1, retry_count=0)
    timing.on_post_api_request(session_id="sess_1", turn_id="review_turn")

    # Subagent carries a parent_session_id.
    timing.on_pre_llm_call(session_id="sess_child", turn_id="child_turn", parent_session_id="sess_1")
    timing.on_pre_api_request(session_id="sess_child", turn_id="child_turn", api_call_count=1, retry_count=0)

    assert not (hermes_home / timing.PROFILE_TIMING_FILE).exists()


def test_in_pod_without_valid_session_writes_nothing(hermes_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(settings.POD_ENV, "1")
    monkeypatch.setattr(timing, "_now_ms", lambda: 4000)

    timing.on_pre_llm_call(session_id="../bad", turn_id="turn_bad", parent_session_id="")
    timing.on_pre_api_request(session_id="../bad", turn_id="turn_bad", api_call_count=1, retry_count=0)

    assert not (hermes_home / settings.TURNS_DIR).exists()


def test_register_hooks_registers_all_four_hooks() -> None:
    registered: list[str] = []

    class FakeCtx:
        def register_hook(self, name: str, _cb) -> None:
            registered.append(name)

    timing.register(FakeCtx())
    assert registered == ["pre_llm_call", "post_llm_call", "pre_api_request", "post_api_request"]
