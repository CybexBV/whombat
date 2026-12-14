# Whombat Critical-Path Speedup Exploration Report

**Coverage:** 13 / 13 selected critical paths (**100%**) with reproducible before/after benchmarks, isolated experimental prototypes, and automated correctness and security equivalence suites.
**Production impact on this branch:** Zero. No production defaults, root package/build/test configs, lockfiles, `go.mod`, or sensitive directories were modified (see [critical-path-speedups.md](../decisions/critical-path-speedups.md)). The dedicated CI workflow `.github/workflows/critical-path-speedups.yml` runs all 13 correctness suites and quick reproducible before/after benchmarks to publish the named coverage Check Run.

---

## 1. Executive Summary

This exploration tested competing algorithmic, data-structure, caching, concurrency, and systems-level alternatives across Whombat's 13 busiest execution paths under production-equivalent bundling (`esbuild` targeting `node24` ESM + plain Node 24 with `NODE_ENV=production --expose-gc`), 5-round randomized palindromic ABBA/BAAB fresh-process isolation, and a dedicated disposable Postgres 17.11 instance over a Unix domain socket with full durability (`fsync=on`, `synchronous_commit=on`, `full_page_writes=on`, `track_wal_io_timing=on`).

### What is actually possible (honest production-viable gains across all 13 paths)

Grouped once per path by its strongest **production-viable, contract-preserving ordinary workload** (2 + 7 + 4 = 13 paths; non-durable probes, approximate search, and Node-only platform ceilings are reported separately in Table B):

- **True 100×–27,438× production-viable wins (2 paths, specific regimes):**
  - **Path 09 (`agent-net` IPv4 firewall, `9b`):** **7,041×–27,438×** specifically **above the 1,024-entry cache cliff (`P = 1,024..4,096` address ranges)**, where the production FIFO cache evicts on every lookup; on smaller typical policies (`P = 32..200`), gains are **1.64×–23.22×** (refresh **367×** at `P = 4,096`).
  - **Path 13 (Go hosts hub & rules engine, `13a`/`13b`):** **302.8×** (`43.23 µs → 142.8 ns`, `97.6 KB / 223 allocs → 0 B / 0 allocs`) on unchanged server parent-topology reports tested across two distinct cloned `*proto.Report` structs (`13a`), plus **6.14×** zero-alloc `EqualParam`, **5.23×** zero-alloc `Allocation`, **1.57×** full `Evaluate` (86% fewer allocated bytes), and **6.11×** on 16-goroutine `PRAGMA synchronous=FULL` SQLite group commit (`13b`).
  - *(Platform-bound 100×+ ceiling in Table B: **Path 03** Node-only `zlib.inflateRawSync({ maxOutputLength })` (`3b`) reaches **252.7×–304.7×** on server/Node callers, vs **1.66×–3.41×** for portable client-safe `3a`.)*
- **High-leverage 5×–93× production-viable wins (7 paths):**
  - **Path 12 (Client inbox rows NL, V8/Web only, `12a`/`12b`):** **92.95×** (`12b`, `20.82 ms → 225.95 µs`; `12a` **92.60×**) by caching deep-frozen `clientTree(locale)` and DST-safe 7-day epoch buckets; `mergeLogLines` **12.26×** (`10.29 µs → 860 ns`); warm 1-query `savedReads` median **2.42×** (with p95 `0.92×` and GC regression disclosed below; V8/Web only, not extrapolated to mobile Hermes).
  - **Path 06 (Audit Ed25519 sign & 4-worker batch verify, `6a`/`6b`):** **45.72×** on 1,000-row production verification batches (`760.6 ms → 16.71 ms`) and **45.47×** on 2,000-row exports (`1,508.9 ms → 33.09 ms`) while cutting measured main-thread event-loop delay p99 by **166×–184×** (`764.94 → 4.60 ms` and `1,512.05 → 8.21 ms`); deterministic RFC 8032 `signEnvelope` **23.10×** (`443.15 → 19.04 µs`, 100% byte-identical). Native verification requires an explicit contract decision on cofactorless vs cofactored Ed25519 (`CPS-05`) before shipping.
  - **Path 10 (Digger browser AX redaction, `10a`/`10b`):** **22.50×** (`10b`, 400 AX nodes / 128 secrets clean: `7.87 ms → 353.9 µs`), **21.15×** (`10a`, dirty), **16.27×** (`10a`, 8 secrets), **12.10×** (`10a`, URL checks) — preserving zero-punctuation cloud keys (`AIza`/`AKIA`/`gAAAA`/`GR1348941`) and marker-overlap safety.
  - **Path 04 (Noise `secureByteStream` small-write coalescing, `4a`):** **17.62×** on 1 MiB of 512 B writes OpenSSL↔OpenSSL (`26.13 ms → 1.60 ms`) and **6.36×** against a pure-JS web peer (`30.38 ms → 4.89 ms`); wire-compatible with unmodified `/2` peers.
  - **Path 07 (Chat Markdown ordinary workloads, `7a`/`7b`):** **17.39×** on 25-chunk streaming replies (`7b`, `7.01 ms → 404.6 µs`), **4.61×** on 40.7 KB replies (`7a`, `3.51 ms → 744.5 µs`), **4.34×** on 200 typical messages (`7a`, `1.54 ms → 356.4 µs`).
  - **Path 03 (Protocol codec & portable inflate, `3a`):** **8.28×** on `encodeSessionMessage`, **8.15×** on `decodeClientMessage`, **7.66×** on client `decodeApplianceMessage` (`jitless: true`, `3b`: **8.13×**), cutting per-op GC **15×–57×** and peak RSS up to 248 MiB, plus **3.41×** portable 111 KB inflate (`1.66×` on 512 KB).
  - **Path 02 (Home overview & Dutch localization, `2a`/`2b`/`2c`):** Verified under `NODE_ENV=production` that real Dutch boxes (`preferences.locale = 'nl-NL'`, 446 translated strings) add **+2.12 ms** (**42%** of E2E overview miss: `2.89 ms EN → 5.00 ms NL`). Compiled phrasebook + byte-bounded memo (`2b`) accelerates NL localization **7.31×** warm (`1.61 ms → 218.7 µs`), **3.17×** cold memo, and **1.49×** on 100%-miss rotated 24k strings (`2a`: **2.32×**); single-flight + cached `(outputJson, etag)` (`2c`) accelerates 8 concurrent misses **6.97×** (`45.39 → 6.60 ms`) and wire hits **5.48×** (`557.8 → 101.8 µs`).
