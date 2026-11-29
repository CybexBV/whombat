# Writes outside the commit pipeline (TW-01…TW-05)

The commit pipeline waits at the drain gate's write barrier (`lib/maintenance.ts` `writeBarrier`) and counts its
transaction as a write in flight. In the tidy-up round of 2026-11-29 about 120 writes on the pool outside the pipeline
(watchers' bookkeeping, tokens, caches, keys, receipts, the blob sweep, claim counters) did neither. This file says what
the barrier protects and how every write now meets it.

## What the `writes` hold protects

Only the backup service's checkpoint takes a drain of scope `writes` (`appliance/backup/internal/checkpoint`), and
only when the file sources can be snapshotted (btrfs, every box's `/persist`). Inside the hold it exports a Postgres
snapshot (`pg_export_snapshot`, repeatable read), then snapshots the file trees, then resumes; the dump and the upload
run afterwards from the exported snapshot, with writes going again. Before it takes the snapshots it asks the runtime
until no write is in flight (`drainStatus`: `activeWrites`, the 1Password sync). The hold lasts milliseconds.

- **The database dump can't be spoiled by a write during the hold.** Postgres's exported snapshot holds every
  committed transaction and none that wasn't; a write that commits during the hold just isn't in that checkpoint.
- **What a write during the hold can spoil is the match between rows and files.** The database is snapshotted first
  and the files a moment later: a file deleted, or replaced, in between leaves the checkpoint with a row whose file is
  gone. The blob sweep (`files/service.ts` `removeIfUnused`) deletes a file inside its own transaction, outside the
  pipeline: during a hold it could do exactly that. A write that only adds a file is harmless (the file is extra).
- **“In flight” only means something when every write is counted.** The backup takes its snapshots once the runtime
  says nothing is writing; a write the counter didn't see could be half way through its rows and its file.
- **Updates and migrations don't use this hold.** The manager drains with scope `all` (no new turns, automation
  steps, approved actions or session commands), takes its pre-migration checkpoint inside that drain, and then
  migrates. A drain of scope `all` doesn't hold writes at the barrier, in the pipeline or outside it
  (TW-05). A restore doesn't take a drain: a restored Whombat starts in quarantine.

| ID | Decision | Reason |
|---|---|---|
| TW-01 | **Every write on the pool outside the commit pipeline goes through `dbWrite`** (`apps/server/src/db/writes.ts`): `dbWrite(db, (w) => w.update(…)…)` or `dbWrite(db, (w) => w.transaction(…))`. It waits at the write barrier, counts the write as in flight until it ends (or fails), and runs at once when it is already inside a write in flight (the pipeline's transaction, another `dbWrite`), on a transaction handle, or on a pool no gate guards (scripts). The gate is found from the pool (`guardWrites`, once in `createServices`), so code handed only a `Db` needs nothing more. The pipeline's own transaction goes through it too. | All writes then behave the same while a backup holds writes: the blob sweep can't delete a file between the two snapshots, and “nothing in flight” is true. A nested write must not wait for a hold that waits for the write around it. Looking the gate up from the pool avoids threading the gate through every helper that takes a `Db`. |
| TW-02 | **Direct calls stay only for read-only transactions**, listed with their reason in `db/writes-outside.test.ts`: the person's backup file reads every category in one snapshot (`backups/make.ts`), and the council and delegation tools read a council and its members with a `Tx` handle (`council/run.ts`, `council/tools.ts`, `delegate/tools.ts`). No write outside the pipeline has to run during a hold: the runtime's side of the hold (drain, resume, `drainStatus`) is in memory, and a session command's effect mark is written inside the command's own write, which `dbWrite` lets through. | Reads never wait for a drain. Nothing else needed an exception. |
| TW-03 | **A test refuses a new direct write** (`db/writes-outside.test.ts`): it reads the server's sources, comments left out, and fails on any `insert`, `update`, `delete` or `transaction` called on a receiver ending in `db` (`db`, `services.db`, `this.db`, …) outside the list and its counts. Tests and test helpers (`*.test.ts`, `src/test/`, `testing/` folders and `testing*.ts` files) seed rows directly. The helper's callback names its handle `w`, which the test doesn't match. | A unit test like `things/quiet/defaults.test.ts` runs in `pnpm check` and `fast-test` with nothing new to install (the repository's TypeScript has no parser API). A text match can miss a write through a renamed pool (`const pool = services.db`); it catches the ordinary way of writing one, which is how they crept in. |
| TW-04 | **A value a write needs from elsewhere is read before `dbWrite`** (`t3code/watch.ts`: a thread's address from T3 Code). | Inside the callback it would count as a write in flight while it waits on another service, and a backup would wait for it. |
| TW-05 | **A drain of scope `all` still doesn't hold writes at the barrier**, as before this round. The backup service drains with `all` when it can't snapshot the files (the quiesced copy) and inside the manager's update drain; there the work that starts most writes is stopped, but housekeeping, watchers and background hooks can still write. Every box's `/persist` is btrfs, so the quiesced copy doesn't run on one. Whether a pre-migration checkpoint must also hold those writes (the manager counts it as covering “every acknowledged write”) is left to the maintainers: holding them would change what an update's drain does. | This round only made the writes behave alike; changing what a drain of scope `all` holds is a behaviour change for updates. |
