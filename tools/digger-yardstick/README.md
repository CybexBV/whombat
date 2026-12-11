# Digger yardstick (`@whombat/digger-yardstick`)

Runs a fixed set of everyday Dusty tasks on a development box against both **Hermes** and **Digger**, checks each
run against pre-written pass/fail rules, prepares blind A/B reading files and scores the Phase 0 win rule
([`docs/digger/yardstick.md`](../../docs/digger/yardstick.md)).

## 1. Prepare a development box

Start from a clean seeded world (`Burrow HQ`, Mara, Dusty and FakeGitHub) and boot the box:

```sh
pnpm db:reset && pnpm db:seed
pnpm dev
```

Sign in to Claude on the box (or connect the AI gateway / Fusebox) and make sure the same Claude model and effort
are ready for both engines. For task `19-web-search-rfc`, set a Brave Search key on the box; otherwise omit that task
with `--task` or note it as skipped.

## 2. Validate the task files

Built-in tasks live in `tasks/` (25 tasks covering the pilot boundary only). Add the five held-back tasks outside the
repository by passing `--extra-tasks`:

```sh
pnpm --filter @whombat/digger-yardstick validate
pnpm --filter @whombat/digger-yardstick validate --extra-tasks /path/to/held-back-tasks
```

## 3. Run the suite (with pacing and multi-day resume)

Run at least 3 repetitions per task per engine with identical model, effort and route. Runs are written one file at a
time to `--out/runs/` so you can stop and resume across days:

```sh
# Spread over days on the owner's personal Claude plan (e.g. 20 runs per session, 10 s apart)
pnpm --filter @whombat/digger-yardstick run \
  --out ./yardstick-out \
  --model claude-sonnet-4-6 \
  --effort medium \
  --route personal \
  --reps 3 \
  --delay-ms 10000 \
  --max-runs 20 \
  --extra-tasks /path/to/held-back-tasks

# Or run through the AI gateway (Fusebox)
pnpm --filter @whombat/digger-yardstick run \
  --out ./yardstick-out \
  --model claude-sonnet-4-6 \
  --effort medium \
  --route gateway \
  --reps 3 \
  --extra-tasks /path/to/held-back-tasks
```

Re-run the same command the next day; completed `(task, engine, rep)` files are skipped automatically. Between every
run the harness resets workspace files, `MEMORY.md` / `USER.md`, kept browser sites, burrow settings and grants, and
verifies via `src/engine-adapter.ts` (`host.agents`) and `dispatches.engine` that each turn actually ran on the
requested engine. Because Digger is the default whenever a Digger-capable runner is connected, run `--engine digger`
against `pnpm dev` and `--engine hermes` against `WHOMBAT_DIGGER=0 pnpm dev` into the same `--out` directory.

## 4. Blind A/B reading

Shuffle paired Hermes and Digger answers into a local HTML page, keeping the key in a separate file you do not open:

```sh
pnpm --filter @whombat/digger-yardstick blind \
  --dir ./yardstick-out \
  --reader-dir ./yardstick-out/reader \
  --key-file ./yardstick-out/private/blind-key.json
```

Open `yardstick-out/reader/blind-reading.html` in a browser, mark each pair (`A is better`, `B is better`, `Tie` or
`Both bad`) and click **Save marks JSON** (or edit `blind-marks.template.json` directly). Then unblind:

```sh
pnpm --filter @whombat/digger-yardstick unblind \
  --key ./yardstick-out/private/blind-key.json \
  --marks ~/Downloads/blind-marks-*.json \
  --md ./yardstick-out/blind-results.md
```

## 5. Generate the comparison report

```sh
pnpm --filter @whombat/digger-yardstick report \
  --dir ./yardstick-out \
  --blind-key ./yardstick-out/private/blind-key.json \
  --blind-marks ~/Downloads/blind-marks-*.json \
  --md ./yardstick-out/report.md \
  --json ./yardstick-out/report.json
```

## 6. Run package unit tests

```sh
pnpm --filter @whombat/digger-yardstick test
pnpm --filter @whombat/digger-yardstick typecheck
```
