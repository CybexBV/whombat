# Writes: the commit pipeline, signing, keys, approvals, realtime

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Table ownership

Finance, mail and help desk triggers, software work, monitoring and servers own their table operations.
Callers use reads or writes published by the relevant module and pass the command's transaction for
changes that must commit together. For example, the file collector asks projects, councils and delegates
which attachments they retain. Monitoring publishes incident triggers and watch state. Host integration
uses the vault, connection and automation operations when setting up a server or a restore test.

Biome and the table ownership check in lint enforce the boundaries on Drizzle imports and literal SQL.
The rule list for software work, monitoring and servers is in `scripts/domain-boundaries.ts`. Database
infrastructure and tests can use the schema directly. The write barrier applies independently.

## The commit pipeline (`apps/server/src/commit/`)

```
commit({burrowId, actorId, onBehalfOf?}, command, input)
  1. validate the input against the command's Zod schema
  2. the keys engine: decide(actor, grants, requiredKey, scope)
       deny  → a signed Blocked event, answer `blocked` with the key it needed
       ask   → a pending Approval and a signed Asks event, answer `pending_approval`
       allow → continue
  3. one durable transaction: apply the change, finish dependent writes with `beforeCommit`
     (including indexing posted messages inside savepoints), append signed events, snapshot
     realtime frames in memory and mark the receipt accepted
  4. after commit: synchronously in commit order, mark acceptance, run `beforePublish` hooks
     (such as replay-log erasures), publish frames directly to the in-process bus (bumping its
     revision on zero-frame commits) and start `background` hooks (badges, notifications, push)
     before the next queued burrow write begins; then run awaited `after` hooks (remaining search
     indexing, approval checks)
  5. required `complete` continuations run without the database lock; their result or
     failure reaches the caller
```

A command is a module defining `{name, schema, requiredKey(input), apply(tx, ctx, input)}` (`defineCommand`). The
session's operations and the MCP tools are thin adapters over the same commands, so the person tapping in the app
and the agent calling a tool run identical code. A turn may call only the tools it is served (`mcp/server.ts`
`mcpToolList`, the same list `tools/list` answers): anything else is refused before it runs. A call checks its one tool
by the same rules (`servesTool`), reading only what that tool's rule needs; each request reads its dispatch, agent and
person once. Writes that belong to the account rather than the burrow use
`transactAccount`.

A command that does several independent pieces of work may run each in a savepoint (`ctx.attempt(work)`): when one
throws, the database rolls back to before it, and the events, ids and hooks it queued are dropped with it, so a refused
piece leaves nothing behind while the rest commits. Finance's card of many answers runs each answer this way.

Posting a message queues its agent turns and updates its `search_documents` entries (plus the
thread root when replying) in the same transaction, after attachments and model choice are stored.
Each message-index write runs in its own savepoint so a non-fatal indexing error is logged without
message text and never drops the message, while a fatal transaction or connection error rolls back
the outer transaction. “More detail” and an answer resuming a waiting run save their markers and
jobs together. A crash after the commit leaves a durable turn and search entry for the runner;
retrying the message does not create another one.

Burrow-scoped writes wait in an in-process FIFO queue before taking a pool connection, keeping the
remaining connections free for concurrent readers, and still take the burrow's transaction-scoped
advisory lock in Postgres for cross-process safety (step 3). Starting a nested `commit` or `transact`
for the same burrow while its lock is already held in that async context fails immediately instead of
waiting on the queue. After the lock succeeds, the pipeline reads the burrow and actor rows together,
and tracks the burrow's audit chain head strictly inside that transaction. It never caches across
transactions, re-reads from Postgres if any direct `appendSignedEvent` bypassed the session, and
invalidates the cached head (re-reading on the next append) whenever a savepoint rolls back (including
plain `tx.transaction` and nested handles), `tx.rollback()` or raw `tx.execute()` runs, or an append
fails. Account-level writes (`transactAccount`) bypass the burrow queue. Consecutive queued `run_log`
commits on the same burrow may share one durable transaction (up to `GROUP_COMMIT_MAX = 12` per
transaction, unless `groupCommit: false` is passed): the leader runs directly in the outer transaction
and each follower runs in its own savepoint inside its caller's async context while holding the burrow
lock, emitting one signed audit event per call (no audit batching). A batch stops before any
non-grouped write to preserve strict FIFO order, when a backup checkpoint holds writes (`writesHeld`),
or when a queued entry shares an active `CommandScope` with a member already in the batch. Non-fatal
follower failures roll back only that follower's savepoint; fatal transaction, savepoint or commit
errors roll back the batch and reject all taken members while leaving later queued writes for the
next pass. A statement in a transaction, and its wait for the lock, may take at most a minute
(`WRITE_LIMIT`). Calls to outside services belong after the commit: an allowed Google change is a
`complete` continuation that calls Google and then signs its content-free event
(`connectors/commands.ts` `changeAfterCommit`). `callGoogle` refuses to run under the lock in
development and tests and logs it in production (`commit/lock-scope.ts`), except for the reads an
approval card shows, which it names.

