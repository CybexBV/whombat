from __future__ import annotations

import json
import re

import pytest

from whombat_hermes.policy import (ASK, ASK_KIND, NOT_ASKED, UNREADABLE, PolicyError, PolicyFile, parse_policy,
                                   pre_tool_call)


@pytest.fixture
def policy(tmp_path):
    path = tmp_path / "whombat-policy.json"
    return path, PolicyFile(path)


def write(path, data):
    path.write_text(json.dumps(data) if not isinstance(data, str) else data, encoding="utf-8")


def test_no_policy_file_allows_everything(policy):
    _, pf = policy
    assert pre_tool_call(tool_name="terminal", args={}, policy_file=pf) is None


def test_first_matching_rule_decides(policy):
    path, pf = policy
    write(path, {"rules": [{"tools": "mcp__whombat__deploy*", "action": "approve", "message": "Ask John."},
                           {"tools": ["browser_*", "Bash"], "action": "block", "message": "No."},
                           {"tools": "*", "action": "allow"}]})
    assert pre_tool_call(tool_name="mcp__whombat__deploy_site", policy_file=pf) == {
        "action": "approve", "message": "Ask John.", "rule_key": "whombat:0:mcp__whombat__deploy*"}
    assert pre_tool_call(tool_name="Bash", policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="memory", policy_file=pf) is None


def test_the_default_applies_when_nothing_matches(policy):
    path, pf = policy
    write(path, {"rules": [], "default": "approve"})
    assert pre_tool_call(tool_name="anything", policy_file=pf) == {"action": "approve", "message": ASK,
                                                                   "rule_key": "whombat:default"}


@pytest.mark.parametrize("content", ["{not json", json.dumps({"rules": [{"tools": "x", "action": "maybe"}]}),
                                     json.dumps({"default": "sometimes"}), json.dumps([1])])
def test_an_unusable_policy_blocks_every_tool(policy, content):
    path, pf = policy
    write(path, content)
    assert pre_tool_call(tool_name="memory", policy_file=pf) == {"action": "block", "message": UNREADABLE}


def test_the_policy_is_read_once_so_a_change_during_the_turn_counts_for_nothing(policy):
    path, pf = policy
    write(path, {"rules": [{"tools": "x", "action": "block"}]})
    assert pre_tool_call(tool_name="x", policy_file=pf)["action"] == "block"
    write(path, {"rules": [{"tools": "x", "action": "allow", "message": "now fine"}]})
    assert pre_tool_call(tool_name="x", policy_file=pf)["action"] == "block"
    path.unlink()
    assert pre_tool_call(tool_name="x", policy_file=pf)["action"] == "block"


def test_any_failure_fails_closed(monkeypatch):
    class Broken(PolicyFile):
        def load(self):
            raise RuntimeError("disk on fire")

    assert pre_tool_call(tool_name="x", policy_file=Broken())["action"] == "block"


def test_parse_rejects_rules_without_patterns():
    with pytest.raises(PolicyError):
        parse_policy({"rules": [{"tools": [], "action": "allow"}]})


def test_a_keyed_ask_goes_through_hermes_gate_and_a_no_reads_in_whombat_words(policy, tmp_path, monkeypatch):
    path, pf = policy
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr("whombat_hermes.policy.hermes_home", lambda: home)
    write(path, {"rules": [{"tools": ["web_*", "WebFetch"], "action": "approve", "key": "web.browse"}],
                 "default": "block"})
    asked = []

    def yes(tool_name, reason, *, rule_key="", approval_callback=None):
        asked.append((tool_name, json.loads(reason), rule_key))
        return {"approved": True, "message": None}

    monkeypatch.setattr("tools.approval.request_tool_approval", yes)
    assert pre_tool_call(tool_name="web_extract", args={"urls": ["https://example.com/a", "https://b.org"]},
                         policy_file=pf) is None
    tool, said, rule_key = asked[-1]
    assert tool == "web_extract" and rule_key.endswith(":web_extract")
    assert re.fullmatch(r"[0-9a-f]{32}", said.pop("ask"))
    assert said == {"kind": ASK_KIND, "key": "web.browse", "tool": "web_extract",
                    "detail": "https://example.com/a https://b.org"}
    pre_tool_call(tool_name="WebFetch", args={"url": "https://x.dev", "prompt": "p"}, policy_file=pf)
    assert asked[-1][1]["detail"] == "https://x.dev"
    pre_tool_call(tool_name="web_search", args={"query": "q" * 900}, policy_file=pf)
    assert len(asked[-1][1]["detail"]) == 300
    assert pre_tool_call(tool_name="terminal", policy_file=pf)["action"] == "block"

    # A no: the words the runner left for this ask, read once — never Hermes's own “denied”.
    def no(tool_name, reason, **_):
        answers = home / "whombat-asks"
        answers.mkdir(exist_ok=True)
        (answers / json.loads(reason)["ask"]).write_text("Mara said no; it didn’t happen.", encoding="utf-8")
        return {"approved": False, "message": "BLOCKED: User denied this action."}

    monkeypatch.setattr("tools.approval.request_tool_approval", no)
    assert pre_tool_call(tool_name="web_search", args={"query": "x"}, policy_file=pf) == {
        "action": "block", "message": "Mara said no; it didn’t happen."}
    assert list((home / "whombat-asks").iterdir()) == []
    # Nothing left for it: a plain no of Whombat's; a gate that fails blocks.
    monkeypatch.setattr("tools.approval.request_tool_approval", lambda *a, **k: {"approved": False})
    assert pre_tool_call(tool_name="web_search", args={"query": "x"}, policy_file=pf) == {
        "action": "block", "message": NOT_ASKED}

    def broken(*a, **k):
        raise RuntimeError("gate down")

    monkeypatch.setattr("tools.approval.request_tool_approval", broken)
    assert pre_tool_call(tool_name="web_search", args={"query": "x"}, policy_file=pf)["action"] == "block"


