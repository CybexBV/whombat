# Following up in Chat

| ID | Decision | Why |
|---|---|---|
| CFT-01 | A job’s `whombat notify` wakes the assistant privately. `dispatches.job_notices` keeps the event ids, originating turn and output together. A repeated event returns the same turn. Results of the same turn and run can share a queued wake when both fit. A retry carries the same output. | A command can print paths or instructions meant only for the assistant. The person needs one verified outcome. |
| CFT-02 | Scheduled checks, jobs, tasks, T3 Code, councils, delegations and projects in a thread take the reply language from the person’s last six messages there, falling back to their setting. In a channel the member who asked supplies those words even when the owner’s account runs the turn. | A job’s output and the assistant’s notes can be in another language. |
| CFT-03 | Before promising to check back, the assistant confirms an existing wake covers the promised result or sets a one-off check in the thread. Settlement leaves it in place. If the result is still pending, arrange the next check. Only a change or a request for action needs a reply. | An external service can finish processing after the job ends and the person puts the thread away. |
| CFT-04 | Web and phone visually join a report with the same author’s next plain reply in its thread within a minute. Day, unread and model dividers separate them. Both keep their original order, authors, controls, message links and menus. | The conclusion belongs together with the report. The person may still need to answer choices there. |
