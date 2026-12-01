"""Hermes's post-answer review leaves a marker while it runs (HN-08): written when Hermes builds the review — before the
answer goes back — and removed when the review thread ends, however it ends; through Hermes's own spawn path."""

from __future__ import annotations

import threading
import types
from pathlib import Path

import pytest

from whombat_hermes import review

from .conftest import needs_hermes


@pytest.fixture
def profile(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    return tmp_path


def markers(profile: Path) -> list[str]:
    folder = profile / review.REVIEW_DIR
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


def test_the_marker_is_there_from_the_spawn_until_the_review_ends(profile: Path):
    ran = threading.Event()
    spawn = review.signalled(lambda agent, messages: (ran.set, "prompt"))
    target, prompt = spawn(object(), [])
    assert prompt == "prompt"
    assert len(markers(profile)) == 1
    target()
    assert ran.is_set()
    assert markers(profile) == []


def test_a_review_that_fails_still_removes_its_marker(profile: Path):
    def boom() -> None:
        raise RuntimeError("review failed")

    target, _ = review.signalled(lambda *a, **k: (boom, "p"))()
    with pytest.raises(RuntimeError):
        target()
    assert markers(profile) == []


def test_wrapping_twice_wraps_once(profile: Path):
    spawn = review.signalled(lambda *a, **k: (lambda: None, "p"))
    assert review.signalled(spawn) is spawn


@needs_hermes
def test_through_hermes_spawn_path(profile: Path, monkeypatch: pytest.MonkeyPatch):
    import agent.background_review as background_review
    import run_agent

    monkeypatch.setattr(background_review, "spawn_background_review_thread",
                        background_review.spawn_background_review_thread)
    release, started = threading.Event(), threading.Event()

    def fake_review(agent, messages_snapshot, prompt, **_kwargs):
        started.set()
        release.wait(5)

    monkeypatch.setattr(background_review, "_run_review_in_thread", fake_review)
    review.install()
    # Hermes asks this after the review's target returned: the marker is gone by then.
    done = threading.Event()
    agent = types.SimpleNamespace(_maybe_requeue_preempted_review=lambda *a, **k: done.set())
    run_agent.AIAgent._spawn_background_review_now(agent, [{"role": "user", "content": "hi"}], review_memory=True)
    # Synchronously: the marker is there when the spawn returns, before the turn's answer would go out.
    assert len(markers(profile)) == 1
    assert started.wait(5)
    assert len(markers(profile)) == 1
    release.set()
    assert done.wait(5)
    assert markers(profile) == []


def test_a_turn_whose_policy_says_no_review_gets_none(profile: Path, monkeypatch: pytest.MonkeyPatch):
    """A Looks ahead check (Whombat looks-ahead.md): its policy's ``review: false`` makes the review do nothing."""
    from whombat_hermes import policy

    (profile / policy.POLICY_FILE).write_text('{"default": "block", "rules": [], "review": false}', encoding="utf-8")
    monkeypatch.setattr(policy, "_policy_file", policy.PolicyFile())
    ran = threading.Event()
    target, prompt = review.signalled(lambda *a, **k: (ran.set, "p"))()
    assert prompt == "p"
    assert markers(profile) == []
    target()
    assert not ran.is_set()


def test_review_must_be_true_or_false():
    from whombat_hermes import policy

    with pytest.raises(policy.PolicyError):
        policy.parse_policy({"rules": [], "review": "no"})
    assert policy.parse_policy({"rules": []}).review is True


def test_in_a_pod_the_agents_session_says_no_review(profile: Path, monkeypatch: pytest.MonkeyPatch):
    """In a person's pod the session's own policy decides, found by the agent's session when nothing is bound."""
    from whombat_hermes import policy, settings

    monkeypatch.setenv(settings.POD_ENV, "1")
    folder = profile / settings.TURNS_DIR / "s-check"
    folder.mkdir(parents=True)
    (folder / policy.SESSION_POLICY_FILE).write_text('{"default": "block", "rules": [], "review": false}', "utf-8")
    monkeypatch.setattr(policy, "_session_policies", policy.SessionPolicies())
    ran = threading.Event()
    agent = types.SimpleNamespace(session_id="s-check")
    target, _ = review.signalled(lambda *a, **k: (ran.set, "p"))(agent, [])
    target()
    assert not ran.is_set()
    assert markers(profile) == []


def test_in_a_pod_a_session_without_a_readable_policy_gets_no_review(profile: Path, monkeypatch: pytest.MonkeyPatch):
    from whombat_hermes import policy, settings

    monkeypatch.setenv(settings.POD_ENV, "1")
    monkeypatch.setattr(policy, "_session_policies", policy.SessionPolicies())
    ran = threading.Event()
    target, _ = review.signalled(lambda *a, **k: (ran.set, "p"))(types.SimpleNamespace(session_id="s-none"), [])
    target()
    assert not ran.is_set()


PRIVATE_POLICY = ('{"default": "allow", "rules": [], '
                  '"privateTools": {"tools": ["mcp__whombat__finance_*"], "message": "Not saved now."}}')


def test_a_turn_a_private_tool_ran_in_gets_no_review(profile: Path, monkeypatch: pytest.MonkeyPatch):
    """Finance's results (Whombat finance.md) never reach the review, which writes memory every later prompt reads."""
    from whombat_hermes import policy

    (profile / policy.POLICY_FILE).write_text(PRIVATE_POLICY, encoding="utf-8")
    monkeypatch.setattr(policy, "_policy_file", policy.PolicyFile())
    monkeypatch.setattr(policy, "_private_runs", policy.PrivateRuns())
    ran = threading.Event()
    spawn = review.signalled(lambda *a, **k: (ran.set, "p"))
    # Before any Finance call the review runs as ever.
    target, _ = spawn(object(), [{"role": "user", "content": "hi"}])
    target()
    assert ran.is_set()
    ran.clear()
    assert policy.pre_tool_call(tool_name="mcp__whombat__finance_overview") is None
    target, _ = spawn(object(), [{"role": "user", "content": "hi"}])
    target()
    assert not ran.is_set()
    assert markers(profile) == []


def test_a_turn_a_whombat_answer_showed_the_books_gets_no_review(profile: Path, monkeypatch: pytest.MonkeyPatch):
    """A conversation read that showed a Finance answer counts as a Finance call: the bridge's mark is there."""
    from whombat_hermes import policy

    mark = profile / "whombat-finance" / "dsp_1"
    (profile / policy.POLICY_FILE).write_text(
        PRIVATE_POLICY.replace('"message": "Not saved now."', f'"message": "Not saved now.", "seen": "{mark}"'),
        encoding="utf-8")
    monkeypatch.setattr(policy, "_policy_file", policy.PolicyFile())
    monkeypatch.setattr(policy, "_private_runs", policy.PrivateRuns())
    ran = threading.Event()
    spawn = review.signalled(lambda *a, **k: (ran.set, "p"))
    target, _ = spawn(object(), [{"role": "user", "content": "hi"}])
    target()
    assert ran.is_set()
    ran.clear()
    mark.parent.mkdir()
    mark.touch()
    target, _ = spawn(object(), [{"role": "user", "content": "hi"}])
    target()
    assert not ran.is_set()


def test_a_conversation_that_called_a_private_tool_gets_no_review(profile: Path, monkeypatch: pytest.MonkeyPatch):
    """A later Hermes on the same conversation (a recovered answer) reviews nothing of it either."""
    from whombat_hermes import policy

    (profile / policy.POLICY_FILE).write_text(PRIVATE_POLICY, encoding="utf-8")
    monkeypatch.setattr(policy, "_policy_file", policy.PolicyFile())
    monkeypatch.setattr(policy, "_private_runs", policy.PrivateRuns())
    ran = threading.Event()
    called = [{"role": "assistant", "tool_calls": [{"function": {"name": "mcp__whombat__finance_overview"}}]}]
    target, _ = review.signalled(lambda *a, **k: (ran.set, "p"))(object(), called)
    target()
    assert not ran.is_set()