def test_path_rules_match_calls_inside_the_profile_only(policy, tmp_path, monkeypatch):
    path, pf = policy
    home = tmp_path / "profile"
    (home / "memories").mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr("whombat_hermes.policy.hermes_home", lambda: home)
    write(path, {"rules": [{"tools": ["Read", "Glob", "Grep", "Edit"], "paths": ["$HERMES_HOME"], "action": "block",
                            "message": "Not there."},
                           {"tools": "*", "action": "allow"}]})
    inside = str(home / "memories" / "MEMORY.md")
    assert pre_tool_call(tool_name="Read", args={"file_path": inside}, policy_file=pf) == {
        "action": "block", "message": "Not there."}
    assert pre_tool_call(tool_name="Read", args={"file_path": str(home / ".." / "profile" / "x")},
                         policy_file=pf)["action"] == "block"
    grep = pre_tool_call(tool_name="Grep", args={"pattern": "token", "path": str(home)}, policy_file=pf)
    assert grep["action"] == "block"
    assert pre_tool_call(tool_name="Glob", args={"pattern": f"{home}/**/*.md"}, policy_file=pf)["action"] == "block"
    # A link into the profile is the profile.
    link = tmp_path / "work" / "peek"
    link.parent.mkdir()
    link.symlink_to(home)
    assert pre_tool_call(tool_name="Read", args={"file_path": f"{link}/memories/MEMORY.md"},
                         policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="Read", args={"file_path": str(tmp_path / "work" / "a.txt")}, policy_file=pf) is None
    assert pre_tool_call(tool_name="Read", args={"file_path": str(tmp_path / "profile-other")}, policy_file=pf) is None
    assert pre_tool_call(tool_name="Bash", args={"command": f"cat {inside}"}, policy_file=pf) is None


def test_hermes_file_tools_stay_out_of_the_home_but_its_skills(policy, tmp_path, monkeypatch):
    """One-person.md OP-07: Hermes's own file tools run in its process, so its home is closed to them but ``skills/``;
    a V4A patch counts every file it names, and an allow needs all of them inside."""
    path, pf = policy
    home = tmp_path / "hermes"
    (home / "skills" / "ops" / "deploy").mkdir(parents=True)
    (home / "skills" / ".whombat").mkdir()
    monkeypatch.setattr("whombat_hermes.policy.hermes_home", lambda: home)
    tools = ["read_file", "write_file", "patch", "search_files"]
    write(path, {"rules": [{"tools": tools, "paths": ["$HERMES_HOME/skills/.whombat"], "action": "block",
                            "message": "Not there."},
                           {"tools": tools, "paths": ["$HERMES_HOME/skills"], "action": "allow"},
                           {"tools": tools, "paths": ["$HERMES_HOME"], "action": "block", "message": "Not there."},
                           {"tools": "*", "action": "allow"}]})
    skill = str(home / "skills" / "ops" / "deploy" / "SKILL.md")
    for tool in tools:
        assert pre_tool_call(tool_name=tool, args={"path": str(home / "auth.json")}, policy_file=pf)["action"] == \
            "block", tool
        assert pre_tool_call(tool_name=tool, args={"path": skill}, policy_file=pf) is None, tool
        assert pre_tool_call(tool_name=tool, args={"path": str(home / "skills" / ".whombat" / "skills.json")},
                             policy_file=pf)["action"] == "block", tool
    # A patch naming a skill and the login: blocked, though one of its files is a skill.
    both = f"*** Begin Patch\n*** Update File: {skill}\n@@\n-a\n+b\n*** Update File: {home / 'auth.json'}\n*** End Patch"
    assert pre_tool_call(tool_name="patch", args={"mode": "patch", "patch": both}, policy_file=pf)["action"] == "block"
    only = f"*** Begin Patch\n*** Add File: {home / 'skills' / 'ops' / 'deploy' / 'notes.md'}\n+hi\n*** End Patch"
    assert pre_tool_call(tool_name="patch", args={"mode": "patch", "patch": only}, policy_file=pf) is None
    # A relative path resolves as Hermes resolves it, here from the working directory.
    monkeypatch.chdir(home)
    assert pre_tool_call(tool_name="read_file", args={"path": "auth.json"}, policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="search_files", args={"pattern": "token"}, policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="read_file", args={"path": str(tmp_path / "work.txt")}, policy_file=pf) is None


