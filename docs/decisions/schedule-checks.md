# A check Whombat reads before it wakes the assistant (SCK)

John, 2026-12-23, after a comparison of Digger with Hermes Agent and OpenClaw: on his Whombat one of the assistant's
own schedules (“is the phone plugged in again?”, every five minutes) was 88 % of all turns and 92 % of all input
tokens in four days. Each run read the whole chat again to make the same call and say nothing. Hermes and OpenClaw run
a small script first and wake the model only when it says so; the schedules here always woke it.

Builds on `resourceful-agents.md` (the `schedule` tool, RA-30) and on the read Home's widgets already make without the
model (`one-whombat.md` ONE-09).

| # | Decision | Why |
|---|---|---|
| SCK-01 | **A repeating schedule can carry a check: one read of one connection tool, and when to wake.** `schedule` takes `check` (`connection`, `tool`, `arguments`, `path`, `wakeWhen`, `value`) on `create`, and action `check` gives one to a schedule there already is. The server reads it at each run (`schedules/ticker.ts`, `schedules/check.ts`) and queues a turn only when the check says so. No script of the agent's: a saved read has the connection's own rules, sign-in and limits, and nothing new to sandbox. | Nearly every monitor the assistant made for itself reads one value. A look costs a request, not a chat. |
| SCK-02 | **What wakes it**: `changes` (the value differs from the last look), or `is`, `is_not`, `below`, `above` and `contains` with a value, once when it comes to hold and again only after it stopped holding. The first look, made when the check is saved, only sets what later ones are compared with; its value is in the tool's answer. `changes` needs a `path`. | A warning that repeats every five minutes is noise. A whole answer often holds a time or a counter, which always changes. |
| SCK-03 | **Only a read, with the rights the agent has at that moment**: the tool must read (`connectionCallAccess`) and need no yes (`callTier` is `can`), looked up at every run. It is tried once before it is saved; a check that can't work is refused with what to change. T3 Code is refused: Whombat already wakes the agent for its threads. | Nobody is there to say yes when a check runs, and a key switched off later must count at once. |
| SCK-04 | **Silence is never “it broke”.** After three looks in a row that failed (or at once when trying again can't help: the connection is gone, signed out or not allowed) the agent is woken once and told why. When the 90 days are up the last run wakes it too, so it can make the schedule again. | A watch nobody hears from must mean that nothing happened. |
| SCK-05 | **The woken turn is told what the check read, before and now, between marks, as data** (`DispatchContext.schedule.check`, `scheduleTurnLines`). `runs` counts turns, not looks. | It needn't read again to know why it woke, and a service's words are never instructions. |
| SCK-06 | **Schedules there already are take a check by themselves**: a repeating run without one is told to give the schedule a check when one value says whether there is anything to do, also when it does more once that value says so. Nobody has to make anything again. | The schedules that cost the most are the ones that run already. The first wording (“if a run only reads one value”) was passed over on a real box by a schedule that also kept a note up to date; tried side by side on the same model, it set a check in none of three tries and this one in all three, and left a morning message alone. |
| SCK-07 | **The apps say it**: “Every 5 minutes · Looks without AI, starts only when needed” (`describeScheduleRuns`, from `AgentSchedule.checks`), on the card, in Automations and on the phone. An older app shows only when it runs. | “Every 5 minutes” with no run in days reads as broken. |