- **Solid 1.9×–4.5× production-viable wins (4 paths):**
  - **Path 08 (Postgres unread & exact search, `8a`/`8s-a`):** **4.46×** (`8a`, 10-reader `personUnreadCounts`: `29.10 → 6.69 ms`, `+2.3%` LSN / `+5.9%` WAL bytes per reply, zero `sendMessage` latency regression), **2.53×** (`8a`, `unreadRootIds.behind`; `8b` **3.02×**), **2.03×** (`8s-a`, selective NL search `[PASS]`; selective EN **2.16×** with 4.3× fewer buffer hits; see Table E for `8s-a`'s broad-corpus regression).
  - **Path 11 (Digger file walk, path guard & grep pool, `11a`/`11b`):** **3.85×** on 1,000-file `grep` (`11b`, `209.7 → 51.67 ms`, cold first search `102.7 ms`; `11a` **2.20×**), **3.08×** on 1,000-file `glob` (`11a`, `35.33 → 13.70 ms`; `11b` **2.94×**), **2.47×** on `checkToolPath` (`11b`, `29.83 → 11.71 ms`) — keeping full per-entry ancestor symlink verification, `O_NOFOLLOW` + `fstat` (`nlink === 1`), and worker ReDoS isolation.
  - **Path 05 (Realtime event log & read cache, `5a`/`5b`):** **2.72×–3.09×** on 4–16 subscriber eviction/fan-out (`303.4 → 105.4 ms` at 16 subs) with flat power-of-two circular rings + fast UTF-8 byte counting, **1.29×** on async enrichment+erase, and `5b` raises mixed-trace cache hit rate from **18.8% → 34.0%** (**1.11×** trace speedup) while honoring global epochs.
  - **Path 01 (E2E Commit pipeline on PG17 `fsync=on`, `1a`/`1b`/`1c`):** Under `NODE_ENV=production` (noise floor `1.05×–1.10×`), every core durable optimization passes cleanly: `1a` accelerates `sendMessage` **1.33×** (`4.70 → 3.54 ms`, `walSync/commit 2.01 → 1.04`), single `runLogLines` **1.25×** (`3.08 → 2.47 ms`), and concurrent reader latency **1.55×** (`19.45 → 12.46 ms`); `1b` durable group commit accelerates 8 concurrent `run_log` writers **1.91×** (`23.14 → 12.34 ms`, `walSync/commit 1.00 → 0.13`, `337 → 601 commits/s`). Crucially, the 5-round 2×2 durability-vs-coalescing matrix (`1c`) proved that **durable `synchronous_commit=on` group commit + coalesced range `run.log` events reaches ~8.3× (`23.14 → 2.79 ms`, `2,623 commits/s`) WITHOUT sacrificing crash durability**, whereas turning `synchronous_commit=off` adds only 1.06×–1.24×!
- **Paths already near their real ceiling (honest neutral / non-wins):**
  - `decodeControl` (`0.98×–0.99×`, already uses a lean schema and native `TextDecoder`).
  - Bulk aligned Noise transfers (`0.94×–1.04×`, already OpenSSL-saturated locally and window/RTT-bound on WAN).
  - `redactSummarySecrets` on secret-heavy 200 KB transcripts (`1.00×–1.03×`, V8 native Irregexp already dominates).
  - `SQLiteIngestNormal` single-writer and 16-goroutine ingest (`0.91×–1.00×`, WAL + `NORMAL` is not fsync-bound).
  - `8b` last-two-authors tracker (wins `unreadRootIds.behind` **3.02×–3.59×**, but is slower than `8a` on 10-reader badge counts `13.68 ms` vs `6.69 ms` and adds trigger/mutation upkeep).

---

## 2. Methodology, Environments & Reproducibility

### Hardware & Run Provenance

Every number in this report comes verbatim from four canonical 5-round ABBA/BAAB JSON runs across two physical machines:

| Canonical Run | Paths Covered | Host / CPU / RAM | Runtime / DB | Git Base SHA | Timestamp (UTC) |
|---|---|---|---|---|---|
| `perf-beast-cpu.json` | `03, 04, 09, 10, 12` | Beast CI container (`AMD Ryzen Threadripper 9970X`, 32C/64T, 188.1 GiB) | Node `v24.22.2` | `8d9701eb16` | `2026-12-14T18:09:58Z` |
| `perf-beast-p05-v2.json` | `05` | Beast CI container (`AMD Ryzen Threadripper 9970X`, 32C/64T, 188.1 GiB) | Node `v24.22.2` | `297ad749ad` | `2026-12-14T18:53:26Z` |
| `perf-beast-p06-07-11-v2.json` | `06, 07, 11` | Beast CI container (`AMD Ryzen Threadripper 9970X`, 32C/64T, 188.1 GiB) | Node `v24.22.2` | `3c9af4fe08` | `2026-12-14T19:30:45Z` |
| `perf-dragon-pg-go-v2.json` | `01, 02, 08, 13` | Dragon (`AMD Ryzen 9 9950X3D`, 16C/32T, 186.4 GiB) | Node `v24.21.0`, Go `1.27.2`, Postgres `17.11` | `8390d8dd81` | `2026-12-14T19:29:36Z` |

Postgres 17.11 calibration on Dragon over Unix domain socket (`/var/run/postgresql`): `pg_test_fsync` measured **544 µs/op** (`fdatasync`, 1,838 ops/s) and **666 µs/op** (`fsync`, 1,502 ops/s).

### Measurement Discipline (Council-Hardened)
- **Bundling & runtime parity:** Every Node worker (`scripts/perf/paths/*.ts`) is bundled with `esbuild` targeting `node24` ESM and executed in fresh child processes with `NODE_ENV=production --expose-gc` (including `loadConfig({ NODE_ENV: 'production', ... })` inside all Postgres workers so runtime behavior matches production with zero `NODE_ENV=test` schema checks or `tsx` overhead). Client Zod benchmarks set `z.config({ jitless: true })` to match `apps/web/src/app/strictCsp.ts:7` and `apps/mobile/src/polyfills.ts:20`.
- **Statistical isolation & CI caveat:** 5 randomized palindromic ABBA/BAAB rounds (**10 fresh processes per variant**). Each round executes `baseline` twice to measure the empirical within-round A-vs-A noise floor (`95th` percentile across rounds, minimum `1.03×`). 95% confidence intervals are bootstrapped (`2,000` draws) over the 5 independent paired per-round process medians rather than autocorrelated within-process samples. **Coarseness note:** With `n = 5` paired rounds, the discrete paired-round bootstrap CI is bounded by the 5 observed round ratios (coarse precision); it is always interpreted alongside the empirical A-vs-A noise floor and physical counters (WAL syncs, buffer hits, allocations, GC per op).
- **Timer, GC, memory & anti-DCE:** Sync CPU paths use `measureSyncWorkload` (`process.hrtime.bigint()` + adaptive inner batching targeting `>= 1.5 ms/sample`). Cold first-call latency is recorded before warmup. `PerformanceObserver({ entryTypes: ['gc'] })` is drained across two `setImmediate` ticks and filtered to the timed window; because faster candidates execute more iterations inside the timed budget, GC is reported normalized per operation (`µs/op`) as well as total ms/ops. Process high-water RSS uses `process.resourceUsage().maxRSS`. Output checksums run outside the timed window.
- **Postgres 17 durability:** `scripts/perf/lib/pg-lease.ts` requires `PERF_DATABASE_URL`, refuses shared port `55432` and `DATABASE_URL` fallback, and asserts Postgres `>= 17` with `fsync=on`, `synchronous_commit=on`, `full_page_writes=on`, `track_wal_io_timing=on`, `shared_buffers=256MB`. `scripts/perf/with-isolated-pg.sh` requires a leased `PERF_DATABASE_URL` by default (refusing unmanaged Docker on shared hosts unless `--local-docker` is explicitly passed on a standalone workstation, where it binds a Unix socket inside a mode-`0700` temp root with no TCP port). Read paths warm every connection past Postgres's 5-execution generic-plan threshold and run both post-`VACUUM ANALYZE` and after fresh writes (`.fresh`).

### Exact Reproduction Commands

```sh
# 1. Unit equivalence & security suites (10 files, 68 tests — no Postgres required)
pnpm exec vitest run --config scripts/perf/vitest.config.ts

# 2. Postgres 17 integration equivalence suites (3 files, 22 tests — Unix socket, fsync=on)
#    On managed hosts supply PERF_DATABASE_URL from a leased disposable PG17; on a standalone workstation add --local-docker
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec vitest run --config scripts/perf/vitest.int.config.ts

# 3. Go hosts equivalence (-race) & benchmarks
cd hosts && go test -race -count=1 ./internal/rules ./internal/hub
cd hosts && go test -run=^$ -bench=^BenchmarkPerf -benchmem -benchtime=500ms -count=5 ./internal/rules ./internal/hub

# 4. Full 5-round ABBA benchmark suite (all 13 paths)
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/run.ts --rounds 5 --out /tmp/whombat-perf-results.json

# 5. Fast smoke check (2 rounds, --quick) on specific CPU paths
pnpm exec tsx scripts/perf/run.ts --path 03,07,09 --rounds 2 --quick --skip-pg --skip-go

# 6. Automated 13-path coverage & correctness check (what .github/workflows/critical-path-speedups.yml runs)
PERF_DATABASE_URL="postgres://whombat@/whombat?host=/path/to/pgsock" \
  pnpm exec tsx scripts/perf/check-coverage.ts --json /tmp/critical-path-coverage.json --rounds 1
```

---

## 3. Master Results Tables

### Table A — Production-Viable Ordinary Workloads (All 13 Critical Paths)

All Node rows are 5-round ABBA/BAAB medians (`10` fresh processes per variant). Status `PASS` means the 95% CI lower bound strictly exceeds the empirical A-vs-A noise floor.

| Path | Workload | Winner | Baseline Med (p95) | Candidate Med (p95) | Speedup [95% CI] | Noise Floor | Status | Key Side-Effect / Cost |
|---|---|---|---:|---:|---:|---:|---|---|
| **01** | `sendMessage` (PG17 `fsync=on`) | `1a` | 4.70 ms (8.00 ms) | 3.54 ms (6.15 ms) | **1.33×** [1.26, 1.37] | 1.05× | PASS | `walSync/commit` **2.01 → 1.04** (in-tx index) |
| **01** | `runLogLines` (single writer) | `1a` | 3.08 ms (5.13 ms) | 2.47 ms (3.51 ms) | **1.25×** [1.20, 1.30] | 1.10× | PASS | Native cached Ed25519 + lean tx; `1b` **1.15×** |
| **01** | `concurrent8RunLog` (durable) | `1b` | 23.14 ms (28.12 ms) | 12.34 ms (18.38 ms) | **1.91×** [1.75, 1.99] | 1.05× | PASS | `walSync/commit` **1.00 → 0.13**; `337 → 601 commits/s` |
| **01** | `mixed8Readers` (10-conn pool) | `1a` | 19.45 ms (24.78 ms) | 12.46 ms (17.53 ms) | **1.55×** [1.47, 1.62] | 1.06× | PASS | In-process FIFO frees 7 pool conns; `1b` **1.49×** |
| **02** | `localize.overviewTree.nl` (warm) | `2b` | 1.61 ms (1.91 ms) | 218.7 µs (246.8 µs) | **7.31×** [7.24, 7.59] | 1.03× | PASS | 2 MiB cap + `clearOnErase()`; cold memo **3.17×** |
| **02** | `localize.rotated24k.nl` (>cache) | `2a` | 410.2 µs (484.7 µs) | 176.0 µs (219.6 µs) | **2.32×** [2.31, 2.36] | 1.03× | PASS | Zero memo; `2b` is **1.49×** on 100% miss |
| **02** | `wire.concurrent8.miss` | `2c` | 45.39 ms (51.67 ms) | 6.60 ms (9.60 ms) | **6.97×** [5.33, 7.29] | 1.04× | PASS | Single-flight + cached `(outputJson, etag)` |
| **02** | `wire.hit` (per-req `id` splice) | `2c` | 557.8 µs (691.7 µs) | 101.8 µs (138.6 µs) | **5.48×** [4.76, 5.59] | 1.03× | PASS | Per-req `reqId` & deflate allowlist preserved; `notModified` **0.77×** |
| **03** | `encodeSessionMessage` (26.4 KB) | `3a` | 670.5 µs (1.04 ms) | 80.7 µs (127.6 µs) | **8.28×** [6.79, 8.65] | 1.32× | PASS | Per-op GC `11.76 → 0.80 µs/op` (**14.7×**); maxRSS `-116 MiB` |
| **03** | `decodeClientMessage` | `3a` | 835.7 µs (1.30 ms) | 100.3 µs (119.7 µs) | **8.15×** [7.93, 8.85] | 1.19× | PASS | Per-op GC `48.17 → 0.85 µs/op` (**56.7×**); maxRSS `-248 MiB` |
| **03** | `decodeApplianceMessage` (`jitless`) | `3a` | 846.8 µs (1.64 ms) | 105.1 µs (151.7 µs) | **7.66×** [7.59, 8.30] | 1.09× | PASS | Per-op GC `48.44 → 0.92 µs/op` (**52.7×**); `3b` **8.13×** |
| **03** | `decodeControl` (`jitless`) | `3a` | 77.4 µs (90.4 µs) | 80.6 µs (88.5 µs) | **0.98×** [0.96, 1.02] | 1.05× | NOISE | Production lean decoder already optimal (`3b` **0.99×**) |
| **03** | `inflate 111000` (portable client) | `3a` | 25.29 ms (36.33 ms) | 7.56 ms (19.38 ms) | **3.41×** [2.73, 3.74] | 1.10× | PASS | Adaptive `fflate` slice; zero silent truncation |
| **03** | `inflate 524288` (portable client) | `3a` | 130.3 ms (152.5 ms) | 79.16 ms (97.27 ms) | **1.66×** [1.46, 1.77] | 1.12× | PASS | Per-op GC `11.57 → 6.55 ms/op`; maxRSS `-112 MiB` |
| **04** | `OpenSSL→OpenSSL 1 MiB (512 B)` | `4a` | 26.13 ms (34.48 ms) | 1.60 ms (4.38 ms) | **17.62×** [13.03, 18.51] | 1.32× | PASS | Coalescing in `secureByteStream`; stock `/2` interop |
| **04** | `OpenSSL→PureJS 1 MiB (512 B)` | `4a` | 30.38 ms (44.35 ms) | 4.89 ms (7.49 ms) | **6.36×** [5.95, 7.48] | 1.30× | PASS | Real box→web peer bottleneck measured |
| **04** | `OpenSSL→OpenSSL 8 MiB (65514 B)` | `4a` | 9.45 ms (12.03 ms) | 9.80 ms (12.00 ms) | **0.94×** [0.93, 1.08] | 1.18× | NOISE | Bulk records already OpenSSL-saturated |
| **05** | `fill 25k evict 5k × 16 subs` | `5a` | 303.4 ms (359.2 ms) | 105.4 ms (122.8 ms) | **2.89×** [2.62, 2.98] | 1.26× | PASS | Flat circular ring + fast UTF-8 bytes; 4 subs **3.09×**, 8 subs **2.72×** |
| **05** | `async enrichment and erase` | `5a` | 1.10 ms (1.96 ms) | 845.6 µs (1.61 ms) | **1.29×** [1.25, 1.39] | 1.17× | PASS | Grouped same-viewer fills + strict post-await erase |
| **05** | `mixed read trace` (ReadMemoCache) | `5b` | 2.45 ms (3.83 ms) | 2.19 ms (3.35 ms) | **1.11×** [1.08, 1.13] | 1.08× | PASS | Hit rate **18.8% → 34.0%**; global epoch verified |
| **06** | `signEnvelope` (Ed25519 + JCS) | `6b` | 443.2 µs (524.7 µs) | 19.04 µs (24.23 µs) | **23.10×** [22.87, 23.28] | 1.03× | PASS | 100% byte-identical RFC 8032 signatures (`6a` **23.03×**) |
| **06** | `verifyChain 1000` (prod batch) | `6b` | 760.6 ms (780.8 ms) | 16.71 ms (18.37 ms) | **45.72×** [44.42, 46.54] | 1.03× | PASS | Measured EL delay p99 **`764.94 → 4.60 ms`**; cold pool `36.9 ms` |
| **06** | `verifyChain 2000` (export) | `6b` | 1,508.9 ms (1,538.4 ms) | 33.09 ms (36.23 ms) | **45.47×** [44.79, 46.82] | 1.03× | PASS | Measured EL delay p99 **`1,512.05 → 8.21 ms`**; `6a` 1-thread **14.18×** |
| **07** | `typical_200_msgs` (17,687 B) | `7a` | 1.54 ms (1.85 ms) | 356.4 µs (488.6 µs) | **4.34×** [4.06, 4.36] | 1.06× | PASS | Eliminates triple-parse & regex churn; per-op GC `39.5 → 13.9 µs` |
| **07** | `large_reply` (40,742 B) | `7a` | 3.51 ms (4.88 ms) | 744.5 µs (1.04 ms) | **4.61×** [4.55, 4.82] | 1.06× | PASS | Within 48k cap; `7b` **4.60×**; maxRSS `193 → 102 MiB` |
| **07** | `streaming_25_chunks` (20,000 B) | `7b` | 7.01 ms (7.44 ms) | 404.6 µs (577.9 µs) | **17.39×** [17.06, 17.62] | 1.03× | PASS | Watermark-guarded incremental rollback (HTML/SVG safe) |
| **08** | `unread.personCounts10` (10 readers) | `8a` | 29.10 ms (50.10 ms) | 6.69 ms (10.54 ms) | **4.46×** [3.61, 5.41] | 1.31× | PASS | 1 set-based query; `+2.3%` LSN / `+5.9%` WAL B/reply; `.fresh` **3.94×** |
| **08** | `unread.rootIds.behind` | `8a`/`8b` | 3.77 ms (6.43 ms) | 1.52 / 1.21 ms | **2.53× / 3.02×** | 1.30× | PASS | Shared buffer hits `5,923 → 1,054 (8a) / 783 (8b)` |
| **08** | `search.nl-selective` | `8s-a` | 4.25 ms (7.28 ms) | 2.04 ms (3.21 ms) | **2.03×** [1.69, 2.86] | 1.49× | PASS | Buffer hits `1,111 → 126`; `.fresh` **1.92×** `[PASS]` |
| **08** | `search.en-selective` (~3% match) | `8s-a` | 4.07 ms (7.13 ms) | 1.93 ms (3.16 ms) | **2.16×** [1.50, 2.76] | 1.57× | NOISE* | Buffer hits `1,284 → 299`; SQL exec `2.14 → 0.93 ms` |
| **09** | `P=32` miss (small policy) | `9b` | 253.8 ns (288.1 ns) | 70.1 ns (151.3 ns) | **3.60×** [3.49, 3.64] | 1.12× | PASS | `P=32` range **1.64×–5.30×** (refresh p95 `0.75×`, see Table D) |
| **09** | `P=200` miss (medium policy) | `9b` | 1.33 µs (1.45 µs) | 69.1 ns (79.0 ns) | **19.07×** [18.82, 19.67] | 1.05× | PASS | `P=200` range **2.43×–23.22×** (late **23.22×**, mid **14.26×**) |
| **09** | `P=1025` / `P=4096` miss | `9b` | 486.8 µs / 1.94 ms | 69.4 / 71.1 ns | **7,041× / 27,438×** | 1.03–1.05× | PASS | `9a` simple fix alone gets **968×–1,207×**; `9b` refresh **367×** |
| **10** | `ax_400_nodes_128_secrets_clean` | `10b` | 7.87 ms (8.19 ms) | 353.9 µs (386.2 µs) | **22.50×** [21.96, 22.83] | 1.03× | PASS | Zero-concat prefix-AC trigger; 8 secrets `10a` **16.27×** |
| **10** | `ax_400_nodes_128_secrets_dirty` | `10a` | 8.27 ms (8.72 ms) | 393.2 µs (429.6 µs) | **21.15×** [20.56, 21.65] | 1.03× | PASS | Marker-overlap & zero-punct keys preserved (`10b` **21.13×**) |
| **10** | `url_check_100_urls_128_secrets` | `10a` | 237.5 µs (245.9 µs) | 19.8 µs (21.5 µs) | **12.10×** [11.85, 12.34] | 1.03× | PASS | Keeps `blockInUrls` & `<6` char boundary |
| **10** | `summary_redact_200kb` (dirty) | `10b` | 1.11 ms (1.33 ms) | 1.07 ms (1.34 ms) | **1.03×** [1.00, 1.07] | 1.03× | NOISE | V8 native Irregexp already dominates |
| **11** | `glob_1000_files` (full ancestor guard) | `11a` | 35.33 ms (45.60 ms) | 13.70 ms (18.38 ms) | **3.08×** [2.14, 3.19] | 1.30× | PASS | Compiled `PathGuardPolicy` + full per-entry ancestor check (`11b` **2.94×**) |
| **11** | `grep_1000_files` (full ancestor guard) | `11b` | 209.7 ms (265.8 ms) | 51.67 ms (86.67 ms) | **3.85×** [3.11, 4.36] | 1.17× | PASS | Single-fd `O_NOFOLLOW`+`fstat` + 4 workers (cold `102.7 ms`; `11a` **2.20×**) |
| **11** | `check_tool_path_200_files` | `11b` | 29.83 ms (32.94 ms) | 11.71 ms (14.51 ms) | **2.47×** [2.17, 2.95] | 1.10× | PASS | Full `nlink===1`, symlink hops, `.env` NFC (`11a` **2.46×**) |
| **12** | `inbox_rows_200` (NL, **V8/Web**) | `12b` | 20.82 ms (24.74 ms) | 226.0 µs (310.8 µs) | **92.95×** [90.43, 95.14] | 1.03× | PASS | Deep-frozen `clientTree` + DST-safe 7-day buckets (`12a` **92.60×**) |
| **12** | `merge_log_lines_500_cap` (**V8**) | `12b` | 10.29 µs (12.95 µs) | 860.2 ns (1.42 µs) | **12.26×** [11.54, 13.08] | 1.16× | PASS | Pure immutable; preserves no-op ref & dupes |
| **12** | `saved_reads_warm_1query_save` | `12b` | 260.7 µs (291.1 µs) | 107.6 µs (317.1 µs) | **2.42×** [2.41, 2.45] | 1.03× | PASS* | **Caveat:** p95 regresses **0.92×** & GC doubles (`8.8 → 18.7 µs/op`); cold **0.92×** |
| **13** | Go `EqualParam` (`rules`) | `13a` | 647.9 ns | 105.6 ns | **6.14×** (n=5) | Go bench | PASS | `160 B / 10 allocs → 0 B / 0 allocs`; `-0.0` exact |
| **13** | Go `Allocation` (`rules`) | `13a` | 1,204.0 ns | 230.2 ns | **5.23×** (n=5) | Go bench | PASS | `7,504 B / 7 allocs → 0 B / 0 allocs` (zero-alloc guest iter) |
| **13** | Go `Evaluate` (`rules`, full engine) | `13a` | 3,038.0 ns | 1,929.0 ns | **1.57×** (n=5) | Go bench | PASS | Full `allocationFast` + `evaluateScopedFast`: `8,703 B / 40 → 1,186 B / 33` |
| **13** | Go `ParentsUnchanged` (`hub`, 2 clones) | `13a` | 43,234 ns | 142.8 ns | **302.8×** (n=5) | Go bench | PASS | Distinct cloned reports (no ptr shortcut); `97.6 KB / 223 → 0 B / 0 allocs` |
| **13** | Go `SQLiteIngestFull` (16 goroutines) | `13b` | 136.71 ms | 22.37 ms | **6.11×** (n=5) | Go bench | PASS | Real disk `FULL` group commit (`3,777 → 1,892 allocs`); `NORMAL` **0.91×** |

*\*Notes:* On Path 08 `search.en-selective`, Dragon host background jitter widened the A-vs-A noise floor to `1.57×` while the CI lower bound was `1.50×`, even though Postgres `EXPLAIN (ANALYZE, BUFFERS)` deterministically cut buffer hits `1,284 → 299` (**4.3×**) and SQL execution `2.14 → 0.93 ms` (same plan won `search.nl-selective` `[PASS]` both before and after fresh writes). On Path 12 `saved_reads_warm_1query_save`, median improves `2.42×` but p95 and per-op GC regress (see Table D).

---

### Table B — Non-Durable, Approximate & Platform-Bound Ceiling Probes (Not Drop-In Defaults)

| Path | Probe | Baseline Med | Probe Med (p95) | Speedup [95% CI] | What Guarantee or Platform Constraint Changes |
|---|---|---:|---:|---:|---|
| **01** | `1c` 2×2 Cell 1: `sync=on`, per-call (`n=10` procs) | 23.14 ms | 12.25 ms (18.24 ms) | **~1.89×** (`599 commits/s`) | Fully durable (`walSync=0.127/commit`, `1,735 B WAL/commit`) |
| **01** | `1c` 2×2 Cell 2: **`sync=on`, coalesced range** (`n=10`) | 23.14 ms | **2.79 ms** (4.43 ms) | **~8.29×** (`2,623 commits/s`) | **Fully durable (`fsync=on`)**, changes audit granularity from 1 event/call to 1 range event/batch (`533 B WAL/commit`) |
| **01** | `1c` 2×2 Cell 3: `sync=off`, per-call (`n=10`) | 23.14 ms | 11.51 ms (17.48 ms) | **~2.01×** (`638 commits/s`) | Non-durable (loses ~600 ms on crash) — proves async WAL alone barely moves per-call latency |
| **01** | `1c` 2×2 Cell 4: `sync=off`, coalesced range (`1c` ABBA / cell) | 23.14 ms | **2.19 / 2.25 ms** (3.90 / 3.57 ms) | **10.19×** [9.98, 11.23] (`3,238 commits/s`) | Non-durable + coalesced range (`walSync=0.002/commit`) |
| **03** | `3b` Node `zlib.inflateRawSync({ maxOutputLength })` | 25.29 / 130.3 / 15.23 ms | 83.2 / 522.8 / 51.5 µs | **304.7× / 252.7× / 301.8×** | **Node-only** (cannot run in browser or mobile Hermes, where `inflateRawLimited` lives) |
| **08** | `8s-c` In-process inverted/bitset search (`en-selective`) | 4.07 ms | 532.1 µs (926.7 µs) | **7.94×** [6.67, 11.00] | **0 permission leaks**, exact counts (`8/8`), but BM25 top-20 `overlapAtK` vs Postgres `ts_rank` is **0%–100%** (`0%` `en-broad`, `10%` `page2`, `25%` `en-selective`, `80%` `nl-selective`), `+31.8 MiB` RSS (`4.5 MiB` index, `269 ms` build), no incremental sync, offset pagination |
| **08** | `8s-c` In-process inverted/bitset search (`en-broad`) | 24.68 ms | 759.8 µs (1.20 ms) | **32.70×** [29.03, 35.30] | Same parity caveat (`0%` top-20 overlap with `ts_rank`); `.fresh` reaches **34.12×** (`23.80 → 0.72 ms`) |

---

### Table C — WAN Flow-Control Ceilings (Path 04) & Platform Caveats (Path 12)

Real Noise transport throughput over the relay is bounded by the receiver credit window (`4 MiB` web/server, `2 MiB` mobile, ramping from `256 KiB` initial credit) divided by RTT, plus 64 B per-record credit overhead:

| Receive Window | 1 ms LAN RTT | 25 ms Regional RTT | 100 ms WAN RTT | Local OpenSSL Bulk Ceiling | Local OpenSSL→PureJS Web Ceiling |
|---|---:|---:|---:|---:|---:|
| 256 KiB (initial ramp) | 187 MiB/s | 7.5 MiB/s | 1.9 MiB/s | ~845 MiB/s (`8 MiB / 9.45 ms`) | ~220 MiB/s (`4 MiB / 18.17 ms`) |
| **2 MiB (mobile prod)** | 1,937 MiB/s | 77.5 MiB/s | **19.4 MiB/s** | CPU-unbounded on WAN | Mobile uses native AEAD / Hermes |
| **4 MiB (web & server prod)** | 3,936 MiB/s | 157.4 MiB/s | **39.4 MiB/s** | CPU-unbounded on WAN | Pure-JS web decrypt caps LAN at ~220 MiB/s |

**Path 12 platform boundary:** All Path 12 numbers (`inbox_rows_200` **92.95×**, `merge_log_lines_500_cap` **12.26×**, `saved_reads_warm_1query_save` **2.42×**) were measured on **Node 24 V8** (representative of desktop web) and **must not be extrapolated to mobile Hermes** without on-device profiling.

---

### Table D — Disclosed Regressions & Honest Trade-Offs

Every measured regression across all 13 paths is reported explicitly here so adoption decisions account for downside cases:

| Path | Variant & Workload | Baseline | Candidate | Ratio | Root Cause / Adoption Takeaway |
|---|---|---:|---:|---:|---|
| **02** | `2c` `wire.notModified` | 2.50 µs (p95 3.29 µs) | 3.21 µs (p95 6.77 µs) | **0.77×** (p95 `0.49×`) | Extra single-flight/envelope lookup adds `~0.7 µs` on 304 checks; negligible next to 5.5×–7.0× hit/miss wins. |
| **05** | `5a` `replay since 5000` | 379.1 µs (p95 513.1 µs) | 437.9 µs (p95 694.6 µs) | **0.87×** (p95 `0.74×`) | Power-of-two ring mask walk (`(head+i)&mask`) adds `~59 µs` vs flat array slice on 25k-item full replay (`replay since 29900` is at parity `0.97×`). |
| **08** | `8a` `unread.threads.chat` / `.fresh` | 1.08 / 1.05 ms | 1.15 / 1.18 ms | **0.97× / 0.83×** `[NOISE]` | Small single-DM chat query gets no benefit from materialized CTE setup; keep simple path for 1-conv DM. |
| **08** | `8s-a` `search.en-broad` / `nl-broad` | 24.68 / 24.10 ms | 31.07 / 28.99 ms | **0.80× / 0.83×** `[NOISE]` | `WITH hits AS MATERIALIZED` materializes all 23,292–23,406 rows on 100%-corpus queries (`+6–7 ms` median, though p95 improved `44.6 → 34.8 ms`). Ship partial `messages_unsearchable_idx` + parallel preamble unconditionally; gate CTE materialization or avoid `MATERIALIZED` hint for broad terms. |
| **08** | `8b` `unread.personCounts10` & `threads.behind` | 29.10 / 3.80 ms | 13.68 / 3.70 ms | `8a` wins `6.69 / 2.71 ms` | Without `8a`'s mentions index, `8b` hits `27,530` buffers on 10-reader counts (`8a`: `6,048`) and adds write upkeep. |
| **09** | `9a` early matches (`P=32..4096`) | 171.5–188.5 ns | 197.0–217.0 ns | **0.82×–0.93×** | `9a` linear range scan after set lookup; completely eliminated by `9b` (**2.55×–2.86×** on early matches). |
| **09** | `9b` `P=0 refresh` & `P=32 refresh` p95 | 1.99 µs / p95 6.97 µs | 2.76 µs / p95 9.23 µs | **0.79×** / p95 **0.75×** | Wrapper allocation on empty 0-rule refresh (`9a` `0.69×`) and slightly higher GC on `P=32 refresh` tail (`1.64×` median win; wins both med and p95 from `P=200` up). |
| **12** | `12b` `saved_reads_cold_save` | 239.4 µs (p95 281.1 µs) | 261.8 µs (p95 367.9 µs) | **0.92×** (p95 `0.76×`) | Initial `WeakMap` population overhead on cold persist. |
| **12** | `12b` `saved_reads_warm_1query_save` (tail & GC) | p95 291.1 µs, GC 8.82 µs/op | p95 317.1 µs, GC 18.71 µs/op | p95 **0.92×**, GC **2.12× worse** | Median improves **2.42×** (`260.7 → 107.6 µs`), but caching serialized per-query JSON strings elevates GC pressure (`86.5 → 318.1 ms` across 17k vs 9.8k ops) and slightly worsens p95 tail; evaluate debounced/idle persist before adopting. |
| **13** | `13b` `SQLiteIngestNormalGroupCommit16` | 3.67 ms | 4.06 ms | **0.91×** | Channel handoff overhead outweighs batching when `PRAGMA synchronous=NORMAL` is not fsync-bound (whereas `FULL` wins **6.11×**). |
| **13** | `13b` `SQLiteIngestFullChunked` (tail spread) | med 2.83 ms `[2.22..2.92]` | med 2.80 ms `[2.70..5.90]` | **1.01×** med (2/5 runs 2× slower) | Single-writer `FULL` chunking halves allocs (`231 → 119`) but offers no latency gain and hit 5.4–5.9 ms WAL checkpoint stalls on 2 of 5 runs. |

---

## 4. Per-Path Bottleneck Analysis, Rejected Approaches & Limits

### Path 01 — E2E Commit Pipeline (`scripts/perf/prototypes/01-commit-pipeline.ts`)
- **Stage breakdown (Unix-socket PG17.11, `NODE_ENV=production`):** RTT = `14.0 µs`, read-only tx = `34.5 µs`, single-row durable commit = `513.8 µs` (`walSyncTime = 525.9 µs`), Noble Ed25519 sign = `407.4 µs` vs native OpenSSL = `21.2 µs` (**19.2×**). Baseline `sendMessage` performs **2.01 WAL syncs/commit** (`1.01 ms` WAL sync time) because `indexMessage` runs in an awaited post-commit `after` hook.
- **What won:** `1a` removes the second WAL flush (`walSync 2.01 → 1.04`) by running `indexMessage` inside the transaction on `tx` under a savepoint (preserving read-your-writes search and error swallowing), caches PKCS#8 `KeyObject` keyed by `principalId\0secretKeyEnc`, and serializes burrow commits in an in-process FIFO before acquiring a pool connection — passing cleanly on `sendMessage` (**1.33×**), `runLogLines` (**1.25×**), `concurrent8RunLog` (**1.19×**), and `mixed8Readers` (**1.55×**, `19.45 → 12.46 ms`). `1b` leader/follower group commit packs 8 concurrent `run_log` commits under 1 advisory lock and 1 WAL flush (`walSync 1.00 → 0.13`, `mean batch = 8`), reaching **1.91×** (`23.14 → 12.34 ms`, `337 → 601 commits/s`) and **1.35×** on `mixed8WritersAndReaders`, while re-entering `underBurrowLock` and checking `this.services.maintenance.writesHeld` inside both the batch loop and `takeCoalesced` so backups never race or deadlock.
- **Major architectural finding (5-round 2×2 matrix):** Under `synchronous_commit=on` (`fsync=on`), coalescing 8 concurrent `run_log` appends into one signed range audit event delivers **2.79 ms** wave median (**2,623 commits/s, ~8.3× vs baseline**, `533 B WAL/commit`) — proving audit-row volume and per-call SQL, not `fdatasync`, dominate once group commit is active. Turning `synchronous_commit=off` adds only `1.06×` per-call (`12.25 → 11.51 ms`) or `1.24×` coalesced (`2.79 → 2.25 ms`).
- **Rejected:** Cross-transaction chain-head cache (fork risk for 1 tiny probe saved), combining advisory lock + reads in one statement (stale snapshot under `READ COMMITTED`), arbitrary-command group commit with a 5 ms timer (adds single-writer latency and risks subxact overflow past 64).
- **Limit:** Under strict per-call audit events + `fsync=on`, durable single-burrow throughput is bounded near ~600 commits/s (~1.9× baseline) by per-command SQL inside the serialized burrow lock.

### Path 02 — E2E Home Overview & Phrase Localization (`scripts/perf/prototypes/02-home-overview.ts`)
- **Verified baseline fix (`NODE_ENV=production`):** Setting the oldest account's `preferences.locale = 'nl-NL'` (clearing the per-DB locale cache) confirmed **446 real Dutch strings** in a lived-in `homeOverview` response (`50,178 B` JSON, 40 connections, 40 approvals, 60 needs-you items): `overview.en.miss = 2.89 ms` (p95 `5.20 ms`) vs `overview.nl.miss = 5.00 ms` (p95 `6.46 ms`) — a **+2.12 ms / 42% NL localization tax**.
- **What won:** `2a` compiled first-character + literal-guard phrasebook index delivers **1.87×–2.32×** with zero memo (including **2.32×** on >24,000 rotated unique strings). `2b` adds a 2 MiB byte-bounded, ≤256-char LRU with `clearOnErase()` for GDPR compliance: **7.31×** warm overview (`1.61 ms → 218.7 µs`), **3.17×** cold memo, **6.59×** lived repeat, and **1.49×** on 100%-miss rotated 24k strings. `2c` single-flight + cached `(outputJson, etag)` (splicing fresh per-request `reqId` and keeping per-request allowlisted deflate) delivers **6.97×** on 8 concurrent misses (`45.39 → 6.60 ms`) and **5.48×** on wire hits (`557.8 → 101.8 µs`, per-op GC `8.33 → 0.00 µs/op`).
- **Regressions:** `2c` adds `+0.7 µs` on `wire.notModified` (`2.50 → 3.21 µs`, **0.77×**) and shows `1.09× [NOISE]` on a single uncontended miss (DB reads dominate).
- **Rejected:** Caching pre-deflated `ResultMessage` bytes across requests (wire-invalid because `reqId` is inside the deflated JSON), unbounded per-locale entry-count memo (memory leak + GDPR retention risk), tree-level memo ignoring `keep`/`max`.

### Path 03 — Protocol Codec & Bounded Wire Inflation (`scripts/perf/prototypes/03-protocol-codec.ts`)
- **What won:** Hand-written strict `JsonValue` + session frame codecs (`3a`) accelerate `encodeSessionMessage` **8.28×** (per-op GC `11.76 → 0.80 µs/op`, **14.7×**; maxRSS `-116 MiB`), `decodeClientMessage` **8.15×** (per-op GC `48.17 → 0.85 µs/op`, **56.7×**; maxRSS `-248 MiB`), and client `decodeApplianceMessage` (`jitless: true`) **7.66×** (`3b`: **8.13×**; per-op GC `48.44 → 0.92 µs/op`, **52.7×**) while preserving exact original-object encoding, Zod's `__proto__` drop, `NaN`/`Infinity`/`Date` rejection, and BOM/offset parity. Portable adaptive-slice streaming `fflate.Inflate` (`min(4096, max(128, floor((maxBytes - outBytes) / 1032)))`) accelerates client-safe 111 KB inflation **3.41×** (`25.29 → 7.56 ms`) and 512 KB **1.66×** (`130.3 → 79.16 ms`) without silent truncation on overflow. Node-only `zlib.inflateRawSync({ maxOutputLength })` (`3b`) reaches **252.7×–304.7×** on server/Node callers.
- **Regressions / limits:** `decodeControl` (`jitless: true`) is **0.98×–0.99× [NOISE]** — production's lean decoder is already optimal. Portable `3a` on the small 64 KiB boundary (`inflate 65536`) is **0.95× [NOISE]** because the zip-bomb safety ratio (`remaining / 1032`) clamps the slice near 128 B. `compressControlPayload` (`262143..262145` & incompressible) stays at `0.99×–1.02× [NOISE]`.
- **Rejected:** `fflate.inflateSync(buf, { out })` with fixed `maxBytes` buffer (empirically verified silent truncation of 17-byte payload to 16 bytes without throwing), `FrameDecoder` zero-copy ring rewrite (already O(N), risks aliasing Path 4 buffers).

### Path 04 — Noise Transport Data Plane (`scripts/perf/prototypes/04-noise-transport.ts`)
- **What won:** `4a` coalescing queued small writes strictly inside `secureByteStream` (up to `maxMessageBytes = 65,514 B`, respecting `drained()` credits, never altering `SecureConnection` message boundaries or reusing async ciphertext/decrypt slabs) delivers **17.62×** on 1 MiB of 512 B writes OpenSSL↔OpenSSL (`26.13 → 1.60 ms`, reducing frames `2,048 → 17`, per-op GC `950.7 → 119.1 µs/op`) and **6.36×** against a pure-JS web peer (`30.38 → 4.89 ms`). `4b` packed independent DATA records (keeping `SecureConnection` message boundaries and `RECORD_CLOSE` strictly final) delivers **8.27×** OpenSSL↔OpenSSL and **4.54×** OpenSSL→PureJS. Both interop bidirectionally with unmodified stock `Session`.
- **Limits:** Bulk aligned transfers (8 MiB at 65,514 B) are **0.94×–1.04× [NOISE]** — local crypto is already saturated at ~845 MiB/s (OpenSSL) and ~220 MiB/s (Pure-JS web decrypt), and WAN transfers are capped at **39.4 MiB/s** (4 MiB window / 100 ms RTT) and **19.4 MiB/s** (2 MiB mobile window).
- **Rejected:** AES-GCM `/3` (protocol major break, slower in JS on phones, timing risk), `@chainsafe/as-chacha20poly1305` (regression under 1,200 B), reusable ciphertext/decrypt slabs (silent wire corruption under async `socket.write` and `Uint8ArrayList` retention).

### Path 05 — Realtime Event Log & Read Cache (`scripts/perf/prototypes/05-realtime-event-log.ts`)
- **Iteration & what won:** Replacing `byTopic.shift()` + `JSON.stringify` `estimateBytes` initially used a `Map`-backed 256-entry chunk ring (`2.84×–3.07×` fan-out, but `0.72×–0.79×` replay regression). Iterating to a **flat power-of-two circular ring** (`buf[(head + i) & mask]`) + single-pass UTF-8 string byte counter improved `async enrichment and erase` from `1.05× [NOISE]` → **`1.29× [PASS]`**, recovered `replay since 29900` from `0.72×` → **`0.97×`** (parity), improved `replay since 5000` to `0.87×`, and delivered **`3.09×` (4 subs) / `2.72×` (8 subs) / `2.89×` (16 subs)** (`303.4 → 105.4 ms`, cutting per-op GC `37.79 → 4.83 ms/op`, **7.8×**)! In `5b`, sound topic dependency vectors with global epoch invalidation on zero-frame `bumpRevision()`, `control()`, and `erase()` raised mixed-trace cache hits from **18.8% → 34.0%** (**1.11× [PASS]**).
- **Regressions:** `replay since 5000` (`379.1 → 437.9 µs`, **0.87×**, p95 `0.74×`) incurs a small modular-index mask cost over a flat array slice.
- **Rejected:** Sharing encoded bytes across different viewers (leaks personalization/member rewording), exempting `home.overview` from `run.log`/`run.updated` (would serve stale `Working on` activity), synchronous shortcut overtaking `sub.pending > 0`.

### Path 06 — Audit Crypto Chain (`scripts/perf/prototypes/06-audit-crypto.ts`)
- **What won:** `6a` (static pre-sorted `ENVELOPE_KEYS` JCS + cached OpenSSL `KeyObject` signing + strict OpenSSL verify with lowercase hex regex, cached O(1) 8-point small-order table, canonical `y < p` + `x=0, sign=1` rejection, `S < L`) achieves **1.67×** JCS (`2.42 → 1.45 µs`), **23.03×** `signEnvelope` (`443.2 → 19.05 µs`), and **14.36× / 14.18×** single-threaded verification (`760.6 → 52.83 ms` for 1k; `1,508.9 → 106.32 ms` for 2k). `6b` adds a warm 4-worker `worker_threads` pool using a single transferable `ArrayBuffer` (128 KB / 256 KB), reaching **45.72× / 45.47×** (`16.71 ms` / `33.09 ms`) and dropping **directly measured** main-thread event-loop delay p99 from **`764.94 → 4.60 ms`** (1k, **166.4×**) and **`1,512.05 → 8.21 ms`** (2k, **184.2×**), with a one-time cold pool spawn of `36.9 ms` (`+10.6–11.5 MiB` worker RSS).
- **Cryptographic parity limit (CPS-05):** Empirically confirmed that `@noble/curves` uses cofactored verification while OpenSSL 3 and Go `ed25519strict` use cofactorless verification. OpenSSL 3 strictly rejects non-identity small-order `R` and mixed-order `A` with odd `k` (and some OpenSSL builds also reject identity `R`) that Noble currently accepts. Deterministic RFC 8032 signing is 100% byte-identical and safe to adopt immediately; native verification requires an explicit contract decision + vector first.

### Path 07 — Chat Markdown, FoldLead & Emoji Pipeline (`scripts/perf/prototypes/07-chat-markdown.ts`)
- **What won:** `7a` replaces repeated block-lookahead parsing (`interrupts()` table reuse, single-parse `foldLead`), uses linear O(N) HTML/SVG preamble scanners, precompiles `splitEmoji` with a whole-string pure-ASCII fast path (preserving keycap emoji `1️⃣`/`#️⃣`/`*️⃣`), and linearizes inline emphasis scanning while preserving `\v`/`\f` blank-line parity and `\u2028`/`\u2029` line-mode parity: **4.34×** on 200 typical messages (`1.54 ms → 356.4 µs`), **4.61×** on 40.7 KB replies (`3.51 ms → 744.5 µs`, maxRSS `193 → 102 MiB`). `7b` adds a watermark-guarded incremental streaming parser (tracking earliest open `<svg`/`<html`/fence/list candidate within size caps + split `\r\n`), delivering **17.39×** (`7.01 ms → 404.6 µs`, per-op GC `52.1 → 9.35 µs/op`) on 25-chunk streaming replies.
- **Intentional boundary note:** `7a` closes each leading HTML/SVG comment at its first `-->` delimiter deterministically; stray text followed by an extra closing delimiter before a doctype remains classified as ordinary prose (asserted in `scripts/perf/tests/07-chat-markdown.test.ts`).
- **Rejected:** Per-character `< 0x80` skipping in emoji scanning (breaks ASCII-led keycap emoji), naive fixed 2-block streaming rollback (breaks when a late `</svg>`/`</html>` retroactively collapses earlier blocks).

### Path 08 — Postgres Unread Counts & Full-Text Search (`scripts/perf/prototypes/08-postgres-chats-search.ts`)
- **What won:** `8a` adds three covering partial indexes (`messages_thread_ord_idx`, `messages_thread_mentions_idx`, `messages_top_level2_idx`) with constant predicates (immune to generic-plan traps) plus a single set-based `unnest($readers)` query: **4.46×** on 10-reader `personUnreadCounts` (`29.10 → 6.69 ms`, `.fresh` **3.94×**, `~60k → 6,048` shared buffer hits), **2.53×** on `unreadRootIds.behind` (`3.77 → 1.52 ms`, `.fresh` **2.29×**, buffers `5,923 → 1,054`), and `1.59×` on `chats.listThreadsIn30` (`3.86 → 2.54 ms`), with measured write overhead of **`+2.3%` LSN bytes / `+5.9%` WAL bytes per reply** (`12,541 → 12,831` LSN B/commit; `11,990 → 12,696` WAL B/commit) and zero measurable `sendMessage` latency regression (`9.16 → 9.28 ms`, `1.00× [NOISE]`). `8s-a` adds partial `messages_unsearchable_idx` with literal SQL `NOT EXISTS` (verified under `force_generic_plan`), parallel preamble, and a narrow single-pass materialized CTE: **2.03× `[PASS]`** on selective NL search (`4.25 → 2.04 ms`, `.fresh` **1.92× `[PASS]`**, buffers `1,111 → 126`), **2.16×** on selective EN search (`4.07 → 1.93 ms`, buffers `1,284 → 299`), **2.41×** on `filtered-in` (buffers `1,188 → 203`), and **2.14×** on `page2` (buffers `1,284 → 299`), with `+0.3%` LSN / `+3.8%` WAL bytes per reply.
- **Regressions & honest negatives:** Under `NODE_ENV=production`, `8s-a`'s `WITH hits AS MATERIALIZED` regresses 100%-corpus broad queries (`search.en-broad`: `24.68 → 31.07 ms`, **0.80×**; `search.nl-broad`: `24.10 → 28.99 ms`, **0.83×**, though p95 improves `44.6 → 34.8 ms`) because materializing 23,292–23,406 rows costs ~10 ms; production adoption should take `messages_unsearchable_idx` + parallel preamble unconditionally and remove `MATERIALIZED` (or gate it) for broad terms. `8b` wins `unreadRootIds.behind` (**3.02×**, `.fresh` **3.59×**, `783` buffers), but lags `8a` on `personUnreadCounts` (`13.68 ms` vs `6.69 ms`, `27,530` buffers) and adds `+3.1%` LSN / `+6.7%` WAL bytes + mutation upkeep. `8s-c` (in-process bitset index) reaches **5.0×–34.1×** with **0 permission leaks** and exact chip counts (`8/8`), but its BM25 top-20 `overlapAtK` vs Postgres `ts_rank` spans **0%–100%** (`0%` `en-broad`, `10%` `page2`, `25%` `en-selective`, `80%` `nl-selective`), adds `+31.8 MiB` RSS (`4.5 MiB` index, `269 ms` build), lacks incremental sync, and changes pagination.
- **Rejected:** Per-viewer unread counter tables (`8c`, slows every reply under the burrow lock), RUM indexes (extension dependency + 2–4× slower inserts + no chip-count speedup), caching impure `tsQuery()` (DB-dependent + retains user search terms in memory).

### Path 09 — `agent-net` IPv4 Firewall Policy Engine (`scripts/perf/prototypes/09-agent-net.ts`)
- **What won:** `9a` (policy-owned parsed ranges + `/32` set, removing the `1024 < 4096` global FIFO cache eviction cliff) gains **967.7×–1,206.5×** on misses at `P = 1,025..4,096` (with small early-match overhead `0.82×–0.93×`). `9b` (compiled `/32` Set + merged sorted `Uint32Array` intervals + strict fast IPv4 parser matching `net.isIP(addr) === 4`, compiling `production` independently of `open` churn) wins across **every** non-empty policy size and match position: **1.64×–5.30×** at `P=32` (`miss: 253.8 → 70.1 ns`, **3.60×**), **2.43×–23.22×** at `P=200` (`miss: 1.33 µs → 69.1 ns`, **19.07×**), **7,555×** at `P=1,024`, **7,041×** at `P=1,025` (`486.8 µs → 69.4 ns`), **21,209×** at `P=3,200`, and **27,438×** at `P=4,096` (`1.941 ms → 71.1 ns`, refresh **367.0×**).
- **Regressions:** `P=0 refresh` is `1.99 → 2.76 µs` (**0.79×**, CI `[0.74, 0.80]`; `9a` **0.69×**) due to wrapper setup on 0 rules, and `P=32 refresh` p95 is `6.97 → 9.23 µs` (**0.75×**) even though median improves **1.64×**.
- **Rejected:** IPv6 intervals (dead code — `rules.ts:157` rejects all non-IPv4), 64K-entry 16-bit stride tables (slow rebuild on policy churn), `WeakMap` keyed on `HeldPolicy.get()` (misses 100% because `get()` allocates a fresh wrapper each call).

### Path 10 — Digger Browser & Summary Secret Redaction (`scripts/perf/prototypes/10-digger-redaction.ts`)
- **What won:** `10a`/`10b` uses a prefix-triggered Aho-Corasick candidate filter walked per node string (`state = 0` per string, zero `\0` concatenation) for both registered secrets and built-in regex prefixes, unconditionally including any form overlapping the replacement marker and replaying exact sequential longest-first + regex stages on hit: **22.50×** (`10b`, `7.87 ms → 353.9 µs`, per-op GC `42.5 → 4.08 µs/op`) on 400 AX nodes with 128 secrets clean, **21.15×** (`10a`, `8.27 ms → 393.2 µs`) on secret-bearing trees, **16.27×** (`10a`, `5.87 ms → 359.6 µs`) with 8 secrets, and **12.10×** (`10a`, `237.5 → 19.8 µs`) on URL checks.
- **Honest neutral / rejected:** `summary_redact_200kb` (`10b`) is **1.03× [NOISE]** (`1.11 → 1.07 ms`) on secret-heavy 200 KB transcripts because V8's C++ Irregexp on `SECRET_STATEMENT_RE` dominates ~70% of runtime, and a JS-level AC character walk over 200 KB regressed (`~0.57×`) and was rejected. Punctuation-based regex pre-filters were rejected up front because AWS/Google/Fernet/GitLab keys (`AIza`, `AKIA`, `gAAAA`, `GR1348941`) contain zero punctuation.

### Path 11 — Digger File Walk, Path Guard & Grep Pool (`scripts/perf/prototypes/11-digger-walk-guard.ts`)
- **What won (security-preserving ceiling):** `11a` compiles the static credential deny-list realpaths once per tool call (`PathGuardPolicy`), keeps full `checkToolPathCompiled` ancestor verification on **every** walked entry (catching swapped symlink ancestors and hard-link escapes on every file), and collapses `grep`'s 5+ syscalls per file into `checkToolPathCompiled` + single `open(checked.resolved, O_RDONLY | O_NOFOLLOW)` + `fstat(fd)` (`isFile`, `size`, `nlink === 1`, `(dev, ino)` parity) + in-memory 8 KB binary sniff: **3.08×** on `glob` (`35.33 → 13.70 ms`), **2.20×** on `grep` (`209.7 → 98.76 ms`), **2.46×** on `checkToolPath` (`29.83 → 12.19 ms`). `11b` adds a warm 4-worker `GrepWorkerPool` (user regex NEVER on main thread, enforcing cumulative deadline + 64 MiB cap + `worker.terminate()` on timeout + deterministic order) with a strictly sound pure-ASCII case-sensitive literal prefilter (returning `null` on all multi-char escapes `\x`, `\u`, `\p`, `\P`, `\k`, `\c`, `\0`-`\9`): **3.85×** on `grep` (`209.7 → 51.67 ms`, cold first search `102.7 ms`, `+59.5 MiB` worker RSS), **2.94×** on `glob`, **2.47×** on `checkToolPath`.
- **Key limit uncovered by Council Round 3:** An earlier draft skipped per-entry ancestor verification on non-symlink `Dirent`s (yielding an invalid `11.6×` / `9.58×`). Restoring full per-entry ancestor verification proved that per-entry `lstat`/`realpath` walking is the irreducible Node `fs` security floor (~3×–3.9× ceiling); pushing further without weakening TOCTOU defense would require a native Linux `openat2(RESOLVE_NO_SYMLINKS)` helper.
- **Rejected:** Whole-call directory realpath caching (widens symlink-swap TOCTOU window), skipping `lstat`/`nlink > 1` checks on regular files (weakens hard-link escape defense), running user regex on main thread.

### Path 12 — Client Inbox, Log Merge & Persisted Reads (`scripts/perf/prototypes/12-client-inbox-cache.ts`, V8/Web)
- **What won:** `12a` caches deep-frozen `clientTree(locale)` in a bounded locale map (preserving `'pseudo'`) and replaces per-row `Intl` calendar work with DST-safe 7-day `zonedInstant` epoch buckets (falling back to pooled `Intl.DateTimeFormat` whenever `dayEnd - dayStart !== 86_400_000`): **92.60×** (`12b`: **92.95×**, `20.82 ms → 226.0 µs`, per-op GC `263.9 → 2.43 µs/op`, maxRSS `352 → 203 MiB`) on 200 Dutch inbox threads. `12b` also adds a pure immutable `mergeLogLines` fast path (**12.26×**, `10.29 µs → 860 ns`) and a `WeakMap` on `(q.state.data, endpointId)` caching only `JSON.stringify(savedReadData)` while splicing fresh `dataUpdatedAt`/`dataUpdateCount` and re-running cross-query `archived`/`savedReadVerdict` checks (**2.42×** median on warm 1-query incremental saves inside the 450,000-char web budget).
- **Regressions & platform limit:** `saved_reads_cold_save` regresses **0.92×** (`239.4 → 261.8 µs`), and `saved_reads_warm_1query_save` improves median `2.42×` **but regresses p95 (`291.1 → 317.1 µs`, `0.92×`) and doubles per-op GC (`8.82 → 18.71 µs/op`, `3.7×` total `86.5 → 318.1 ms`)**. Adopt `12a` (`inbox_rows_200`) and `mergeLogLines` immediately; re-evaluate `savedReads` persistence with debouncing/idle scheduling instead of string caching. All Path 12 measurements are **Node 24 V8 / desktop web only**, not mobile Hermes.
- **Rejected:** Caching whole outer `DehydratedQuery` wrappers (0% hit rate because `dehydrate()` allocates fresh wrappers) or caching full outer JSON on `q.state.data` (goes stale on `304` structural-sharing refetches), mutating log line arrays in place (breaks TanStack Query / React).

### Path 13 — Go Hosts Rules & Hub (`hosts/internal/{rules,hub}/perf_bench_test.go`)
- **What won:** `13a` replaces JSON-marshal fallback in `equalParam` with zero-alloc exact numeric/slice comparison (preserving `-0.0 != 0` via `!math.Signbit`, `NaN`/`±Inf`, `2^53` precision boundary, and `[]string` vs `[]any`) and zero-alloc `forEachGuest` + `evaluateScopedFast`: **6.14×** on `EqualParam` (`647.9 → 105.6 ns`, **0 B / 0 allocs**), **5.23×** on `Allocation` (`1,204.0 → 230.2 ns`, `7,504 B / 7 → 0 B / 0 allocs`), and **1.57×** on full `Evaluate` (`3,038 → 1,929 ns`, reducing allocations **86%**: `8,703 B / 40 → 1,186 B / 33 allocs`). Per-server exact structural topology comparison (avoiding randomized Go map walks and 64-bit hash collision risk, benchmarked across two distinct cloned `*proto.Report` structs so pointer identity never short-circuits) accelerates unchanged report ingestion **302.8×** (`43.23 µs → 142.8 ns`, `97.6 KB / 223 → 0 B / 0 allocs`) with exact parity when topology changes (`40.35 → 40.48 µs`, **1.00×**). On real disk (`t.TempDir()`), synchronous group commit (`13b`) accelerates 16-goroutine `PRAGMA synchronous=FULL` ingestion **6.11×** (`136.71 → 22.37 ms`, tight spread `[17.4..24.4] ms`, halving allocs `3,777 → 1,892`).
- **Regressions / limits:** On production `PRAGMA synchronous=NORMAL`, 16-goroutine group commit regresses **0.91×** (`3.67 → 4.06 ms`, though allocs halve `3,789 → 1,922`), and single-writer `FULL` chunked ingest is `1.01×` median with 2/5 runs hitting `5.4–5.9 ms` WAL checkpoint stalls. Adopt `13a` unconditionally; adopt `13b` group commit only if `synchronous=FULL` is enabled.
- **Rejected:** 64-bit FNV-1a fingerprint-only topology cache (collision risk), `PRAGMA synchronous=OFF` (durability loss), suppressing `Engine.Evaluate` `ch.Updated` (breaks duration-alert tests).

---

## 5. Verification & Equivalence Gate Coverage

All 13 paths passed automated differential correctness and security suites against unmodified production implementations:
- **Unit suites (`pnpm exec vitest run --config scripts/perf/vitest.config.ts`):** **10 / 10 files, 68 / 68 tests passed** (Paths 02 localize, 03, 04, 05, 06, 07, 09, 10, 11, 12 — covering `contracts/vectors/{session,frames,signed}.json`, BOM/offset, zip-bomb overflow without truncation, Noise bidirectional stock interop + tamper/close/rekey, GDPR in-flight erasure, Ed25519 small-order/non-canonical/cofactorless vectors, Markdown `\v`/`\f`/`\u2028`/`\u2029` + linear-comment + late `</svg>`/`</html>` streaming, zero-punctuation cloud keys + marker overlap, hard-link/symlink-hop/escaped-regex-prefilter/ReDoS worker timeouts, DST 23h/25h days, 304 refetch metadata).
- **Postgres 17 integration suites (`pnpm exec vitest run --config scripts/perf/vitest.int.config.ts`, `NODE_ENV=production`, Unix socket `fsync=on`):** **3 / 3 files, 22 / 22 tests passed** (Paths 01, 02, 08 — covering native Ed25519 rotation/revocation, savepoint rollback + `holdsBurrowLock()` inside `1b`, coalesced durable `run_log` chain integrity + per-caller `logCount` + real `MaintenanceGate.drain(..., { scope: 'writes' })` barrier test, in-tx search visibility, real Dutch `homeOverview` assertions, 500-mutation `8b` parity, `8s-a` exact parity under `force_generic_plan`, `8s-c` zero-permission-leak + top-20 overlap measurement).
- **Go `-race` suites (`cd hosts && go test -race -count=1 ./internal/rules ./internal/hub`):** **100% passed** (exact `-0.0`/`2^53`/`NaN` parity, full `evaluateScopedFast` vs `Engine.EvaluateScoped` transition parity across open/steady/hysteresis/resolve, non-colliding parent maps across cloned reports, `MaxSeriesPerServer = 512`, concurrent `InsertAlert` safety), zero new dependencies (`appliance/scripts/ci/fixed-hashes.sh --check` clean).

---

## 6. Council Governance Log

Three independent seats (Claude Opus 5.5, GPT 6.3 Astra, Gemini 4 Neon at `xhigh`) audited this work across all 3 required gates:

- **Round 1 — Methodology Challenge (before baselines):** Opus `5/10`, Astra `5/10`, Neon `5/10`. Rejected Vitest `NODE_ENV=test` timing, single-process comparisons, pooled sample CIs, `pureJsCrypto` Noise baselines, AES-GCM `/3`, and shared `:55432` Postgres. Every blocker was adopted before Phase 1.
- **Round 2 — Design Challenge (before prototypes):** Opus `6/10`, Astra `6/10`, Neon `7/10`. Caught `fflate.inflateSync` silent truncation, `burrowLocale` reading oldest account preferences, `AsyncLocalStorage.snapshot()` deadlock in `1b`, reusable ciphertext slab corruption in `4a`, zero-punctuation cloud key leaks in `10a`, Noble cofactored vs OpenSSL cofactorless Ed25519 divergence, client-side `z.config({ jitless: true })`, GC observer draining, and a hardcoded home path in the draft PG wrapper. Every blocker was fixed prior to implementation and verified by tests.
- **Round 3 — Final Results Audit (after full 5-round runs):** Opus `6/10`, Astra `5/10`, Neon `6/10` (`changes needed`). Caught:
  1. `BenchmarkPerfParentsUnchangedFast` passing the identical pointer `next` (short-circuiting `if prev == next`) → **fixed** to alternate two distinct cloned reports (`1,103× → 302.8×`, still zero-alloc!).
  2. `BenchmarkPerfEvaluateFast` skipping `Engine.EvaluateScoped` → **fixed** with full `fastEngine.evaluateScopedFast` + transition equivalence tests + separate `Allocation` benchmark (`7.31× → 1.57×` full eval, `5.23×` allocation).
  3. Path 11 skipping per-entry ancestor checks in `walkSafeFilesCompiled` & mishandling multi-char regex escapes (`\x`, `\u`, `\p`, `\k`, `\1`) in `extractSoundAsciiLiteral` → **fixed** both + regression tests + re-benchmarked on Beast (`glob 11.6× → 3.08×`, `grep 9.58× → 3.85×`).
  4. Path 07 `blankFast` missing `\v`/`\f` & line-mode `skipHtmlLead` missing `\u2028`/`\u2029` → **fixed** both scanners, added edge-case tests, re-benchmarked on Beast, and removed unfixed-bug disclosure details from public files per `SECURITY.md`.
  5. Path 01/02/08 passing `NODE_ENV: 'test'` to `loadConfig`, `takeCoalesced` omitting `maintenance.writesHeld`, and missing `coalesce: true` integration test → **fixed** all three, verified with real `MaintenanceGate.drain` integration test, re-benchmarked on Dragon (Path 01 noise floor dropped `1.76×–2.17× → 1.05×–1.10×`, making all core durable wins `[PASS]`).
  6. Harness dropping `baselineExtra` (Path 06 EL delay, Path 08 WAL) and candidate-only workloads (Path 01 2×2 matrix) & `with-isolated-pg.sh` defaulting to unmanaged Docker with TCP port → **fixed** `runner-process.ts` (`baselineExtra` + `runMultiVariantAbbaFull` `candidateObservations`) and hardened `with-isolated-pg.sh` to require `PERF_DATABASE_URL` by default (Unix socket only).
  7. Report transcription mismatches, stale smoke numbers in Path 09, omitted regressions (`12b` p95/GC, `8s-a` broad, `9b` `P=0 refresh`, `13b` `NORMAL`/`FullChunked`), and `CPS-01`/`CPS-05` doc inaccuracies → **fixed** `CPS-01`/`CPS-05` and regenerated this entire report programmatically verified against the four canonical 5-round JSON datasets.

---

## 7. Prioritized Follow-Up Adoption Roadmap

Ordered by real user-facing impact, risk, and engineering effort (each item should ship as its own small, focused production PR):

1. **Highest-ROI Low-Risk Wins (No Contract Changes):**
   - **Path 07 (`7a`/`7b`):** Single-pass Markdown/table lookahead, linear HTML/SVG preamble scanners, single-parse `foldLead`, pure-ASCII fast-path emoji splitter, and watermark-guarded incremental streaming (**4.34×–17.39×** ordinary & streaming replies).
   - **Path 09 (`9b`):** Compiled `/32` Set + merged sorted `Uint32Array` intervals in `agent-net` (**1.64×–23.22×** on `P = 32..200`; **7,041×–27,438×** above the 1,024-entry cache cliff).
   - **Path 12 (`12a` + `mergeLogLines`):** Deep-frozen `clientTree(locale)` cache + DST-safe 7-day buckets (**92.95×** desktop web inbox) + immutable `mergeLogLines` (**12.26×**). Hold `12b` `savedReads` string caching due to p95/GC regression; profile mobile Hermes separately.
   - **Path 03 (`3a` + server `3b`):** Hand-written strict `JsonValue` + session codecs (**7.7×–8.3×**, 15×–57× less per-op GC, `-248 MiB` RSS) + portable adaptive `fflate` (**3.41×**) + Node-only `zlib.inflateRawSync` on server (**253×–305×**).
   - **Path 02 (`2b` + `2c`):** Compiled phrasebook + 2 MiB byte-bounded GDPR-cleared memo (**7.31×** warm NL localization) + single-flight `(outputJson, etag)` cache (**6.97×** concurrent miss / **5.48×** hit).
   - **Path 10 (`10a`/`10b`):** Prefix-AC AX tree & URL redactor (**12.1×–22.5×**, exact security parity).
   - **Path 04 (`4a`):** `secureByteStream` small-write coalescing (**17.6×** OpenSSL↔OpenSSL, **6.36×** OpenSSL→PureJS, zero wire change).
   - **Path 13 (`13a`):** Zero-alloc `equalParamFast` (**6.14×**), `allocationFast` (**5.23×**), `evaluateScopedFast` (**1.57×**, `-86%` alloc bytes), and per-server structural parent diff (**302.8×** unchanged reports).
2. **Database & Runtime Concurrency Wins:**
   - **Path 08 (`8a` + `8s-a` index/preamble):** 3 covering partial unread indexes + set-based `personUnreadCounts` (**4.46×**, `+2.3%` LSN B/reply) + `messages_unsearchable_idx` and parallel search preamble (**2.0×–2.4×** selective search; avoid forced `MATERIALIZED` on broad queries).
   - **Path 01 (`1a` + `1b`, then consider durable coalesced `run.log`):** In-tx `indexMessage` + cached native Ed25519 signing + burrow FIFO + durable group commit (**1.33×–1.91×** durable `[PASS]`, freeing pool readers **1.55×**); evaluate an explicit audit-contract decision for durable coalesced `run.log` range events (**~8.3×**, `2,623 commits/s` with `fsync=on`).
   - **Path 05 (`5a` + `5b`):** Flat power-of-two circular event ring (**2.72×–3.09×** fan-out, **1.29×** async enrichment) + epoch-safe topic-dependency read memo (**18.8% → 34.0%** hits).
   - **Path 11 (`11a`/`11b`):** Compiled per-call `PathGuardPolicy` + single-fd `O_NOFOLLOW` + warm 4-worker grep pool (**2.5×–3.9×** with full security parity).
3. **Contract-Gated Crypto Win — Path 06 (`6a`/`6b`):** Ship byte-identical native Ed25519 signing (**23.1×**) right away; adopt native OpenSSL + 4-worker batch verification (**45.7×**, **166×–184×** lower event-loop blocking) only after landing an explicit contract decision + vector for cofactorless verification (`CPS-05`).