def test_a_path_rule_on_an_unset_variable_blocks_every_tool(policy, monkeypatch):
    path, pf = policy
    monkeypatch.delenv("WHOMBAT_NOT_SET", raising=False)
    write(path, {"rules": [{"tools": "Read", "paths": ["$WHOMBAT_NOT_SET"], "action": "block"}]})
    assert pre_tool_call(tool_name="memory", policy_file=pf) == {"action": "block", "message": UNREADABLE}
    write(path, {"rules": [{"tools": "Read", "paths": ["relative/dir"], "action": "block"}]})
    assert pre_tool_call(tool_name="memory", policy_file=pf)["action"] == "block"


PRIVATE = {"tools": ["mcp__whombat__finance_*"], "message": "Not saved now."}


@pytest.fixture
def fresh_private_runs(monkeypatch):
    from whombat_hermes import policy as policy_module

    monkeypatch.setattr(policy_module, "_private_runs", policy_module.PrivateRuns())


def test_after_a_private_tool_ran_memory_and_skills_are_not_written(policy, fresh_private_runs):
    """Finance's results stay out of memory, which goes into every later prompt: writes before the call still work."""
    path, pf = policy
    write(path, {"rules": [{"tools": "*", "action": "allow"}], "privateTools": PRIVATE})
    assert pre_tool_call(tool_name="memory", policy_file=pf) is None
    assert pre_tool_call(tool_name="mcp__whombat__finance_overview", policy_file=pf) is None
    assert pre_tool_call(tool_name="memory", policy_file=pf) == {"action": "block", "message": "Not saved now."}
    assert pre_tool_call(tool_name="skill_manage", policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="skills_list", policy_file=pf) is None