A backup checkpoint holds writes for the moment it takes its database and file snapshots (a drain of scope `writes`,
`lib/maintenance.ts`): new writes wait at the write barrier, and the backup goes on once no write is in flight. The
pipeline's transaction waits there, and so does every write outside it, such as a watcher's bookkeeping, the blob
sweep or a key rotation: those go through `dbWrite` (`db/writes.ts`), which waits at the barrier and counts the write
as in flight in the same synchronous step it finds the barrier open, and runs at once when it is inside a write that is
still in flight (work a write started that outlives it waits like any other). The claim's counts of wrong tries and
begun claims, and the box's state row made on its first start, go through `dbWriteNow`: counted, never waiting, because
a verdict never waits for the database and those rows touch no files. A claim's begin never waits for the write of
the wrong tries kept in memory either: it counts them from memory while that write runs. A session's handshake doesn't
wait for the row that says when its device was last seen: that write runs behind it, so a hold never makes an app time
out. A helper that writes takes a transaction (`Tx`), not something that may be the pool. Only transactions declared
read-only to Postgres call the pool directly; `db/writes-outside.test.ts` refuses any other direct `insert`, `update`,
`delete`, `transaction` or raw SQL that isn't a plain read (type arguments or not), the raw postgres.js client's
queries, transactions, `unsafe` and `reserve` that may write outside its short list, any write through a helper's
parameter that may be the pool, and any `dbWriteNow` it doesn't list ([tidy-writes.md](../decisions/tidy-writes.md)).

A required external continuation marks the accepted receipt’s result as pending. A process that dies while it is
pending leaves an uncertain outcome, never a success or a replay of the action. Ordinary completed commits whose
answer is lost retain the redacted-result behavior.

## Signing and the audit log (`apps/server/src/audit/`)

- Ed25519. Each principal gets a keypair when it is made; secret keys are stored sealed with `WHOMBAT_MASTER_KEY`.
  Seed keys are derived, so fingerprints are stable. A fingerprint is the first 8 hex characters of
  `sha256(publicKey)`, shown `xxxx xxxx`.
- An event's envelope (burrow, sequence, previous hash, actor, type, kind, text, key used, payload, time…) is hashed
  as canonical JSON and signed. `seq` and `prevHash` chain the burrow's events; an append takes a per-burrow advisory
  lock for its transaction, so concurrent commits can't race.
- `events` is append-only (a trigger refuses UPDATE and DELETE). Reads verify signature and chain link;
  `pnpm --filter @whombat/server audit:verify` walks a whole chain.
- Events with `text` are what the audit log shows; high-volume internals are signed with `text: null`. Private
  content never goes into an event: ids, sizes, hashes and versions only.

## Keys engine (`@whombat/core/keys`)

