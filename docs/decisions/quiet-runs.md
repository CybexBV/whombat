# Quiet automation runs (QS)

A customer runs an automation every 15 minutes whose agent step checks a help desk for new tickets. All the work
happens in the help desk, and usually the agent has nothing to say (it ends with `NO_REPLY`). Still every run left its
own thread in their Chat, so the list filled up with an empty item every quarter hour. They asked for a quiet mode: a
run leaves no thread or notification in Chat unless the agent actually posts something, while every run stays
findable in the automation's run list. The team decided to build it (2026-12-08).

Builds on `bp-automations.md` (a run's thread, notices) and `automation-chat.md` (automations made by talking to the
agent). Engine: `apps/server/src/automations/steps/quiet.ts`.

| # | Decision | Why |
|---|---|---|
| QS-01 | **`quiet` is an option of an agent step** (`dispatch_agent.quiet`), and of a recipe, which puts it on its one agent step. Off unless the person asks; a recipe that says off makes the same definition as one that says nothing. The agent sets it when it writes the automation (`AUTOMATION_AUTHORING_GUIDE`), for checks that run often and usually find nothing. | The apps have no editor (AT-01): the person asks the agent, the plan card shows it. Absent stays absent, so no automation people already have changes. |
| QS-02 | **A quiet step's request is posted without telling anyone and, when it starts a thread, settled** (`notify: false`, `settled: 'quiet'` on `postMessage`): no Inbox row, no push, no open thread and no badge in Chat while the agent works. The agent's answer opens the thread, as any new message opens a settled one, and is told at the room's level (by default every message). | The request is Whombat's own line, never news. What the agent says is. |
| QS-03 | **When the step's turn ends done and nothing came after the request in its thread, the request is removed**, in the step's settling commit, signed (`message.deleted` with `quiet: true`), as `delete_message` removes a message (`removeLoneMessage`). A request that carries the files of what started the run stays, and so does one where a turn still works. The step's output says `quietRemoved`. A quiet step tried again removes its earlier attempt's request the same way before it asks again, so a stopped turn leaves no empty thread; a failed turn's own line (“I couldn’t finish this”) keeps it. | A check that found nothing leaves no thread in Chat. Anything else in the thread (the agent's answer, a card, the person's words) is something to keep. |
| QS-04 | **The run itself stays** in the automation's run list with its steps, output and turn. When the request was the run's thread, the run has none afterwards: a later step or notice starts a new one. | The run list is where every run is found; a thread that is gone can't be continued. |
| QS-05 | **A run that goes wrong after a quiet step still says so in Chat**: its notice starts a thread of its own when the request was removed (`postRunNotice`). A quiet step whose own turn fails keeps its request, and the notice goes under it. | Errors are what the person must know about, quiet or not. |
| QS-06 | **The plan card says it**: the agent step reads “Quiet: only shows up when it has something to say”, and when only quiet agent steps post, where it posts reads “In Chat only when Dusty has something to say: every run is on this automation’s page”. | The person decides on what the card says (AT-06). |
| QS-07 | **Apps below session protocol minor 122 don't get a definition or draft that sets `quiet`** (`QUIET_AUTOMATIONS_MINOR`, `older-apps.ts`): they parse an agent step and a recipe strictly. They see the automation by its summary and glance, as for the help desk trigger. A box that goes back to a release before it runs such an automation as an ordinary one, posting every run. | An older app would refuse the whole Automations list. Going back loses only the quiet, nothing else. |