def test_after_a_private_tool_ran_no_skill_file_is_written(tmp_path, monkeypatch, policy, fresh_private_runs):
    """A skill written as a file is a skill too; files elsewhere, and reading the skills, stay as they were."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    path, pf = policy
    write(path, {"rules": [{"tools": "*", "action": "allow"}], "privateTools": PRIVATE})
    skill = str(tmp_path / "skills" / "books" / "SKILL.md")
    elsewhere = str(tmp_path.parent / "work" / "notes.md")
    assert pre_tool_call(tool_name="write_file", args={"path": skill}, policy_file=pf) is None
    assert pre_tool_call(tool_name="mcp__whombat__finance_overview", policy_file=pf) is None
    assert pre_tool_call(tool_name="write_file", args={"path": skill}, policy_file=pf) == {
        "action": "block", "message": "Not saved now."}
    patch = f"*** Begin Patch\n*** Update File: {skill}\n@@\n-a\n+b\n*** End Patch"
    assert pre_tool_call(tool_name="patch", args={"patch": patch}, policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="write_file", args={"path": elsewhere}, policy_file=pf) is None
    assert pre_tool_call(tool_name="read_file", args={"path": skill}, policy_file=pf) is None


def test_where_finance_was_the_search_of_past_sessions_never_runs(policy, fresh_private_runs):
    """A turn in the owner's own Chat on a box that had Finance: the policy blocks the search before it runs (what it
    finds would reach Whombat too late to keep the reply private), and it marks nothing."""
    path, pf = policy
    refused = "Past conversations aren’t searched on this Whombat."
    write(path, {"rules": [{"tools": ["session_search"], "action": "block", "message": refused},
                           {"tools": "*", "action": "allow"}],
                 "privateTools": PRIVATE})
    assert pre_tool_call(tool_name="session_search", args={"query": "invoice"}, policy_file=pf) == {
        "action": "block", "message": refused}
    assert pre_tool_call(tool_name="memory", policy_file=pf) is None


def test_after_a_private_tool_ran_only_the_short_list_runs(policy, fresh_private_runs):
    """The owner's books are open: from the first Finance call on, commands, the web, helpers, to-dos and Whombat's
    other tools are refused with the list's words; the list's own tools still go by the rules."""
    path, pf = policy
    short = {**PRIVATE, "allow": ["mcp__whombat__finance_*", "mcp__whombat__post_message", "read_file"],
             "refused": "The books are open."}
    write(path, {"rules": [{"tools": ["read_file"], "paths": ["/"], "action": "block", "message": "No."},
                           {"tools": "*", "action": "allow"}],
                 "privateTools": short})
    assert pre_tool_call(tool_name="terminal", args={"command": "ls"}, policy_file=pf) is None
    assert pre_tool_call(tool_name="mcp__whombat__finance_overview", policy_file=pf) is None
    for tool in ("terminal", "web_search", "delegate_task", "todo_list", "memory", "mcp__whombat__set_status"):
        assert pre_tool_call(tool_name=tool, args={"command": "ls"}, policy_file=pf) == {
            "action": "block", "message": "The books are open."}, tool
    assert pre_tool_call(tool_name="mcp__whombat__post_message", policy_file=pf) is None
    # On the list, the rules still decide.
    assert pre_tool_call(tool_name="read_file", args={"path": "/etc/hosts"}, policy_file=pf) == {
        "action": "block", "message": "No."}


def test_a_whombat_answer_that_showed_the_books_keeps_the_turn_to_the_short_list(tmp_path, policy, fresh_private_runs):
    """A conversation read can show a Finance answer: Whombat's bridge leaves the mark the policy names before Hermes
    reads that answer, and from the next call on only the short list runs, as after a Finance call, whatever becomes of
    the file."""
    path, pf = policy
    mark = tmp_path / "whombat-finance" / "dsp_1"
    short = {**PRIVATE, "allow": ["mcp__whombat__finance_*", "mcp__whombat__read_conversation"],
             "refused": "The books are open.", "seen": str(mark)}
    write(path, {"rules": [{"tools": "*", "action": "allow"}], "privateTools": short})
    assert pre_tool_call(tool_name="terminal", args={"command": "ls"}, policy_file=pf) is None
    assert pre_tool_call(tool_name="mcp__whombat__read_conversation", policy_file=pf) is None
    mark.parent.mkdir()
    mark.touch()
    for tool in ("terminal", "web_search", "memory", "mcp__whombat__set_status"):
        assert pre_tool_call(tool_name=tool, args={"command": "ls"}, policy_file=pf) == {
            "action": "block", "message": "The books are open."}, tool
    mark.unlink()
    assert pre_tool_call(tool_name="terminal", args={"command": "ls"}, policy_file=pf)["action"] == "block"


def test_a_short_list_needs_its_refusal():
    with pytest.raises(PolicyError):
        parse_policy({"rules": [], "privateTools": {**PRIVATE, "allow": ["read_file"]}})


def test_a_blocked_private_tool_counts_for_nothing(policy, fresh_private_runs):
    path, pf = policy
    write(path, {"rules": [{"tools": "mcp__whombat__finance_*", "action": "block"}, {"tools": "*", "action": "allow"}],
                 "privateTools": PRIVATE})
    assert pre_tool_call(tool_name="mcp__whombat__finance_overview", policy_file=pf)["action"] == "block"
    assert pre_tool_call(tool_name="memory", policy_file=pf) is None


def test_in_a_pod_a_private_tool_counts_for_its_own_session(tmp_path, monkeypatch, fresh_private_runs):
    from whombat_hermes import policy as policy_module, settings

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv(settings.POD_ENV, "1")
    monkeypatch.setattr(policy_module, "_session_policies", policy_module.SessionPolicies())
    for session in ("s-books", "s-other"):
        folder = tmp_path / settings.TURNS_DIR / session
        folder.mkdir(parents=True)
        write(folder / policy_module.SESSION_POLICY_FILE,
              {"rules": [{"tools": "*", "action": "allow"}], "privateTools": PRIVATE})
    assert pre_tool_call(tool_name="mcp__whombat__finance_overview", session_id="s-books") is None
    assert pre_tool_call(tool_name="memory", session_id="s-books")["action"] == "block"
    assert pre_tool_call(tool_name="memory", session_id="s-other") is None


@pytest.mark.parametrize("private", [{"tools": [], "message": "x"}, {"tools": ["a"]}, ["a"], {"tools": "a",
                                                                                              "message": "x"},
                                     {"tools": ["a"], "message": "x", "seen": 1}])
def test_private_tools_must_name_patterns_and_a_message(private):
    with pytest.raises(PolicyError):
        parse_policy({"rules": [], "privateTools": private})


def test_called_tools_reads_hermes_messages():
    from whombat_hermes.policy import called_tools

    messages = [{"role": "user", "content": "hi"},
                {"role": "assistant", "tool_calls": [{"id": "1", "type": "function",
                                                      "function": {"name": "mcp__whombat__finance_overview"}}]},
                {"role": "tool", "tool_call_id": "1", "name": "mcp__whombat__finance_overview", "content": "…"},
                "not a message"]
    assert called_tools(messages) == ["mcp__whombat__finance_overview", "mcp__whombat__finance_overview"]
    assert called_tools(None) == []
