# Whombat Integrated Critical-Path Speedups & Beta Release Report

**Pre-project baseline:** `711b14c57c` (`whombat-20261214.24`, app `3.342.0`, immediately before exploration harness `01390ac164`).  
**Integrated Beta build:** `7256f137bd` (**`whombat-20261215.18`**, host `whombat-20261215.17`, runtime `0.2.0-20261215114624.7256f13`, manager `0.3.0-20261215114339.fc2913d`, hosted web/embed `7256f137bd`, mobile app `3.349.0` containing all 13-path client changes).  
**Stable production channel:** **`whombat-20261212.4`** (untouched — no stable rollout and no forced update).  
**Dataset:** [integrated-beta-speedups-data.json](./integrated-beta-speedups-data.json) (sanitized, 5-round ABBA/BAAB across all 13 paths + combined end-to-end stacks + web/mobile app harnesses + Postgres 17.11 calibration + TUF signature verification + 55 SHA-256 source fingerprints).  
**Prior exploration report:** [critical-path-speedups-report.md](./critical-path-speedups-report.md).

---

## 1. Plain-English Summary

All nine proven, behaviour-preserving speedup PRs covering Whombat's 13 busiest paths are now merged into `main` and published in signed Beta release **`whombat-20261215.18`**. Security checks, crash durability (`fsync=on`, `synchronous_commit=on`), per-call signed audit records, wire compatibility, and exact search ordering stay unchanged.

On an equivalent Zen 5 Linux workstation running repeated 5-round isolated benchmarks (10 fresh Node 24 processes per variant; 5 Go runs) with a dedicated durable Postgres 17.11 instance over a Unix socket (`fdatasync` `514 µs/op`):

- **Combined sending, signing, unread counts & search (Paths 01 + 06 + 08 vs pre-project `711b14c57c`):** sending a message into a 10-reader channel is **1.61×** faster (`7.78 → 4.85 ms`, **1.39×** end-to-end from a device including both durable receipt writes, `11.77 → 8.46 ms`), sending a 400-line message is **1.81×** faster, 8 concurrent live run-log saves are **1.89×** faster (`23.78 → 12.65 ms`, `1.00 → 0.13` WAL syncs/commit, still 1 signed audit event per call), and write-then-read search flows (send + unread roots + 10-reader badges + search) are **2.83×** faster on selective queries and **2.61×** faster on broad queries.
- **Combined Dutch overview, framing, encryption & inbox (Paths 02 + 03 + 04 + 12 vs pre-project `711b14c57c`):** the full localized wire + client stack is **9.81×** faster on ordinary payloads (`27.58 → 2.78 ms`, `-264 MiB` peak RSS) and **3.89×** faster on large ~400 KB payloads (`221.5 → 56.75 ms`, `-234 MiB` peak RSS), with byte-identical SHA-256 outputs. The Dutch translation overhead on a cold Home overview dropped from **+2.12 ms** (42%) in the exploration build to **+0.43 ms** (13%).
- **Chat rendering, inbox & live logs (Paths 07 & 12):** streaming 25-chunk chat replies render **3.86×** faster on web (`56.45 → 14.69 ms`, **8.94×** in the Node V8 mobile test harness; **17.50×** in the core Markdown parser). Formatting 200 inbox rows is **68×–71×** faster on web (**27×** in the V8 mobile harness), and immutable log merging is **14.6×–15.4×** faster.
- **Security, file search, realtime & server monitoring (Paths 03–06, 09–11, 13):**
  - Session codecs are **6.77×–8.35×** faster (`41×–50×` less per-op GC); portable client inflate is **3.54×** faster at 111 KB (**1.66×** at 512 KB).
  - Small-write encrypted Noise streaming (512 B chunks) is **31.22×** faster OpenSSL↔OpenSSL (`54.24 → 1.76 ms`) and **9.63×** faster against a pure-JS peer.
  - Live-update fan-out is **2.03×–3.49×** faster (4–16 subscribers), full replay improved from an exploration regression (`0.87×`) to a **2.11×–3.54×** win, and read-cache hit rate rose from **18.8% → 34.0%** (**1.19×**).
  - Audit signing is **23.56×** faster (`422.5 → 17.9 µs`, byte-identical RFC 8032 signatures) and canonical JSON is **2.90×** faster.
  - `agent-net` firewall checks pass across all 32 shipped `9b` workloads (**6.10×** at `P=32`, **31.08×** at `P=200`, **6,253×–26,210×** past the old 1,024-entry cache cliff), eliminating the exploration's `P=0 refresh` regression (`0.79× → 2.46×`).
  - Digger secret redaction is **14.5×–31.3×** faster on browser trees and URLs and **1.69×–2.82×** faster on 200 KB summaries (including follow-up security fix `c34670ea88` for dash-ended prefixes before `-----BEGIN `).
  - Digger file search (`glob`/`grep`) is **2.59×–4.54×** faster (including 4,000-file trees: `grep` `1,167.4 → 259.9 ms`, **4.46×**) while keeping full per-entry ancestor symlink checks, `O_NOFOLLOW` + `fstat`, and isolated worker pools.
  - Go `hosts` parent-relationship rebuilds on unchanged snapshot reads are **207.4×** faster (`44.5 µs → 214.7 ns`, `97.6 KB / 223 allocs → 0 B / 0 allocs`), `SnapshotOneUnchanged` is **61.9×** faster, and rule evaluation is **1.44×–6.21×** faster with no change to signed agent binaries.
- **No unaddressed regressions in shipped variants:** zero shipped workloads regressed on median or p95 across all 13 paths. The exploration's broad-search regression (`0.80×–0.83×`) became a **2.27×–2.68×** win by omitting the forced `MATERIALIZED` CTE hint; the realtime replay regression (`0.87×`) became a **2.11×** win; and the `agent-net` `P=0` / `P=32` refresh regressions became **2.46×** / **3.82×** wins. All non-durable, audit-changing, contract-gated, approximate, or GC-regressing variants (`1c`, `4b`, native `verifyChain`, `8b`, `8s-c`, `12b` `savedReads`, `13b`) were kept out of production.
- **Beta status:** `whombat-20261215.18` is cryptographically verified from the production TUF root (`root v4 → timestamp v11368 → snapshot v11321 → targets v10603 → development v578`), unpaused, newest in `development` (Beta) at verification (`2026-12-15T14:33:27Z`; subsequent `whombat-20261215.19` carries forward all 13-path speedups — see §7), strictly absent from `production v32` (`whombat-20261212.4`), and verified `Healthy` on the target bare-metal Home appliance with zero failed systemd units.

---

## 2. Shipped Commits, Hardware Comparison & Methodology

### 2.1 Merged PRs & Pre-Project Baseline Map

| Step | Paths | PR | Merge Commit | Merged (UTC) | Summary |
|---|---|---:|---|---|---|
| Baseline | — | — | `711b14c57c` | `2026-12-14T20:21Z` | Pre-project Beta release `whombat-20261214.24` (app `3.342.0`) |
| Harness | 01–13 | #65 | `01390ac164` | `2026-12-15T01:33Z` | Isolated benchmarks, prototypes, report & CI coverage check (no prod edits) |
| 1 | 13 | #66 | `28b85ea25b` | `2026-12-15T02:27Z` | Go `hosts` unchanged parent skip & zero-alloc rule evaluation (`13a`) |
| 2 | 07 | #67 | `d2a0de3b8f` | `2026-12-15T02:49Z` | Chat Markdown, `foldLead`, emoji & incremental streaming (`7a`/`7b`) |
| 3 | 02, 12 | #68 | `813c9ef153` | `2026-12-15T03:55Z` | Client inbox/log merge (`12a`) & Dutch phrasebook + `ReadMemoCache` (`2b`/`2c`) |
| 4 | 09, 10 | #69 | `4e1966f165` | `2026-12-15T04:42Z` | `agent-net` compiled IPv4 rules (`9b`) & Digger redaction (`10a`/`10b`) |
| 5 | 03, 06 | #70 | `ee8af039c3` | `2026-12-15T05:37Z` | Portable codecs (`3a`), server zlib helper (`3b`), JCS & OpenSSL signing (`6a`) |
| 6 | 04, 05 | #71 | `c698029801` | `2026-12-15T06:30Z` | Noise `secureByteStream` coalescing (`4a`) & `SessionEventLog` ring/epochs (`5a`/`5b`) |
| 7 | 08 | #72 | `59dc557c0b` | `2026-12-15T07:41Z` | 4 additive partial indexes (`0136`), set-based unread & exact search (`8a`/`8s-a`) |
| Fix | 10 | — | `c34670ea88` *(in `5c005c75eb`)* | `2026-12-15T09:19Z` | Fix dash-ended prefixes masking `-----BEGIN ` in `probeSummaryStages` |
| 8 | 01 | #75 | `7d8e2472a3` | `2026-12-15T10:11Z` | In-tx savepoint indexing, FIFO queue, `ChainCursor` & durable `run_log` group commit (`1a`/`1b`) |
| 9 | 11 | #76 | `7256f137bd` | `2026-12-15T11:46Z` | Compiled per-call `PathGuardPolicy`, single-fd `O_NOFOLLOW` & `GrepWorkerPool` (`11a`/`11b`) |

