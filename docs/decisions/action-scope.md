# Keeping a change within the request

| Decision | Rule | Reason |
| --- | --- | --- |
| ASCP-01 | *Superseded by [t3code.md](t3code.md) T3-78: there is no `software.save`.* For the assistant, `software.save` changes the fields named. Each supplied list is complete. A card shows every difference and binds the save to the exact setup read. A stale card or one without that binding needs a fresh proposal. | The Settings page submits a whole form. Applying its defaults to a single model change can silently clear other roles. |
| ASCP-02 | Resolve every send before acting. Stop on ambiguity or a match with the sender. For deliberate self-mail the tool requires the sender address as confirmation and the card flags the copy. A cleanup excludes recovery points unless expressly included. A request for scheduling options gets a proposal before any recurrence is enabled. | An approval covers the stated recipients, data and timing. |
| ASCP-03 | *Its coding setup is gone with [t3code.md](t3code.md) T3-78.* An approved setting waits for its operation’s result. Whombat checks the saved coding setup by reading it back. A mail approval posts one content-free outcome in its thread after execution, distinguishing provider acceptance from delivery. | Approval only records consent. The person needs to know what actually happened before trying again. |