- `KEY_CATALOG` lists every key with its label (the mocks' copy verbatim) and `agentMaxTier`.
- `decide()` is pure and unit-tested. The person may use every key. For the agent: people-only keys (Push to main,
  Approve requests) are denied; other wordings and bundles map to their canonical key; the required key's umbrella
  chain is walked and the first level with a grant decides; no grant denies. `can` is clamped to the key's
  `agentMaxTier`, so sending mail, calendar invites and sharing always ask; trashing mail and files asks unless the
  person set it to Allowed on the account's page.
- Merge and Deploy are rows of three states, Off · Ask · On. Grant changes are signed `Keys` events. A stored grant
  for an unknown key shows as a locked row instead of failing.

## Approvals (`@whombat/core/approvals`, `apps/server/src/approvals/`)

- Conditions are evaluated from live state: checks on the head commit, the pull request's review, the person's
  decision. The person decides every approval, in the room it was asked in; the agent that asked can only take its own
  back while it waits.
- “Approve in advance” sets `approved`; the executor runs the action once all conditions hold. Undo returns it to
  `pending` until it has executed.
- Executors are a registry by action type (merge a pull request as the person, let exactly one push through, run a
  configured deploy workflow, give a key, run a command, connector actions). An action without an executor is
  refused up front; nothing is simulated except the demo's staging deploy.
- Each approval stores a hash of its action, deferred input and binding, signed in its request event; execution
  checks it and runs the registered guards, and a mismatch or a missing hash refuses (one without a hash can't be
  approved either). A card that grows while it waits (an agent's gh commands of one kind in one turn,
  `github/agent-gh.ts`) is signed again by the agent (`approval.extended`) with its new hash; a yes names the hash the
  app showed (`seen`) and is refused for any other version. Recovery (at start and every minute) reconciles
  or fails as uncertain what a dead process left running; nothing runs twice.
- An approved connection call runs after its deferred command's commit (which records `connection.tool_called`) as a
  required continuation: the approval succeeds, fails in plain words or is uncertain as the call did, and after a crash
  the call's own events say whether it never ran (it runs once), finished, or may have reached the service. The command
  carries where the call goes and as whom when it was asked (`connections/call-target.ts`: the connection's base
  address, settings, sign-in, sealed secrets and credential version), so the yes is bound to it; the call is sent only
  while the connection row the request is made with still has it, and otherwise nothing is sent and the agent hears why.
- The agent that asked takes back its own waiting asks (`withdraw_approval` → `withdraw_approvals`, no key): each is
  declined with the agent as decider and signed as `approval.withdrawn`, so the card, Inbox, live activity and plan
  steps follow as for any no, without a notice in the thread or a wake. `decidedById === requesterId` marks it
  (`takenBack` in core): every surface says “taken back”, and it can't be undone.
- Approvals retain their asking dispatch and run. A yes wakes the agent that asked in the card's thread with the
  approval in its context; a decline tells it too. Plain yeses (a `custom` ask with nothing run for it and no result
  kept) given while such a turn still waits join it (`dispatches.also_approval_ids`, `DispatchContext.alsoApproved`),
  so a person approving a row of cards wakes the agent once; an approval with handling of its own (a push, a merge,
  a call's result) keeps a turn of its own. A live run continues in run mode; a pause or take over holds the
  continuation. Approval changes advance linked activity revisions and publish their derived state to open feeds.
- Approval lists and inboxes resolve connection argument previews in one batch per page, with each approval's
  visibility and decider checks intact.
- A Hermes tool that a key at Ask holds back (the web, the browser) is asked through the turn's policy file: Hermes's
  approval gate → ACP `session/request_permission` → the runner → a card for the person; the turn waits.

## Realtime (`apps/server/src/managed/events.ts`, `apps/server/src/realtime/`)

Non-ephemeral frames published on `RealtimeBus` are appended synchronously to a bounded, topic-indexed in-memory ring
(default 16 MiB cap alongside age and count ceilings), so a session subscribing with a cursor resumes in order after it.
A restart (random process epoch), an expired cursor behind evicted entries, a change of authorization or a subscriber
too far behind answers `snapshot_required` with the head cursor; the client refetches its snapshots and subscribes
again. Tracker/GDPR erasures run post-commit before bus publish and synchronously purge matching entries from the ring,
topic index, replay buffers and per-subscription in-flight delivery sets. `typing` (the agent's thinking line) and
`hosts.metrics` (opt-in live server telemetry on `hosts-metrics:`) are ephemeral and carry no cursor.
Live arrivals during replay have the same 1,000-event bound as queued delivery. Overflow releases the replay buffer,
stops further replay pages and prevents an enrichment read finishing after closure from sending an event.
A failed replay removes its registration; a live delivery failure closes that subscription and requests a fresh
snapshot through the same recovery path, so a later cursor cannot conceal an event that failed to arrive.
Per-session `home.changed` frames coalesce with a 2 s leading+trailing window and flush synchronously in cursor order
before any other lasting event, topic switch, or `subscribed` acknowledgment.

Frames are the Zod-typed `RealtimeEvent`s of `@whombat/core/contracts` on topics `burrow:`, `conv:`, `run:`, `me:`,
`canvas:`, `hosts:` and `hosts-metrics:`. Subscriptions are authorized before they register (`realtime/hub.ts`): only an enrolled account's person in the
topic's burrow subscribes (a screen elsewhere subscribes to nothing: it asks for its state), and `conv:`, `run:` and `canvas:` topics need their thing in that burrow; every frame goes
to the person in full. Semantic server changes publish `hosts.server` on `hosts:`; live server readings publish batched
`hosts.metrics` deltas (omitting unchanged sparklines) on `hosts-metrics:` while subscribed, with throttled 10 s
`hosts.server` updates on `hosts:` when pre-5.103 apps subscribe. What a stored frame
leaves out (a Vault event's detail, a sealed argument preview) is filled in at delivery (`realtime/fill.ts`).
`@whombat/client` applies frames to the app's query cache. The server keeps a private record of whether the person
is at a screen (`realtime/presence-tracker.ts`) to hold back push and poll GitHub faster; nothing about it is
published. An app at session minor 27 or later says which conversation and thread are in front of the person
(`viewing.set`), and only that holds a message's push; for an older app a subscribe counts as being at a screen for a
minute, except one the client sends again because the server dropped the subscription with `snapshot_required`.