Other non-project changes also landed between `711b14c57c` and `7256f137bd` (notably the Projects feature with migrations `0135_code_projects` and `0137_code_project_favorites`, `contracts-v4.27.0`, protocol minors `5136`–`5137`, Whombat Home fast-start navigation, and Wi-Fi-only network safety in `whombat-20261215.17`). Rollback guidance in §8 accounts for those concurrent changes.

### 2.2 Hardware Comparison (Target Appliance vs Equivalent Measurement Host)

Heavy 5-round benchmark loops and throwaway Postgres databases were **not** run on the live Home appliance because it holds live owner data. Instead, all 13 paths and combined suites were measured on a single equivalent x86_64 Zen 5 Linux workstation:

| Property | Target Appliance (Home, bare metal) | Measurement Host (Equivalent Workstation) |
|---|---|---|
| Machine class | ASUS ROG Flow Z13 (host-encrypted, bare metal) | Desktop workstation (Linux x86_64) |
| Microarchitecture | AMD Zen 5 (Strix Halo) | AMD Zen 5 (Granite Ridge) |
| CPU | `AMD RYZEN AI MAX 390 w/ Radeon 8050S` | `AMD Ryzen 9 9950X3D 16-Core Processor` |
| Cores / Threads | 12 cores / 24 threads | 16 cores / 32 threads |
| Memory | 27.0 GiB OS-visible RAM (29,038,477,312 B) + 4 GiB zram | 186.4 GiB RAM |
| Storage | 1 TB NVMe (`ext4` `/`, `btrfs` `/persist`) | Local NVMe; PG17 in disposable leased container (`--cpus 4 --memory 2g`) |
| Kernel / Runtimes | Linux `7.3.7` | Node `v24.21.0`, Go `1.27.2`, Postgres `17.11 (Debian 17.11-1.pgdg13+2)` |
| Postgres durability | Unix socket, `fsync=on`, `synchronous_commit=on` | Unix socket, `fsync=on`, `synchronous_commit=on`, `full_page_writes=on`, `track_wal_io_timing=on`, `shared_buffers=256MB` |

**Postgres 17.11 `pg_test_fsync` calibration (`-s 2`):** `fdatasync` **514 µs/op** (`1,946 ops/s`; 511 µs/op on 16 KB/2 writes), `fsync` **612 µs/op** (`1,633 ops/s`), `open_datasync` **708 µs/op** (`1,412 ops/s`). **Hardware differences to note:** the workstation has higher sustained desktop clock speeds (up to 5.75 GHz), 3D V-Cache on one CCD, 4 more cores, more RAM, and no `btrfs` copy-on-write on Postgres WAL. Absolute millisecond latencies on the Z13 (especially `fsync`-bound writes on host-encrypted storage) will differ slightly, while relative speedups from algorithmic, allocation, and WAL-sync-count reductions transfer directly across Zen 5.

**Platform boundary (mobile Hermes):** all Path 07 mobile and Path 12 mobile measurements (`bench-07-web-mobile.ts`, `bench-02-12-integrated.ts`, `12-client-inbox-cache.ts`, and Stack B) execute on **Node 24 V8** (desktop web / React Native data harness). Do not extrapolate exact multipliers to on-device mobile Hermes without profiling on a phone.

### 2.3 Baseline Scope & Drift Audit (`711b14c57c` vs Per-Step Workers)

Auditing `git diff 711b14c57c..<step^1>` across every path confirmed that Paths **03, 04, 06, 07, 09, 10, 11, 12, and 13** had zero edits to their optimized functions between `711b14c57c` and their pre-step baselines (except unrelated protocol schemas in Path 03, test-only edits in Path 13, and `c34670ea88` PEM fix in Path 10 after merge). Four per-step workers deliberately measure **incremental** gains on top of earlier merged steps, which is why §3 measures the combined stacks directly:

1. **Path 01 (`01-e2e-commit-pipeline.ts`):** `BaselinePipeline` runs after Path 06 (`appendEventNative` replaces Noble signing) and on the migrated schema including Path 08's 4 indexes (`0136`). **Stack A** in §3 restores Noble signing (via esbuild shim on `apps/server/src/audit/sign.ts`) and drops `0136` to measure the full `01 + 06 + 08` gain over `711b14c57c`.
2. **Path 02 (`02-e2e-home-overview.ts`):** its `wire` baseline calls the integrated `encodeSessionMessage` from Path 03, which already lowered `wire.hit` baseline from `557.8 µs` (exploration) to `188.3 µs`. **Stack B** in §3 uses `encodeSessionMessageBaseline` and `inflateRawLimitedBaseline` to measure the full `02 + 03 + 04 + 12` gain.
3. **Path 05 (`05-realtime-event-log.ts`):** `ReadMemoCachePriorBaseline` is pre-step-6 (already containing Path 02's single-flight `(outputJson, etag)` cache), isolating Path 05's topic-dependency gain on top of Path 02.
4. **Path 08 (`08-postgres-chats-search.ts`):** mirrors the `code-project:%` threaded-room predicate added by the concurrent Projects feature (`1499b88f04`) so baseline and integrated evaluate identical semantics, and runs `write.sendMessage` on the integrated Path 01/06 commit pipeline (with `0136` dropped for baseline).

### 2.4 Measurement Protocol

- All Node runs use `esbuild` bundles targeting `node24` ESM executed in fresh child processes with `NODE_ENV=production --expose-gc` across **5 randomized palindromic ABBA/BAAB rounds (10 fresh processes per variant)**.
- Client Zod benchmarks set `z.config({ jitless: true })` before importing protocol modules, matching strict CSP on web and mobile.
- Status **`PASS`** requires the 95% paired-round bootstrap CI lower bound strictly to exceed the empirical within-round A-vs-A noise floor (95th percentile, min `1.03×`). With `n = 5` paired rounds, the discrete bootstrap CI is bounded by the 5 observed round ratios and is read alongside physical counters (WAL syncs, buffer hits, allocations, GC `µs/op`).
- Go benchmarks (`Path 13`) run `go test -run=^$ -bench=BenchmarkPerf -benchmem -benchtime=500ms -count=5`.

---

## 3. Combined Cross-Path & App-Level End-to-End Results

### 3.1 Stack A & Stack B (`scripts/perf/bench-combined-e2e.ts`, 5 rounds ABBA/BAAB vs `711b14c57c`)

Every workload verified identical SHA-256 outputs and identical failure behaviour (blank `sendMessage` rejection, audit `verifyChain`, zip-bomb `DeflateError('too_large')`, `NaN` `SessionEncodeError`, invalid UTF-8 rejection). Stack A also asserted `nativeSignerCacheSize() === 0` in the baseline bundle (confirming Noble signing ran) and `> 0` in the integrated bundle, plus strictly `1` signed audit event per call and `1` completed `command_receipts` row per `deviceSendMessage`.

| Stack | Workload | Baseline Med (p95) | Integrated Med (p95) | Speedup [95% CI] | Noise | Status | WAL Syncs / GC / RSS Notes |
|---|---|---:|---:|---:|---:|---|---|
| **A** (`01+06+08`) | `sendMessage` (10-reader channel, 24.5k msgs) | 7.78 ms (10.95 ms) | 4.85 ms (8.24 ms) | **1.61×** [1.53, 1.62] | 1.30× | PASS | WAL syncs `3.03 → 2.00/op`; RSS `543 → 517 MiB` |
| **A** (`01+06+08`) | `deviceSendMessage` (incl. 2 receipt writes) | 11.77 ms (15.26 ms) | 8.46 ms (12.33 ms) | **1.39×** [1.24, 1.40] | 1.22× | PASS | WAL syncs `4.99 → 4.01/op`; `1` receipt/op |
| **A** (`01+06+08`) | `sendMessageLarge` (400-line body) | 14.82 ms (17.98 ms) | 8.48 ms (10.38 ms) | **1.81×** [1.67, 1.85] | 1.14× | PASS | WAL syncs `3.09 → 2.05/op`; GC `428.7 → 367.0 µs/op` |
| **A** (`01+06+08`) | `runLogLines` (single writer) | 3.23 ms (5.30 ms) | 2.74 ms (4.96 ms) | **1.20×** [1.12, 1.71] | 1.82× | NOISE | WAL syncs `1.00 → 1.01/op`; elevated A-vs-A fsync jitter |
| **A** (`01+06+08`) | `concurrent8RunLog` (durable, 8 writers) | 23.78 ms (28.22 ms) | 12.65 ms (18.84 ms) | **1.89×** [1.79, 2.40] | 1.59× | PASS | WAL syncs `1.00 → 0.13/op`; `8` signed `run.log` events/wave |
| **A** (`01+06+08`) | `writeThenRead.selective` (send + unread + search) | 51.77 ms (60.29 ms) | 18.61 ms (22.67 ms) | **2.83×** [2.78, 3.64] | 1.48× | PASS | Pays Path 08 index write cost + read win together |
| **A** (`01+06+08`) | `writeThenRead.broad` (send + unread + search) | 55.88 ms (64.88 ms) | 21.66 ms (27.14 ms) | **2.61×** [2.44, 2.87] | 1.31× | PASS | GC `671.9 → 446.4 µs/op` |
| **B** (`02+03+04+12`) | `wire.nl.ordinary.warm` (~50 KB NL) | 13.97 ms (24.10 ms) | 2.56 ms (8.79 ms) | **5.42×** [4.82, 6.52] | 1.46× | PASS | GC `1,573 → 383 µs/op`; RSS `515 → 449 MiB` |
| **B** (`02+03+04+12`) | `wire.nl.ordinary.uncached` (~50 KB NL) | 16.10 ms (24.01 ms) | 2.58 ms (9.29 ms) | **5.85×** [4.62, 6.34] | 1.33× | PASS | Deflate/Noise/inflate dominate at ~2.58 ms vs 2.56 ms warm |
| **B** (`02+03+04+12`) | `wire.nl.large.warm` (~400 KB NL) | 128.4 ms (141.4 ms) | 56.53 ms (60.83 ms) | **2.27×** [2.20, 2.33] | 1.05× | PASS | GC `16.9 → 7.4 ms/op`; RSS `541 → 481 MiB` |
| **B** (`02+03+04+12`) | `client.nl.ordinary` (200 rows + 500 logs, V8) | 17.99 ms (18.48 ms) | 265.1 µs (353.0 µs) | **67.98×** [66.52, 69.08] | 1.03× | PASS | GC `150.1 → 1.2 µs/op` (**125×** less) |
| **B** (`02+03+04+12`) | `client.nl.large` (1,000 rows + 5,000 logs, V8) | 92.63 ms (93.86 ms) | 877.6 µs (1.01 ms) | **105.71×** [104.48, 106.19] | 1.03× | PASS | GC `1,064.5 → 4.9 µs/op` (**217×** less); RSS `-272 MiB` |
| **B** (`02+03+04+12`) | `endToEnd.nl.ordinary` (wire + client, V8) | 27.58 ms (47.16 ms) | 2.78 ms (8.98 ms) | **9.81×** [9.52, 9.94] | 1.08× | PASS | RSS `760 → 496 MiB` (`-264 MiB`) |
| **B** (`02+03+04+12`) | `endToEnd.nl.large` (wire + client, V8) | 221.5 ms (233.3 ms) | 56.75 ms (61.40 ms) | **3.89×** [3.72, 3.99] | 1.03× | PASS | RSS `761 → 527 MiB` (`-234 MiB`) |

### 3.2 Integrated Web & Mobile Chat Renderer (`scripts/perf/bench-07-web-mobile.ts`, 5 rounds vs `711b14c57c`)

All 6/6 workloads passed with identical rendered DOM / element-tree SHA-256 digests (`mobile` runs on Node 24 V8 `react-test-renderer`, not Hermes):

| App | Workload | Baseline Med (p95) | Integrated Med (p95) | Speedup [95% CI] | Cold | GC (µs/op) | Status |
|---|---|---:|---:|---:|---:|---:|---|
| web | `web_ordinary_100_msgs` | 6.40 ms (12.08 ms) | 5.40 ms (10.19 ms) | **1.22×** [1.13, 1.28] | 27.76 → 28.41 ms | 795 → 848 | PASS |
| web | `web_large_reply` | 34.61 ms (40.89 ms) | 28.09 ms (35.07 ms) | **1.23×** [1.11, 1.26] | 44.71 → 34.81 ms | 3,769 → 3,592 | PASS |
| web | `web_streaming_25_chunks` | 56.45 ms (72.19 ms) | 14.69 ms (22.31 ms) | **3.86×** [3.46, 4.10] | 77.68 → 26.88 ms | 2,349 → 1,666 | PASS |
| mobile (V8) | `mobile_ordinary_100_msgs` | 1.47 ms (2.20 ms) | 1.08 ms (1.74 ms) | **1.38×** [1.31, 1.42] | 13.14 → 11.79 ms | 60 → 46 | PASS |
| mobile (V8) | `mobile_large_reply` | 7.52 ms (11.26 ms) | 4.74 ms (7.42 ms) | **1.55×** [1.44, 1.86] | 18.50 → 13.39 ms | 243 → 208 | PASS |
| mobile (V8) | `mobile_streaming_25_chunks` | 25.66 ms (34.93 ms) | 2.92 ms (3.80 ms) | **8.94×** [8.10, 9.49] | 42.71 → 12.73 ms | 644 → 68 | PASS |

### 3.3 Integrated Inbox, Log Merge & Home Overview (`scripts/perf/bench-02-12-integrated.ts`, 5 rounds vs `d2a0de3b8f`)

All Path 02/12 production files at `d2a0de3b8f` are byte-identical to `711b14c57c` (`git diff` empty). All 18/18 workloads passed SHA-256 parity (`home` runs on PG17 `fsync=on`; note `home_*_hit` shares integrated Path 03 codec on both sides, isolating Path 02's `spliceResult` + Path 05's `ReadMemoCache`):

| Target | Workload | Baseline Med (p95) | Integrated Med (p95) | Speedup [95% CI] | Noise | Status |
|---|---|---:|---:|---:|---:|---|
| web | `web_inbox_25_en` / `nl` | 2.29 / 2.25 ms | 111.4 / 109.2 µs | **20.53× / 20.59×** | 1.03× | PASS |
| web | `web_inbox_200_en` / `nl` | 18.22 / 17.87 ms | 258.5 / 262.1 µs | **70.87× / 68.16×** | 1.03–1.04× | PASS |
| web | `web_merge_log_500` / `2000` | 12.1 / 41.1 µs | 788 ns / 2.82 µs | **15.30× / 14.58×** | 1.03–1.04× | PASS |
| mobile (V8) | `mobile_inbox_25_en` / `nl` | 3.31 / 3.29 ms | 205.6 / 201.2 µs | **16.20× / 16.21×** | 1.03–1.04× | PASS |
| mobile (V8) | `mobile_inbox_200_en` / `nl` | 26.44 / 25.69 ms | 964.2 / 953.0 µs | **27.42× / 26.97×** | 1.04–1.07× | PASS |
| mobile (V8) | `mobile_merge_log_500` | 12.1 µs (12.8 µs) | 787 ns (1.54 µs) | **15.41×** [12.74, 15.71] | 1.03× | PASS |
| home | `home_en_cold_miss` | 3.78 ms (6.81 ms) | 3.90 ms (6.47 ms) | **0.95×** [0.94, 1.02] | 1.06× | NOISE |
| home | `home_en_warm_hit` / `nl_warm_hit` | 195.6 / 198.6 µs | 109.2 / 108.9 µs | **1.79× / 1.81×** | 1.03× | PASS |
| home | `home_nl_cold_miss` / `nl_warm_miss` | 6.10 / 5.94 ms | 4.44 / 3.79 ms | **1.37× / 1.51×** | 1.03–1.08× | PASS |
| home | `home_nl_concurrent8_miss` *(same key)* | 44.53 ms (50.76 ms) | 4.85 ms (7.72 ms) | **9.03×** [8.86, 9.67] | 1.05× | PASS |
| home | `home_nl_not_modified` | 2.95 µs (5.20 µs) | 2.34 µs (7.34 µs) | **1.27×** [1.11, 1.33] | 1.12× | NOISE |

---

## 4. All 13 Critical Paths — Integrated 5-Round Results

Shipped production variants measured with `scripts/perf/run.ts --rounds 5` on `7256f137bd` (337 Node comparisons + 28 Go benchmark rows across all 13 paths; complete raw rows in [integrated-beta-speedups-data.json](./integrated-beta-speedups-data.json)).

### Table 4A — Shipped Production Workloads (Paths 01–12, Node 24)

| Path | Variant | Workload | Baseline Med (p95) | Integrated Med (p95) | Speedup [95% CI] | Noise | Status | Exploration vs Integrated / Key Metric |
|---|---|---|---:|---:|---:|---:|---|---|
| **Path 01** | `1b` | `sendMessage` *(post-P06/P08 base)* | 4.26 ms (7.47 ms) | 3.58 ms (6.20 ms) | **1.20×** [1.10, 1.24] | 1.04× | PASS | WAL syncs `2.00 → 1.05/op`; `217 → 257 commits/s`; `1` event/op |
| **Path 01** | `1b` | `deviceSendMessage` *(incl. 2 receipts)* | 7.45 ms (11.79 ms) | 6.88 ms (10.89 ms) | **1.09×** [0.99, 1.16] | 1.07× | NOISE | WAL syncs `4.00 → 3.00/op` (2 receipts intact); `1.39×` combined in Stack A |
| **Path 01** | `1b` | `sendMessageLarge` (400 lines) | 8.29 ms (11.64 ms) | 7.48 ms (10.67 ms) | **1.11×** [1.06, 1.15] | 1.03× | PASS | WAL syncs `2.08 → 1.02/op` |
| **Path 01** | `1b` | `runLogLines` / `Large` | 2.46 / 3.19 ms | 2.53 / 3.19 ms | **0.99× / 1.01×** | 1.09–1.10× | NOISE | Single writer already includes P06 signing (`416 → 18 µs`) |
| **Path 01** | `1b` | `concurrent8RunLog` (durable) | 19.37 ms (25.71 ms) | 12.64 ms (19.91 ms) | **1.49×** [1.36, 1.64] | 1.09× | PASS | WAL syncs `1.00 → 0.13/op`; `393 → 573 commits/s`; `1.89×` in Stack A |
| **Path 01** | `1b` | `concurrent24RunLog` (durable) | 60.61 ms (72.13 ms) | 38.87 ms (48.20 ms) | **1.57×** [1.50, 1.69] | 1.11× | PASS | WAL syncs `1.00 → 0.09/op`; `389 → 609 commits/s` |
| **Path 01** | `1b` | `mixed8WritersAndReaders` | 30.55 ms (37.45 ms) | 26.13 ms (31.96 ms) | **1.17×** [1.12, 1.28] | 1.14× | NOISE | WAL syncs `1.00 → 0.13/op`; `258 → 305 commits/s` |
| **Path 01** | `1b` | `mixed8Readers` (10-conn pool) | 19.37 ms (26.00 ms) | 14.14 ms (19.70 ms) | **1.34×** [1.32, 1.46] | 1.13× | PASS | Per-burrow FIFO keeps reader pool connections free |
| **Path 02** | `2b` | `localize.overviewTree.nl` (warm) | 1.60 ms (1.92 ms) | 218.1 µs (242.2 µs) | **7.30×** [7.28, 7.43] | 1.03× | PASS | Matches exploration (`7.31×`); NL miss tax `2.12 → 0.43 ms` (`2.80 → 3.23 ms`) |
| **Path 02** | `2b` | `localize.overviewTree.nl.coldMemo` | 1.58 ms (1.83 ms) | 500.9 µs (635.6 µs) | **3.15×** [3.11, 3.21] | 1.03× | PASS | 2 MiB byte-bounded LRU cleared on `bus.onErase` |
| **Path 02** | `2b` | `localize.rotated24k.nl` (100% miss) | 408.7 µs (480.1 µs) | 274.3 µs (380.0 µs) | **1.47×** [1.46, 1.52] | 1.03× | PASS | Uncached `2a` helper reaches `2.31×` (`176.3 µs`) on pure misses |
| **Path 02** | `2c` | `wire.hit` *(post-P03 codec base)* | 188.3 µs (216.0 µs) | 101.8 µs (113.7 µs) | **1.86×** [1.79, 1.89] | 1.03× | PASS | Expl. base was `557.8 µs` before P03; `spliceResult` hits same `101.8 µs` |
| **Path 02** | `2c` | `wire.notModified` | 2.8 µs (3.7 µs) | 1.7 µs (2.5 µs) | **1.63×** [1.53, 1.68] | 1.05× | PASS | Improved from exploration `0.77×` regression |
| **Path 02** | `2c` | `wire.concurrent8.miss` *(same key)* | 25.90 ms (30.52 ms) | 4.36 ms (6.60 ms) | **5.98×** [5.69, 6.20] | 1.09× | PASS | Best case (8 identical requests); single `wire.miss` is `1.02×` NOISE |
| **Path 03** | `3a` | `encodeSessionMessage` (26.4 KB) | 557.1 µs (725.9 µs) | 78.2 µs (109.0 µs) | **7.17×** [7.05, 8.07] | 1.11× | PASS | GC `11.14 → 0.27 µs/op` (**41×** less); RSS `335 → 289 MiB` |
| **Path 03** | `3a` | `encodeSessionMessage large 256KB` | 3.47 ms (4.13 ms) | 519.0 µs (650.6 µs) | **6.77×** [6.54, 6.95] | 1.11× | PASS | Hand-written strict `JsonValue` + session encoder |
| **Path 03** | `3a` | `decodeClientMessage` | 732.2 µs (973.0 µs) | 91.8 µs (107.8 µs) | **7.96×** [7.82, 8.05] | 1.08× | PASS | GC `20.67 → 0.41 µs/op` (**50×** less); RSS `380 → 265 MiB` |
| **Path 03** | `3a` | `decodeApplianceMessage` (`jitless`) | 753.6 µs (1.31 ms) | 93.6 µs (138.7 µs) | **7.08×** [6.38, 8.36] | 1.08× | PASS | GC `22.68 → 0.47 µs/op` (**48×** less); 256 KB is **8.35×** |
| **Path 03** | `3a` | `decodeControl` (`jitless`) | 71.8 µs (75.4 µs) | 72.2 µs (82.6 µs) | **0.99×** [0.99, 1.01] | 1.03× | NOISE | Already lean; unchanged |
| **Path 03** | `3a` | `inflate 111000` / `524288` (portable) | 21.61 / 109.7 ms | 6.17 / 65.15 ms | **3.54× / 1.66×** | 1.09–1.10× | PASS | RSS `-118 / -102 MiB`; adaptive `fflate` without silent truncation |
| **Path 04** | `4a` | `OpenSSL→OpenSSL 1 MiB (512 B)` | 54.24 ms (60.01 ms) | 1.76 ms (3.94 ms) | **31.22×** [28.99, 32.21] | 1.09× | PASS | Stronger than exploration `17.62×` (4 MiB: **27.82×**, `214.2 → 7.63 ms`) |
| **Path 04** | `4a` | `OpenSSL→PureJS 1 MiB (512 B)` | 45.77 ms (54.35 ms) | 4.74 ms (7.05 ms) | **9.63×** [9.34, 9.77] | 1.10× | PASS | Wire-compatible with unmodified `/2` peers |
| **Path 04** | `4a` | `OpenSSL→OpenSSL 8 / 16 MiB (65514 B)` | 11.28 / 21.84 ms | 11.26 / 21.81 ms | **1.02× / 1.00×** | 1.07–1.09× | NOISE | Bulk aligned writes already OpenSSL-saturated |
| **Path 05** | `5b` | `fill 25k evict 5k × 4 / 8 / 16 subs` | 100.1 / 162.1 / 281.5 ms | 48.97 / 60.40 / 81.37 ms | **2.03× / 2.70× / 3.49×** | 1.03–1.14× | PASS | Power-of-two `RingBuffer` with hysteresis shrink + UTF-8 byte count |
| **Path 05** | `5b` | `replay since 5000` (25k single-topic) | 398.7 µs (581.9 µs) | 189.9 µs (477.6 µs) | **2.11×** [2.04, 2.20] | 1.06× | PASS | Reversed exploration `0.87×` regression (2-topic 25k: **3.54×**; tail: **2.94×**) |
| **Path 05** | `5b` | `async enrichment and erase` | 1.09 ms (2.12 ms) | 950.0 µs (1.56 ms) | **1.12×** [1.10, 1.30] | 1.03× | PASS | Strict post-await erase preserved |
| **Path 05** | `5b` | `mixed read trace` (`ReadMemoCache`) | 3.08 ms (4.92 ms) | 2.59 ms (4.18 ms) | **1.19×** [1.16, 1.23] | 1.03× | PASS | Hit rate **18.8% → 34.0%**; all 4 epoch checks `true` |
| **Path 06** | `6a` | `canonicalJson` (envelope / 40 KB) | 2.4 / 355.1 µs | 809.1 ns / 222.2 µs | **2.90× / 1.61×** | 1.07× | PASS | Up from exploration `1.67×` on envelope JCS |
| **Path 06** | `6a` | `signEnvelope` (envelope / 40 KB) | 422.5 / 890.6 µs | 17.9 / 250.9 µs | **23.56× / 3.54×** | 1.03–1.05× | PASS | Byte-identical RFC 8032 signatures; `verifyChain` remains unchanged |
| **Path 07** | `7b` | `typical_200_msgs` (core parser) | 1.40 ms (1.58 ms) | 312.9 µs (412.7 µs) | **4.43×** [4.33, 4.63] | 1.06× | PASS | Matches exploration `4.34×` (`7a` is `4.41×`) |
| **Path 07** | `7b` | `large_reply` (40.7 KB) | 3.19 ms (4.92 ms) | 717.0 µs (1.01 ms) | **4.44×** [4.34, 4.50] | 1.03× | PASS | Single-pass lookahead + linear HTML/SVG scanners |
| **Path 07** | `7b` | `streaming_25_chunks` (20 KB) | 6.74 ms (7.12 ms) | 386.1 µs (580.5 µs) | **17.50×** [17.36, 17.69] | 1.04× | PASS | Watermark-guarded `IncrementalMarkdownParser` (`7a`: `1.85×`) |
| **Path 08** | `8a` | `unread.personCounts10` (10 readers) | 28.43 ms (35.67 ms) | 6.29 ms (7.88 ms) | **4.67×** [4.10, 4.81] | 1.25× | PASS | 1 set-based query (`6,027` shared hits vs per-reader loop); `.fresh` **3.81×** |
| **Path 08** | `8a` | `unread.rootIds.behind` | 3.52 ms (4.19 ms) | 1.04 ms (1.61 ms) | **3.33×** [3.15, 4.21] | 1.08× | PASS | Buffers `5,923 → 361`; `.fresh` **3.59×** |
| **Path 08** | `8a` | `unread.counts.behind` / `neverRead` | 5.04 / 3.98 ms | 2.36 / 2.00 ms | **2.02× / 1.98×** | 1.05–1.08× | PASS | `unread.threads.chat` is `1.09×` NOISE (no small-DM regression) |
| **Path 08** | `8a` | `chats.listThreadsIn30` | 3.90 ms (5.45 ms) | 2.40 ms (3.64 ms) | **1.64×** [1.58, 1.70] | 1.09× | PASS | `21/29` workloads PASS, `0` regressions |
| **Path 08** | `8a` | `search.en-selective` / `nl-selective` | 4.06 / 4.12 ms | 2.01 / 2.30 ms | **2.05× / 1.82×** | 1.16–1.23× | PASS | Buffers `1,284 → 363` / `1,111 → 190`; both now PASS |
| **Path 08** | `8a` | `search.en-broad` / `nl-broad` | 36.22 / 35.02 ms | 13.47 / 15.42 ms | **2.68× / 2.27×** | 1.15–1.17× | PASS | Reversed exploration `0.80×–0.83×` regression (no forced `MATERIALIZED`) |
| **Path 08** | `8a` | `search.filtered-in` / `page2` | 3.93 / 3.56 ms | 1.90 / 2.13 ms | **2.18× / 1.63×** | 1.11–1.16× | PASS | Buffers `1,188 → 267` on `filtered-in` |
| **Path 08** | `8a` | `write.sendMessage` | 6.99 ms (10.78 ms) | 5.76 ms (10.32 ms) | **1.19×** [0.91, 1.33] | 1.08× | NOISE | LSN `12,588 → 12,815 B/commit` (`+1.8%`); WAL `12,467 → 12,392` (`-0.6%`); FPI `0` |
| **Path 09** | `9b` | `P=0` miss / refresh | 154.8 ns / 2.5 µs | 62.5 ns / 1.0 µs | **2.33× / 2.46×** | 1.08–1.12× | PASS | Reversed exploration `0.79×` `P=0 refresh` regression |
| **Path 09** | `9b` | `P=32` miss / refresh | 419.2 ns / 6.2 µs | 69.0 ns / 1.6 µs | **6.10× / 3.82×** | 1.06–1.10× | PASS | `P=32 refresh` p95 improved `7.7 → 2.0 µs` (was `0.75×` regression) |
| **Path 09** | `9b` | `P=200` miss | 2.1 µs (2.2 µs) | 69.3 ns (87.3 ns) | **31.08×** [29.85, 31.51] | 1.07× | PASS | All 32/32 shipped `9b` workloads PASS |
| **Path 09** | `9b` | `P=1024` / `1025` / `4096` miss | 487.8 / 471.6 µs / 1.88 ms | 71.3 / 74.0 / 72.3 ns | **6,791× / 6,253× / 26,210×** | 1.03–1.04× | PASS | Eliminates 1,024-entry FIFO eviction cliff (`P=4096` refresh **235.4×**) |
| **Path 10** | `10b` | `ax_400_nodes_8` / `128_secrets_clean` | 5.32 / 7.36 ms | 234.6 / 235.3 µs | **22.71× / 31.34×** | 1.03–1.07× | PASS | Up from exploration `16.27× / 22.50×`; dirty is **26.00×** |
| **Path 10** | `10b` | `url_check_100` / `has_secret_in_url` | 230.3 / 329.9 µs | 11.3 / 22.9 µs | **20.72× / 14.47×** | 1.03–1.05× | PASS | Zero-punctuation keys (`AIza`/`AKIA`/`gAAAA`/`GR1348941`) preserved |
| **Path 10** | `10b` | `summary_redact_200kb` (dirty / clean) | 1.13 ms / 870.9 µs | 672.3 / 310.8 µs | **1.69× / 2.82×** | 1.03–1.04× | PASS | Up from exploration `1.03×` NOISE; includes PEM fix `c34670ea88` |
| **Path 11** | `11b` | `check_tool_path_200_files` | 47.18 ms (51.70 ms) | 11.75 ms (16.86 ms) | **3.58×** [3.14, 4.17] | 1.11× | PASS | Full per-entry ancestor symlink check, `nlink === 1`, `.env` NFC |
| **Path 11** | `11b` | `glob_1000_files` / `4000_files_large` | 62.53 / 578.2 ms | 15.21 / 127.0 ms | **3.79× / 4.54×** | 1.19–1.21× | PASS | `11a` without pool: `4.04× / 4.60×` |
| **Path 11** | `11b` | `grep_1000_files` (warm / cold / regex) | 310.7 / 317.9 / 306.0 ms | 69.60 / 88.58 / 75.16 ms | **4.46× / 3.35× / 4.09×** | 1.11–1.35× | PASS | RSS `116 → 127 MiB`; all 8/8 `11b` workloads PASS |
| **Path 11** | `11b` | `grep_4000_files_large` / `multi_mb` | 1,167.4 / 62.42 ms | 259.9 / 24.11 ms | **4.46× / 2.59×** | 1.45–1.46× | PASS | RSS `151 → 149 MiB` on 4,000 files |
| **Path 12** | `12a` | `inbox_rows_200` (NL, V8/Web) | 18.47 ms (21.06 ms) | 257.2 µs (370.8 µs) | **71.66×** [70.63, 75.10] | 1.04× | PASS | GC `181.2 → 2.32 µs/op` (**78×** less) |
| **Path 12** | `12a` | `merge_log_lines_500_cap` (V8/Web) | 10.5 µs (12.8 µs) | 678.3 ns (1.3 µs) | **15.01×** [14.11, 15.68] | 1.05× | PASS | Pure immutable; preserves no-op reference identity |
| **Path 12** | `12a` | `saved_reads` cold / warm *(untouched)* | 231.5 / 250.1 µs | 231.1 / 247.7 µs | **1.01× / 1.01×** | 1.04–1.05× | NOISE | Confirms `12b` stayed out of production (`GC 7.80 → 8.00 µs/op`) |

### Table 4B — Path 13 (Go Hosts Hub & Rules Engine, `13a`, `-count=5`)

| Benchmark (`hosts/internal/{rules,hub}`) | Baseline | Integrated (`13a`) | Speedup | Bytes / Allocs per Op |
|---|---:|---:|---:|---|
| `EqualParam` | 648.3 ns | 104.4 ns | **6.21×** | `160 B / 10 → 0 B / 0` |
| `Allocation` | 891.1 ns | 215.6 ns | **4.13×** | `7,504 B / 7 → 0 B / 0` |
| `Evaluate` (full engine) | 2,650.0 ns | 1,841.0 ns | **1.44×** | `8,703 B / 40 → 1,186 B / 33` |
| `EvaluateLarge` | 5,543.0 ns | 2,442.0 ns | **2.27×** | `33,328 B / 42 → 1,186 B / 33` |
| `EvaluateHealthy` | 66.2 ns | 13.9 ns | **4.76×** | `0 B / 0 → 0 B / 0` |
| `ParentsUnchanged` *(snapshot rebuild, 2 deep clones)* | 44,534.0 ns | 214.7 ns | **207.42×** | `97,600 B / 223 → 0 B / 0` |
| `ParentsChanging` | 45,671.0 ns | 32,917.0 ns | **1.39×** | `97,616 B / 223 → 60,016 B / 34` |
| `SnapshotOneUnchanged` | 33,851.0 ns | 546.5 ns | **61.94×** | `60,720 B / 36 → 704 B / 2` |
| `SnapshotUnchanged` | 45,054.0 ns | 12,514.0 ns | **3.60×** | `79,136 B / 86 → 19,120 B / 52` |
| `SnapshotLargeUnchanged` | 231,004.0 ns | 43,096.0 ns | **5.36×** | `482,851 B / 193 → 60,720 B / 136` |

### Table 4C — Server-Only Helper & Non-Shipped Ceiling Probes (Reference Only)

| Path | Probe | Baseline Med | Probe Med | Ratio | Classification |
|---|---|---:|---:|---:|---|
| **Path 01** | `1c` 2×2: `sync=on, coalesced` *(changes audit granularity)* | 19.37 ms | 2.86 ms | **~6.77×** (`2,364 commits/s`) | Not shipped (experimental; `1` range event per batch) |
| **Path 01** | `1c` 2×2: `sync=off, coalesced` *(non-durable + coalesced)* | 19.37 ms | 2.23 ms | **~8.69×** (`3,181 commits/s`; ABBA **8.92×**) | Not shipped (non-durable) |
| **Path 03** | `3b` `inflateRawLimitedServer` (64 / 111 / 512 KB) | 14.83 / 21.61 / 109.7 ms | 48.2 / 77.8 / 469.8 µs | **304.2× / 275.7× / 235.7×** | Shipped in `apps/server/src/managed/wire-compression.ts` (Node-only; currently called by `managed/testing.ts`, not yet invoked on live inbound traffic because clients do not send deflated frames; browsers/mobile stay on `3a`) |
| **Path 04** | `4b` packed DATA records (1 / 4 MiB, 512 B) | 54.24 / 214.2 ms | 3.39 / 17.43 ms | **15.90× / 12.37×** | Not shipped (slower than `4a` `31.22× / 27.82×`; `channel.ts` untouched) |
| **Path 06** | `6a` / `6b` native OpenSSL `verifyChain` (1k / 2k) | 723.1 / 1,443.2 ms | `6a`: 51.63 / 103.0 ms; `6b`: 16.01 / 31.72 ms | **14.05× / 45.29×–45.38×** | Not shipped (`CPS-05` cofactorless vs cofactored verification gate; `6b` cuts EL delay p99 `718.8 → 4.60 ms` / `1,430.3 → 7.49 ms`, cold pool `31.2 ms`) |
| **Path 08** | `8s-c` in-process inverted index (`en-sel` / `en-broad`) | 4.06 / 36.22 ms | 544.5 / 809.6 µs | **7.42× / 45.29×** | Not shipped (BM25 ranking divergence, RSS, no incremental sync) |
| **Path 13** | `13b` SQLite `NormalGroupCommit16` / `FullGroupCommit16` | 2.97 / 15.51 ms | 2.65 / 3.29 ms | **1.12× / 4.72×** | Not shipped (`store.go` uses `synchronous=NORMAL`; `FULL` uses recreated baseline + shared batch failure fate) |

---

## 5. Trade-Offs, Disclosed Regressions & Caveats

- **Zero statistically significant median or p95 regressions in shipped variants.** The only shipped rows with `speedupMedian < 0.99` or `speedupP95 < 0.90` were all `NOISE` within measurement variance:
  - Path 01 `1b` `runLogLines`: `2.46 → 2.53 ms` (`0.99×`, CI `[0.94, 1.00]`, noise `1.09×`, single writer already uses Path 06 signing on both sides).
  - Path 03 `3b` `decodeControl (jitless)`: `71.8 → 72.4 µs` (`0.99×`, p95 `75.4 → 84.8 µs`, noise `1.03×`, unchanged lean decoder).
  - Path 12 `12a` `saved_reads_warm_1query_save`: `250.1 → 247.7 µs` (`1.01×`, p95 `293.5 → 394.8 µs`, noise `1.04×`; `savedReads.ts` is unchanged by this project — the only diff vs `711b14c57c` is `+2` lines registering `codeProjects.list` for the concurrent Projects feature).
  - `bench-02-12-integrated` `home_en_cold_miss`: `3.78 → 3.90 ms` (`0.95×`, CI `[0.94, 1.02]`, noise `1.06×`, DB-bound).
  - `bench-02-12-integrated` `home_nl_not_modified`: median improved `2.95 → 2.34 µs` (`1.27×`, NOISE), p95 `5.20 → 7.34 µs`.
  - Path 01 `1a` (non-default `{ groupCommit: false }`): 4 of 5 `sendMessage` rounds were `3.47–3.75 ms` (matching `1b`), and round 5 hit a transient `5.30 ms` spike (`[3.52, 3.75, 3.49, 3.47, 5.30]`), widening `1a`'s 5-round CI to `[0.79, 1.26]`. The shipped default `1b` was steady across all 5 rounds (`[1.10, 1.24]` PASS).
- **Security bug caught and fixed during rollout (Path 10, `c34670ea88`):** after PR #69 landed, `probeSummaryStages` could let a dash-ended prefix (`sk-`, `sk-proj-`, `xoxb-`) consume the leading `-` of an immediately following `-----BEGIN ` and skip private-key redaction. Commit `c34670ea88` fixed it with regression tests in `packages/digger/src/compress/extras.test.ts` and `scripts/perf/tests/10-digger-redaction.test.ts`, and is included in `whombat-20261215.18` (and in all Path 10 measurements above).
- **Memory & storage trade-offs:**
  - Path 02 `PhraseMemo` adds up to 2 MiB of byte-bounded, `≤256`-char LRU cache, cleared on `bus.onErase`.
  - Path 08 migration `0136_unread_search_indexes.sql` adds four additive partial indexes on `messages` (`+1.8%` WAL LSN bytes/commit on `write.sendMessage`, `0` extra FPIs).
  - Path 11 `GrepWorkerPool` lazily spawns up to `min(4, CPUs)` isolated workers (60 s idle eviction, empty `env`/`execArgv`, `64 MiB` old-gen cap per worker); peak RSS rose only `+11 MiB` on 1,000-file grep (`116 → 127 MiB`) and stayed flat on 4,000-file grep (`151 → 149 MiB`).
  - Path 06 `signEnvelopeNative` keeps a bounded 64-entry LRU of `KeyObject` instances in server memory.
- **Path 03 `3b` reach:** `inflateRawLimitedServer` is shipped in `apps/server/src/managed/wire-compression.ts` and tested, but live sessions only deflate server→client frames today, so real client traffic benefits from portable `3a` (`3.54×` / `1.66×`) rather than `3b` (`236×–304×`).
- **Path 01 `deviceSendMessage` receipt cost:** device-originated sends still perform two durable `command_receipts` writes around the command (`4.00 → 3.00` WAL syncs/commit on Path 01; `4.99 → 4.01` on Stack A channel sends), preserving idempotency and delivery guarantees.
- **WAN flow control:** as established in the exploration report, bulk Noise throughput over WAN stays bounded by receiver credit windows (`2 MiB` mobile, `4 MiB` web/server) divided by RTT.

---

## 6. Skipped, Held-Out & Rejected Variants (All 13 Paths)

| Path | Shipped | Skipped / Held-Out / Rejected | Why Not Shipped |
|---|---|---|---|
| **Path 01** | `1a` + `1b` (`groupCommit: true`, per-call audit, `fsync=on`) | `1c` (`synchronous_commit=off` and/or coalesced `run.log` range audit events); cross-tx chain-head cache; 5 ms arbitrary-command timer | `synchronous_commit=off` weakens crash durability; coalescing changes audit granularity from 1 signed event/call to 1 range event/batch; cross-tx head cache risks fork; timer hurts single writers |
| **Path 02** | `2b` (indexed phrasebook + 2 MiB GDPR-cleared memo) + `2c` (single-flight `(outputJson, etag)` + `spliceResult`) | `2a` standalone (superseded by `2b`; `localizeTreeUncached` remains exported); pre-deflated `ResultMessage` cache; unbounded entry-count memo | `2b` beats `2a` on repeated/warm trees (`7.30×` vs `1.86×`) while staying fast on misses (`1.47×`); pre-deflated frames would be wire-invalid because `reqId` lives inside the JSON; unbounded memo risks leaks/GDPR retention |
| **Path 03** | `3a` (portable codecs + adaptive `fflate`) + `3b` server-only helper (`inflateRawLimitedServer`) | `3b` on web/mobile; `decodeControl` rewrite; `fflate.inflateSync(buf, { out })`; zero-copy `FrameDecoder` ring | `node:zlib` is unavailable on browsers/mobile; `decodeControl` is already optimal (`0.99×`); fixed-`out` `inflateSync` silently truncates overflow without throwing; ring risks aliasing Path 04 buffers |
| **Path 04** | `4a` (`secureByteStream` queued small-write coalescing) | `4b` packed DATA records (`channel.ts` untouched); AES-GCM `/3`; `@chainsafe/as-chacha20poly1305`; reusable ciphertext/decrypt slabs | `4b` is slower than `4a` (`15.9×` vs `31.2×`) and changes channel internals; AES-GCM breaks protocol major & hurts JS mobile; AS-ChaCha regresses under 1.2 KB; shared slabs corrupt async writes |
| **Path 05** | `5a` (`RingBuffer` + UTF-8 byte counter + hysteresis shrink) + `5b` (topic-dependency `ReadMemoCache` + global epochs) | Shared encoded bytes across viewers; `Map` 256-entry chunk ring; exempting `home.overview` from `run.log`/`run.updated`; sync shortcut bypassing `sub.pending > 0` | Sharing across viewers leaks personalization; chunk ring regressed replay; exempting runs serves stale activity; sync shortcut breaks ordering |
| **Path 06** | `6a` RFC 8785 JCS + cached OpenSSL RFC 8032 `signEnvelopeNative` (server-only) | `6a` & `6b` native OpenSSL `verifyChain` (`verify.ts`, `crypto.ts`, `keys/` untouched) | Per `CPS-05`, OpenSSL 3 cofactorless verification rejects edge-case small-order `R` / mixed-order `A` signatures that `@noble/curves` cofactored verification accepts; requires a separate contract decision + cross-language vector first |
| **Path 07** | `7a` (single-pass scanners/lookahead/emoji) + `7b` (`IncrementalMarkdownParser` + `useParsedMessage` block element reuse) | Per-char `< 0x80` emoji skipping; fixed 2-block streaming rollback | Skipping `< 0x80` breaks ASCII-led keycap emoji (`1️⃣`, `#️⃣`, `*️⃣`); fixed 2-block rollback breaks when late `</svg>`/`</html>` collapses earlier blocks |
| **Path 08** | `8a` (4 partial indexes in `0136` + set-based `personUnreadCounts` + `EXISTS`) + `8s-a` (`messages_unsearchable_idx` + parallel preamble, **without** `MATERIALIZED`) | Forced `WITH hits AS MATERIALIZED`; `8b` last-two-authors trigger table; `8s-c` in-process inverted/bitset index; `8c` per-viewer counter tables; RUM indexes; `tsQuery()` cache | Forced `MATERIALIZED` regressed broad queries (`0.80×–0.83×`; omitting it yielded `2.27×–2.68×`); `8b` was slower than `8a` on 10-reader counts (`13.69` vs `6.29 ms`) with trigger upkeep; `8s-c` diverges from Postgres `ts_rank` (`0%–100%` top-20 overlap) & lacks incremental sync; `8c` slows burrow-locked writes; RUM adds extension & write penalty; `tsQuery()` cache is impure & retains search terms |
| **Path 09** | `9b` (strict zero-alloc IPv4, compiled `/32` Set + merged sorted `Uint32Array` intervals, frozen snapshot reuse, 8,192-entry mutable cache) | `9a` linear range scan after `/32` set; IPv6 intervals; 64K stride tables; `WeakMap` on `HeldPolicy.get()` | `9b` dominates `9a` at every size (eliminating `9a`'s early-match overhead); `rules.ts` rejects non-IPv4; stride tables rebuild slowly; `get()` returns a fresh wrapper |
| **Path 10** | `10a` (Prefix-AC `BrowserRedactor` & `hasSecretInUrl`) + `10b` (fast probe `redactSummarySecrets` + PEM fix `c34670ea88`) | JS-level AC walk over 200 KB summaries; punctuation-based regex pre-filters | JS AC walk regressed 200 KB summaries (`~0.57×`); punctuation pre-filters miss zero-punctuation keys (`AIza`, `AKIA`, `gAAAA`, `GR1348941`) |
| **Path 11** | `11a` (compiled per-call `PathGuardPolicy`, single-fd `O_NOFOLLOW`/`O_NONBLOCK` + `fstat`) + `11b` (warm 4-worker `GrepWorkerPool` + `GrepDeadline`) | Skipping per-entry ancestor checks on non-symlink `Dirent`s; whole-call directory realpath cache; skipping `nlink === 1`; running user regex on main thread; naive multi-char escape literal prefilter | Skipping ancestor checks or caching directory realpaths weakens symlink-swap TOCTOU protection; skipping `nlink === 1` weakens hard-link defense; main-thread regex reopens ReDoS; multi-char escapes break soundness |
| **Path 12** | `12a` (cached deep-frozen `clientTree(locale)` + DST-safe `DoneWhenFormatter`) + immutable `mergeLogLines` | `12b` `SavedReadsJsonCache` (`savedReads.ts` untouched by this project); caching outer `DehydratedQuery` wrappers; in-place log mutation | `12b` regresses cold save (`0.93×`) and spikes warm per-op GC **2.53×** (`7.80 → 19.71 µs/op`); outer wrappers miss on `dehydrate()` / go stale on `304`; in-place mutation breaks React/TanStack Query |
| **Path 13** | `13a` (exact structural parent diff + zero-alloc `equalParam`/`forEachGuest`/`evaluateScopedFast`) | `13b` SQLite group commit (`store.go` untouched); 64-bit FNV-1a fingerprint-only topology cache; `PRAGMA synchronous=OFF`; signed agent binary changes; suppressing `ch.Updated` | Production runs `PRAGMA synchronous=NORMAL` (not fsync-bound; `1.12×` near parity), and `13b` shares batch failure fate; FNV-1a risks collisions; `synchronous=OFF` drops durability; agents did not need changes; suppressing `ch.Updated` breaks duration alerts |

---

## 7. Signed Beta Release Verification & Availability

Verified read-only at **`2026-12-15T14:33:27Z`** against `https://releases.whombat.com/` using `appliance/manifest/prod/tuf-root.json` via `scripts/perf/verify-beta-release.ts`:

- **Cryptographic TUF chain (`tufrepo check-newer`):** **PASS** (5/5 roles verified on both channels, exact snapshot/role version match):
  - `root v4` (0 rotations, self-signed & verified against trusted root)
  - `timestamp v11368` (expires `2026-12-18T14:07:24Z`)
  - `snapshot v11321` (expires `2026-12-18T11:49:29Z`)
  - `targets v10603`
  - `development v578` (expires `2027-03-15T11:48:07Z`, `paused: false`, 528 listed releases, newest: **`whombat-20261215.18`**)
  - `production v32` (expires `2027-04-11T12:14:57Z`, `paused: false`, 27 listed releases, newest: **`whombat-20261212.4`**, contains `whombat-20261215.18`: **`false`**)
- **Signed artifact digests (`whombat-20261215.18`, GitHub pre-release `isPrerelease: true`, `isDraft: false`, published `2026-12-15T11:48:30Z`):**
  - Tuple (`development/releases/whombat-20261215.18.json`, 882 B): `sha256:5f6ee5666ab6783e691da8f399e17321ba1624e27fd9cdba1414d5163f4eb8a0`
  - Runtime (`0.2.0-20261215114624.7256f13`, `/nix/store/cx79ay3d5xwmvgx695ih81sqczjajhax-whombat-runtime-0.2.0-20261215114624.7256f13`, NAR `sha256:4baa5ffbdeb1ddb4d70fc2da46901fcd362994649093ff8fc8a2cc3136a10891`): closure index `sha256:d81eb43779e94fdaa3ac8ad8f7168a20088d3d7840a046e90052287ea0336f84`
  - Host (`whombat-20261215.17`, `/nix/store/r5dmpwknjca1i40hzwalvjx5ws94q61d-nixos-system-whombat-26.11.20261203.dd3cfca`, NAR `sha256:4b8bc911773e23e5b47ed571f0d88d970379cf46398d7dfa4cdbb9755eccd4ba`): closure index `sha256:6b43d87119c69587ce0db41ca0da06d9798258bd9731e32da4900295b54373ab` (includes rebuilt `whombat-hosts` with Path 13a; host-agent binaries remain unchanged at `0.0.0-20261205063909.aa0091a`)
  - Manager (`0.3.0-20261215114339.fc2913d`, `/nix/store/clb1sp1g453biwn03nzi6vls6356ns2q-whombat-manager-0.3.0-20261215114339.fc2913d`, NAR `sha256:9fd58c7129a6201918bc24aed271d715b60ed9e44d168357b19db6987d5ab610`)
  - Protocol range: `5000..5137` (baseline `5000..5135`); schema reads `77..214`, writes `214` (baseline `211`).
- **Companion client apps:**
  - Hosted web & embed: deployed from `7256f137bd` (includes Paths 03, 04, 07, 12).
  - Mobile apps (Android APK + iOS TestFlight): **`3.349.0`** (published from `5abab5916a`) already includes every 13-path client change (Path 07 from `3.343.0`, Path 12 from `3.344.0`, Path 03 from `ee8af039c3`, Path 04 from `c698029801`). No speedup change modified mobile code after `5abab5916a`.
  - *(Note: `apps/web/package.json` was subsequently bumped to `3.350.0` at `946d52e4ac` for an unrelated household-home caching/reconnect change; no speedup changes are in that delta.)*
- **Target Home appliance state (as checked at `2026-12-15T14:33:27Z`):** already pulled, verified (`Downloading → Verified → Staged → WaitingForSafeBoundary → Activating → Verifying → Healthy`), rebooted into, and blessed **`whombat-20261215.18`** (`knownGood: "whombat-20261215.18"`, `hold: false`, `readOnly: false`) with matching host/runtime/manager store paths, zero failed systemd units, and `whombat-server`, `whombat-runner`, `whombat-agent-net`, `whombat-hosts`, `whombat-manager`, and `postgresql` all `active (running)`. No forced update was issued. *(Note: the separate `home-box` product appliance is not the target of this runtime/host speedup rollout.)*
- **Subsequent Beta release (`2026-12-15T15:03:37Z`):** after the `14:33:27Z` verification snapshot above, unrelated Beta release **`whombat-20261215.19`** (`1edd66a482`, app `3.351.0`, Home-box dashboard navigation; reusing host `whombat-20261215.17`) was published on `development v579` (re-verified read-only at `timestamp v11369`, `snapshot v11322`, 5/5 TUF roles verified on both channels, `paused: false`, tuple `sha256:567d6496ba76fe238658097b670dbdf65577373f02464f66b50f7d5c0ca33794`). It carries forward all 13-path speedups while `production v32` stays on **`whombat-20261212.4`** (strictly absent from `production`).

### 7.1 Automated 13-Path Verification Coverage

Verified with `scripts/perf/check-coverage.ts --rounds 1` against the leased Postgres 17.11 Unix-socket instance: **`100%`** (`13/13` selected critical paths passed in `394.3 s`, `overallPassed: true`, `harnessGuardsPassed: true`, `unitExit: 0`, `intExit: 0`, `benchExit: 0`):

- **Unit equivalence suites:** `12/12` files passed (`89/89` tests), including `tests/00-coverage-check.test.ts` (`8` tests) and `tests/14-integrated-beta.test.ts` (`6` tests; `88` in the `394.3 s` coverage run plus `1` fingerprint-format regression test added for the `secrets` scan and verified in a full `12/12` unit re-run).
- **Postgres 17 integration suites:** `4/4` files passed (`24/24` tests), including `tests/15-combined-e2e.int.test.ts` (`1` test covering Stack A + Stack B equivalence and failure parity).
- **Go `-race` equivalence suites:** `2/2` packages passed (`TestPerfRulesEquivalence` and `TestPerfHubEquivalence`).
- **Quick before/after gate:** `13/13` paths passed (`337` Node comparisons + `28` Go benchmarks).

| Path | Title | Correctness Tests | Reproducible Before/After Bench | Best Drop-in Quick Speedup | Covered |
|---|---|---|---:|---:|---|
| 01 | E2E Commit Pipeline (Postgres 17 fsync=on) | PASS (7) | PASS (27) | 2.00× | yes |
| 02 | E2E Home Overview & Phrase Localization | PASS (11) | PASS (12) | 7.57× | yes |
| 03 | Protocol Codec & Bounded Wire Inflation | PASS (10) | PASS (28) | 12.14× | yes |
| 04 | Noise Transport Data Plane (OpenSSL & Pure-JS) | PASS (11) | PASS (14) | 37.50× | yes |
| 05 | Realtime Event Log & Read Memo Cache | PASS (8) | PASS (20) | 5.38× | yes |
| 06 | Audit JCS + Strict Ed25519 Sign & Batch Verify | PASS (11) | PASS (12) | 27.60× | yes |
| 07 | Chat Markdown, FoldLead & Emoji Pipeline | PASS (6) | PASS (6) | 16.77× | yes |
| 08 | Postgres Unread Counts & Full-Text Search | PASS (13) | PASS (116) | 3.82× | yes |
| 09 | agent-net IPv4 Firewall Policy Engine | PASS (2) | PASS (64) | 25,016.85× | yes |
| 10 | Digger Browser & Summary Secret Redaction | PASS (4) | PASS (14) | 28.96× | yes |
| 11 | Digger File Walk, Path Guard & Grep Pool | PASS (11) | PASS (16) | 4.50× | yes |
| 12 | Client Inbox, Log Merge & Persisted Reads (V8/Web) | PASS (4) | PASS (8) | 63.74× | yes |
| 13 | Go Hosts Hub & Rules Engine | PASS (2) | PASS (28) | 211.43× | yes |

---

## 8. Plain-English Testing & Rollback Guidance for Home

### 8.1 Quick 10-Minute Smoke Test on Home (Web & Phone)

1. **Check the version:** open **Settings → This Whombat → About** and confirm the box is on **`whombat-20261215.18`** or newer (Beta channel; `whombat-20261215.19` and later carry forward all 13-path speedups) and shows healthy. (On the phone app, `3.349.0` or newer already includes all speedup changes.)
2. **Send messages & check live logs (Paths 01, 04, 05, 06):** send a short chat message and a long multi-paragraph reply from your phone or browser. Confirm the message appears right away, triggers a normal unread badge on another viewer if applicable, and run a quick task so live log lines stream smoothly while you browse another tab.
3. **Stream a reply with formatting (Path 07):** ask the assistant for a response containing a table, a code block, emoji (including a keycap like `1️⃣`), and a short preview if you use one. Confirm it renders cleanly while streaming and looks identical after reloading.
4. **Home overview & Dutch/English inbox (Paths 02, 03, 12):** open the Home overview and chat inbox, switch to Dutch if testing localization (and back), and check that dates/times ("today", weekdays, older dates), labels, and counts read naturally with no untranslated leftovers or flickering when refreshing.
5. **Unread counts & search (Path 08):** mark a thread unread/read, check unread badge counts, and run both a specific search (few hits) and a broad common word search (many hits), including page 2 and a channel filter. Confirm newly sent messages show up immediately and private/finance messages stay hidden where expected.
6. **File search & secret filtering (Paths 10, 11):** ask the assistant to search a folder of files for text and confirm results match normal expectations while blocked files (such as `.env` or credential folders) remain inaccessible. If you browse or summarize pages containing a dummy secret (or a token prefix right before `-----BEGIN `), confirm everything stays redacted.
7. **Network rules & server monitoring (Paths 09, 13):** run an agent command that touches an allowed local/network address (and optionally verify a blocked address stays blocked). Open **Servers / Hosts** and verify monitored servers, guests, parent relationships, and alert states load cleanly without stale status.

### 8.2 What to Do If Something Goes Wrong (Rollback & Containment)

- **Do not promote to Production** until Beta testing looks clean. Production remains on `whombat-20261212.4`.
- **Automatic boot protection:** if a new host/runtime fails local health checks during activation, `whombat-boot-assessment` and `whombat-manager-recovery` roll the box back automatically to its last `knownGood` generation.
- **Stop other Beta boxes immediately (emergency pause):** Whombat boxes only move forward unless an explicit custody rollback is published. To pause the Beta (`development`) channel without removing or downgrading listed releases (see `appliance/docs/runbooks/updates.md`):
  ```sh
  cd appliance
  go run ./release-tools/cmd/tufrepo gh-pause --dir "$WHOMBAT_RELEASES_DIR" --channel development
  # Later, once a fix is published:
  go run ./release-tools/cmd/tufrepo gh-resume --dir "$WHOMBAT_RELEASES_DIR" --channel development
  ```
- **Preferred rollback for a single-path issue — targeted revert forward:** because non-project changes also landed between `whombat-20261214.24` and `whombat-20261215.18` (Projects, `contracts-v4.27.0`, protocol `5136`–`5137`, Wi-Fi-only safety), reverting only the offending PR from §2.1 and publishing a new Beta candidate is the cleanest rollback and preserves data and unrelated features.
- **Full custody rollback to pre-project `whombat-20261214.24`:** if a full rollback is needed, note that migrations `0135_code_projects`, `0136_unread_search_indexes`, and `0137_code_project_favorites` are all `expand`-class with reader/writer floor `0000_baseline`, so `whombat-20261214.24` (`schemaWrites: 211`) continues to read and write the migrated database safely without a checkpoint restore (though concurrent features added after `711b14c57c` will temporarily disappear, and protocol returns from `5137` to `5135`). Build a fresh forward release ID from `711b14c57c` using its original runtime stamp, check the exact comma-separated `--allow-downgrade-from` list with `tufrepo check-newer` (it must name every published release holding a component version undercut by `711b14c57c` plus any release boxes move back from, including `whombat-20261215.18`), and publish to Beta with `gh-publish` (which always targets `development` and requires `WHOMBAT_RELEASES_TOKEN`):
  ```sh
  git switch --detach 711b14c57c29dadedd3883ebf942cdc7953d81eb
  appliance/release/build prod <new-release-id> \
    --runtime-stamp 711b14c57c29dadedd3883ebf942cdc7953d81eb:1797279665:20261214202105
  cd appliance
  go run ./release-tools/cmd/tufrepo check-newer \
    --tuple <build-dir>/release/tuple.json --dir "$WHOMBAT_RELEASES_DIR" \
    --allow-downgrade-from <comma-separated-release-ids>
  go run ./release-tools/cmd/tufrepo gh-publish \
    --dir "$WHOMBAT_RELEASES_DIR" --release-dir <build-dir>/release \
    --allow-downgrade-from <comma-separated-release-ids>
  ```
- **Optional index drop (only if reclaiming the 4 Path 08 partial indexes manually):**
  ```sql
  DROP INDEX IF EXISTS
    "messages_thread_ord_idx",
    "messages_thread_mentions_idx",
    "messages_top_level2_idx",
    "messages_unsearchable_idx";
  ```
  Both unread counts and exact search are verified to return identical results without those indexes.

---

## 9. Exact Reproduction Commands

```sh
# 1. Verify signed Beta release on releases.whombat.com (read-only; add --tuple <path> to also hash-check closure indexes).
#    Note: the verifier requires --release to be the newest entry in `development`, so pass the newest Beta ID
#    (for example whombat-20261215.19, published after the 14:33:27Z snapshot) or use --offline-dir for whombat-20261215.18.
pnpm exec tsx scripts/perf/verify-beta-release.ts \
  --release whombat-20261215.19 \
  --expect-tuple-sha256 567d6496ba76fe238658097b670dbdf65577373f02464f66b50f7d5c0ca33794
# Historical measured release snapshot (requires --offline-dir once superseded in live `development`):
# pnpm exec tsx scripts/perf/verify-beta-release.ts --offline-dir /path/to/metadata \
#   --release whombat-20261215.18 \
#   --expect-tuple-sha256 5f6ee5666ab6783e691da8f399e17321ba1624e27fd9cdba1414d5163f4eb8a0

# 2. Combined cross-path equivalence & 5-round ABBA benchmark (supply a leased disposable PG17 URL)
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/bench-combined-e2e.ts --check
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/bench-combined-e2e.ts --rounds 5 --out "${TMPDIR:-/tmp}/combined.json"

# 3. Full 5-round ABBA benchmark across all 13 paths
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/run.ts --rounds 5 --out "${TMPDIR:-/tmp}/run-5rounds.json"

# 4. Integrated Web/Mobile chat renderer & inbox/overview suites
pnpm exec tsx scripts/perf/bench-07-web-mobile.ts --rounds 5 --baseline-ref 711b14c57c --out "${TMPDIR:-/tmp}/bench-07.json"
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/bench-02-12-integrated.ts --rounds 5 --baseline-ref d2a0de3b8f --out "${TMPDIR:-/tmp}/bench-02-12.json"

# 5. Full 13-path coverage & correctness gate (target: 100%)
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/check-coverage.ts --rounds 1 --json "${TMPDIR:-/tmp}/coverage.json"
```
