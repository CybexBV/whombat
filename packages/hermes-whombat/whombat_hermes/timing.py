"""Per-turn model request timing for the runner (`turn.timing`).

Hermes's ACP stream does not announce when the engine hands a prompt to the model client, so the plugin
observes ``pre_llm_call`` / ``post_llm_call`` and ``pre_api_request`` / ``post_api_request`` and appends
tiny JSON lines (``{"phase": "...", "atMs": <epoch ms>}``) where ``HermesProvider`` reads them:

- inside a person's pod: ``$HERMES_HOME/whombat-turns/<session>/timing.jsonl``;
- outside a pod: ``$HERMES_HOME/whombat-timing.jsonl``.

Only top-level user turns (those that entered ``pre_llm_call`` without a ``parent_session_id``) are
recorded, so background memory/skill review forks and subagent calls never mix into a turn's timings.
"""

from __future__ import annotations

from collections import OrderedDict
import json
import logging
import os
from pathlib import Path
import threading
import time
from typing import Any, Callable, Optional

from .settings import hermes_home, in_pod, session_dir, turn_session

logger = logging.getLogger(__name__)

SESSION_TIMING_FILE = "timing.jsonl"
PROFILE_TIMING_FILE = "whombat-timing.jsonl"

FIRST_MODEL_REQUEST = "first_model_request"
MODEL_REQUEST = "model_request"
MODEL_RESPONSE = "model_response"

_MAX_ACTIVE_TURNS = 256
_lock = threading.Lock()
# Maps turn_id -> [sanitized session id, whether first_model_request was already emitted].
_active_turns: OrderedDict[str, list[Any]] = OrderedDict()

# Overridable clock for unit tests.
_now_ms: Callable[[], int] = lambda: int(time.time() * 1000)


def _timing_path(session: Optional[str]) -> Optional[Path]:
    if in_pod():
        if not session:
            return None
        try:
            return session_dir(session) / SESSION_TIMING_FILE
        except ValueError:
            return None
    return hermes_home() / PROFILE_TIMING_FILE


def _append(path: Path, phase: str, at_ms: int) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        line = (json.dumps({"phase": phase, "atMs": int(at_ms)}, separators=(",", ":")) + "\n").encode("utf-8")
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.write(fd, line)
        finally:
            os.close(fd)
    except OSError:
        logger.debug("whombat: could not append turn timing to %s", path, exc_info=True)


def _active_session(
    turn_id: Any, fallback_session: Any, *, claim_first: bool = False
) -> tuple[bool, Optional[str], bool]:
    if not isinstance(turn_id, str) or not turn_id:
        return False, None, False
    with _lock:
        entry = _active_turns.get(turn_id)
        if entry is None:
            return False, None, False
        session = entry[0]
        is_first = False
        if claim_first and not entry[1]:
            entry[1] = True
            is_first = True
    return True, session or turn_session(fallback_session), is_first


def on_pre_llm_call(
    *,
    session_id: Any = None,
    turn_id: Any = None,
    parent_session_id: Any = None,
    **_kwargs: Any,
) -> None:
    """Marks a top-level user turn as active so its API requests are timed."""
    if parent_session_id:
        return
    if not isinstance(turn_id, str) or not turn_id:
        return
    session = turn_session(session_id)
    with _lock:
        _active_turns[turn_id] = [session, False]
        _active_turns.move_to_end(turn_id)
        while len(_active_turns) > _MAX_ACTIVE_TURNS:
            _active_turns.popitem(last=False)


def on_post_llm_call(*, turn_id: Any = None, **_kwargs: Any) -> None:
    """Drops the completed user turn from the active map."""
    if not isinstance(turn_id, str) or not turn_id:
        return
    with _lock:
        _active_turns.pop(turn_id, None)


def on_pre_api_request(
    *,
    session_id: Any = None,
    turn_id: Any = None,
    retry_count: Any = 0,
    **_kwargs: Any,
) -> None:
    """Records when Hermes is about to dispatch a logical model call."""
    try:
        if int(retry_count or 0) > 0:
            return
    except (TypeError, ValueError):
        return
    active, session, is_first = _active_session(turn_id, session_id, claim_first=True)
    if not active:
        return
    path = _timing_path(session)
    if path is None:
        return
    phase = FIRST_MODEL_REQUEST if is_first else MODEL_REQUEST
    _append(path, phase, _now_ms())


def on_post_api_request(
    *,
    session_id: Any = None,
    turn_id: Any = None,
    **_kwargs: Any,
) -> None:
    """Records when a model call finishes returning to Hermes."""
    active, session, _ = _active_session(turn_id, session_id)
    if not active:
        return
    path = _timing_path(session)
    if path is None:
        return
    _append(path, MODEL_RESPONSE, _now_ms())


def register(ctx: Any) -> None:
    """Registers the four turn-timing hooks on the Hermes plugin context."""
    ctx.register_hook("pre_llm_call", on_pre_llm_call)
    ctx.register_hook("post_llm_call", on_post_llm_call)
    ctx.register_hook("pre_api_request", on_pre_api_request)
    ctx.register_hook("post_api_request", on_post_api_request)
