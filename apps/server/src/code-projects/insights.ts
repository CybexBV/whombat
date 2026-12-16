/**
 * Proactive signals and recent shipping history for one code project in the Projects place.
 *
 * Reads only the already-assembled page plus bounded local Postgres queries (no AI models, no GitHub or T3 Code
 * network calls). The pure core (`buildProjectInsights`) is separated from the database reads (`projectInsights`) so
 * every rule is deterministic and unit-tested without Postgres.
 */
import {
  type CheckState,
  type CodeProjectResponse,
  type CodeThreadCard,
  changeTitle,
  type Deployment,
  type Handoff,
  kindOfSignals,
  type ProjectWork,
  RepoFullName,
  stripMergeWords,
} from '@whombat/core';
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  type CodeProjectThreadRow,
  codeProjectThreads,
  type ProjectMilestone,
  type ProjectRow,
  prChecks,
  prFiles,
  pullRequests,
  type RepoChangeRow,
  repoChanges,
  repos,
} from '../db/schema/index';
import { deploymentsPage } from '../deployments/store';
import { finishedOnT3 } from '../projects/reads';
import {
  AT_WORK,
  billingHeld,
  LANDED,
  landingBeside,
  openProjects,
  pathsOverlap,
  phaseOf,
  restartsOf,
  triesOf,
} from '../projects/record';
import { isCouncilCapped, isLaunchCapped, stallLimit } from '../projects/wake';
import type { Services } from '../services';
import { affectsRuntime, BETA_STOP_MS, buildFacts, RELEASE_LATE_MS } from '../t3code/finish';
import { threadHandoffs } from '../t3code/handoffs';
import { webOf } from './numbers-read';
import { codeProjectRow } from './store';
import { ownTop } from './view-model';

/* Exported structural types --------------------------------------------------------------------------------------- */

export type ProjectSignalKind = 'overlap' | 'stalled' | 'repeated' | 'covered' | 'almost' | 'recurring';

/**
 * One proactive suggestion signal about the project, backed by local evidence:
 * - `overlap`: 2–3 active/open work items duplicating the same change.
 * - `stalled`: 1 item paused as stalled or without recent progress.
 * - `repeated`: 1 item failing across multiple attempts or retries.
 * - `covered`: 1–2 titles — the open idea, followed by the shipped item that likely covers it (when distinct).
 * - `almost`: 1 healthy job or project near completion.
 * - `recurring`: 1–3 titles (newest first) of related recent bug fixes in the same area.
 */
export type ProjectSignal = { kind: ProjectSignalKind; titles: string[] };

export type ProjectShipmentStage = 'landed' | 'waiting_beta' | 'beta' | 'finished';

/** One recent shipped change or finished project result, newest first. */
export type ProjectShipment = {
  title: string;
  at: string;
  url: string | null;
  stage: ProjectShipmentStage;
  tryUrl: string | null;
};

/* Bounds and thresholds ------------------------------------------------------------------------------------------- */

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const SIGNALS_MAX = 10;
export const SIGNAL_TITLES_MAX = 3;
export const TITLE_MAX = 300;
export const URL_MAX = 2000;
export const HISTORY_MAX = 100;
export const HISTORY_DAYS = 30;

const CHANGES_LOOKBACK_DAYS = HISTORY_DAYS + 7;
const CHANGES_QUERY_MAX = 200;
const THREAD_LOOKBACK_DAYS = 14;
const THREADS_QUERY_MAX = 100;
const DEPLOYMENTS_QUERY_MAX = 50;
const PR_DETAILS_QUERY_MAX = 250;

const PROJECT_LIVE_STALL_MS = 60 * MINUTE_MS;
const PROJECT_PHASE_STALL_MS = 90 * MINUTE_MS;
const THREAD_WORKING_STALL_MS = 2 * HOUR_MS;
const HANDED_IDLE_STALL_MS = 24 * HOUR_MS;
const HANDOFF_STALL_MS = 2 * HOUR_MS;
const RETRY_WINDOW_MS = 7 * DAY_MS;
const FINISHED_DEDUPE_WINDOW_MS = 24 * HOUR_MS;
const SPECIFIC_FILES_LOCAL_MAX = 15;

const SIGNAL_ORDER: readonly ProjectSignalKind[] = [
  'repeated',
  'stalled',
  'overlap',
  'covered',
  'almost',
  'recurring',
];
const REPEATED_PAUSE_REASONS: ReadonlySet<string> = new Set(['tries', 'stage_tries', 'refused']);
const DEFAULT_BRANCHES: ReadonlySet<string> = new Set(['main', 'master', 'head']);
const STAGE_RANK: Record<ProjectShipmentStage, number> = {
  beta: 4,
  waiting_beta: 3,
  landed: 2,
  finished: 1,
};

/* Pure input shapes ----------------------------------------------------------------------------------------------- */

export type InsightChangeRow = Pick<
  RepoChangeRow,
  | 'sha'
  | 'repo'
  | 'landedAt'
  | 'title'
  | 'prNumber'
  | 'prTitle'
  | 'labels'
  | 'paths'
  | 'pathsMore'
  | 'whatsNew'
  | 'kind'
  | 'runtime'
  | 'betaAt'
>;

export type InsightThreadRecord = Pick<
  CodeProjectThreadRow,
  | 'threadId'
  | 'title'
  | 'origin'
  | 'state'
  | 'parentThreadId'
  | 'workKind'
  | 'sends'
  | 'settledAt'
  | 'quietReason'
  | 'quietSince'
  | 'updatedAt'
>;

export type InsightFinishedProject = { id: string; title: string; endedAt: Date };
export type InsightOpenPr = {
  number: number;
  branch: string;
  draft: boolean;
  files: string[];
  checks: CheckState[];
};

export interface InsightsInput {
  page: CodeProjectResponse;
  now: Date;
  githubWeb: string;
  buildSha: string | null;
  changes: readonly InsightChangeRow[];
  finishedProjects: readonly InsightFinishedProject[];
  openProjects: readonly ProjectRow[];
  threads: readonly InsightThreadRecord[];
  handoffs: readonly Handoff[];
  openPrs: readonly InsightOpenPr[];
  deployments: readonly Deployment[];
}

/* Titles, URLs and topic matching --------------------------------------------------------------------------------- */

const AGENT_PREFIX = /^(?:dusty|whombat)\s*[-–—:]\s*/i;
const LEADING_TAG = /^\[[^\]]{1,24}\]\s*/;
const TRAILING_PR = /\s*\(#\d+\)\s*$/;
const SCOPE_PREFIX =
  /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|test|tests|perf|build|ci|style|revert|web|server|mobile|app|apps|cli|core|api|home|projects|finance|vault|hosts|appliance)(?:\([^)]*\))?!?:\s*/i;
const FIX_VERB_PREFIX = /^(?:fix|fixes|fixed|bugfix|hotfix|regression|revert)\b/i;
const GITHUB_CODE_HOSTS = new Set(['github.com', 'www.github.com', 'github.fake.whombat.local']);

const words = (text: string) => new Set(text.trim().split(/\s+/));

const STOPWORDS = words(`
  the and for with from that this into onto over under when where what which while after before about more
  less only also still some each all not are was were has have had can will its our your their out off new
  old now too via per non without within instead already again once then than them they there here just like
  been being does did done should would could must may might need needs
  een het van voor met naar bij uit aan ook niet wel dan als dat die dit deze nog meer alle wordt zijn geen
  maar waar
  add added adding fix fixed fixes fixing update updated updating change changed changes improve improved
  improving improvement remove removed removing delete deleted clean cleanup refactor refactored support
  handle handling make made use using used show showing shown check checks test tests testing bug bugfix
  hotfix issue issues error errors fail failed failing failure work working code file files page pages view
  views screen screens step steps task tasks thread threads project projects whombat dusty feature features
  implement implementation ensure allow keep move set get run running start stop open close closed better
  proper properly correct correctly prevent avoid broken wrong
`);

const BOILERPLATE_BASENAMES = words(`
  package.json pnpm-lock.yaml pnpm-workspace.yaml package-lock.json yarn.lock go.mod go.sum cargo.toml
  cargo.lock readme.md changelog.md decisions.md architecture.md claude.md agents.md index.ts index.tsx
  index.js index.jsx routes.ts types.ts constants.ts catalog.ts source-hashes.json
`);

const TEST_FILE_RE = /(?:\.(?:test|spec|int\.test|e2e|stories)\.[a-z]+|_test\.go)$/;
const DOC_OR_CONFIG_EXT_RE = /\.(?:md|mdx|txt|lock|json|ya?ml|toml|snap|svg|png|jpg|jpeg|webp|ico)$/;
const WORKSPACE_ROOTS = words('apps packages tools libs services');
const GENERIC_CODE_DIRS = words('src lib internal pkg cmd app test tests __tests__');

/** Collapses whitespace to one plain line of 1–300 chars; null when blank. */
export function plainTitle(raw: string | null | undefined, max = TITLE_MAX): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length <= max) return cleaned;
  const cut = cleaned.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const trimmed = (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, '');
  return `${trimmed || cut}…`.slice(0, max);
}

/** Plain title for a commit or pull request change (merge boilerplate and conventional prefixes removed). */
export function plainChangeTitle(prTitle: string | null | undefined, commitTitle: string): string {
  const formatted = changeTitle(prTitle, commitTitle).replace(TRAILING_PR, '').trim();
  return plainTitle(formatted) ?? plainTitle(commitTitle) ?? 'Change';
}

/** Plain title for a project, thread, or idea (leading agent prefixes like "Dusty - " removed). */
export function plainWorkTitle(raw: string | null | undefined): string | null {
  const single = raw?.replace(/\s+/g, ' ').trim();
  return single ? plainTitle(single.replace(AGENT_PREFIX, '').trim() || single) : null;
}

/** Valid absolute http(s) URL within length bounds; null for blank, relative, or malformed values. */
export function reliableUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > URL_MAX) return null;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname ? trimmed : null;
  } catch {
    return null;
  }
}

/** Reliable live URL where a person can try a change; rejects GitHub code/PR/Actions pages. */
export function reliableTryUrl(raw: string | null | undefined): string | null {
  const url = reliableUrl(raw);
  if (!url) return null;
  try {
    return GITHUB_CODE_HOSTS.has(new URL(url).hostname.toLowerCase()) ? null : url;
  } catch {
    return null;
  }
}

function sameSha(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}

function findBySha<T>(map: ReadonlyMap<string, T>, sha: string): T | null {
  const lower = sha.toLowerCase();
  const exact = map.get(lower);
  if (exact !== undefined) return exact;
  for (const [key, value] of map) if (sameSha(lower, key)) return value;
  return null;
}

function parseMs(at: Date | string | null | undefined): number | null {
  if (!at) return null;
  const ms = at instanceof Date ? at.getTime() : Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

const isoOf = (at: Date | string | null | undefined): string | null => {
  const ms = parseMs(at);
  return ms === null ? null : new Date(ms).toISOString();
};

function groupMap<T, K, V>(items: readonly T[], keyOf: (item: T) => K, valOf: (item: T) => V): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = out.get(key);
    if (bucket) bucket.push(valOf(item));
    else out.set(key, [valOf(item)]);
  }
  return out;
}

function distinctTitles(titles: readonly string[], max = SIGNAL_TITLES_MAX): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const title of titles) {
    const lower = title.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(title);
    if (out.length >= max) break;
  }
  return out;
}

function stemToken(token: string): string {
  if (token.length >= 6 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length >= 6 && /(?:ches|shes|sses|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (token.length >= 5 && token.endsWith('s') && !/(?:ss|us|is|os)$/.test(token)) return token.slice(0, -1);
  return token;
}

function normalizedCore(raw: string): string {
  let text = stripMergeWords(raw).replace(AGENT_PREFIX, '').replace(LEADING_TAG, '').replace(TRAILING_PR, '');
  for (let i = 0; i < 2; i++) {
    const next = text.replace(SCOPE_PREFIX, '');
    if (next === text) break;
    text = next;
  }
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface TopicProfile {
  core: string;
  tokens: Set<string>;
}

/** Extracts a normalized core string and meaningful topic tokens from a title. */
export function topicProfile(raw: string, extraStop?: ReadonlySet<string>): TopicProfile {
  const core = normalizedCore(raw);
  const tokens = new Set<string>();
  for (const word of core.split(' ')) {
    if (!word || (word.length < 3 && !(word.length === 2 && /\d/.test(word))) || /^\d+$/.test(word)) continue;
    const stemmed = stemToken(word);
    if (STOPWORDS.has(word) || STOPWORDS.has(stemmed)) continue;
    if (extraStop && (extraStop.has(word) || extraStop.has(stemmed))) continue;
    tokens.add(stemmed);
  }
  return { core, tokens };
}

function sharedTokenCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (large.has(token)) count++;
  return count;
}

/** High-precision topic match between two titles (used for overlap and recurring bug clusters). */
export function titlesMatchStrongly(a: TopicProfile, b: TopicProfile): boolean {
  if (a.core.length >= 6 && a.core === b.core) return true;
  if (!a.tokens.size || !b.tokens.size) return false;
  const shared = sharedTokenCount(a.tokens, b.tokens);
  if (shared < 2) return false;
  const unionSize = a.tokens.size + b.tokens.size - shared;
  const overlap = shared / Math.min(a.tokens.size, b.tokens.size);
  return shared / unionSize >= 0.55 || (shared >= 3 && overlap >= 0.65);
}

/**
 * Asymmetric coverage score for whether a shipped change likely already covers an open idea (0 when not covered).
 * Requires high coverage of the idea's own topic tokens so a small partial fix does not mark a broad idea shipped.
 */
export function ideaCoverageScore(
  idea: TopicProfile,
  shipped: TopicProfile,
  whatsNewTokens?: ReadonlySet<string>,
): number {
  if (idea.core.length >= 6 && idea.core === shipped.core) return 1;
  if (idea.tokens.size >= 2 && shipped.tokens.size >= 2) {
    const shared = sharedTokenCount(idea.tokens, shipped.tokens);
    if (shared >= 2) {
      const coverage = shared / idea.tokens.size;
      const jaccard = shared / (idea.tokens.size + shipped.tokens.size - shared);
      if (coverage >= 0.65 && (jaccard >= 0.55 || shared >= 3)) return 0.5 * coverage + 0.5 * jaccard;
    }
  }
  if (whatsNewTokens && idea.tokens.size >= 3 && whatsNewTokens.size >= 3) {
    const shared = sharedTokenCount(idea.tokens, whatsNewTokens);
    const coverage = shared / idea.tokens.size;
    if (shared >= 3 && coverage >= 0.75) return 0.6 * coverage;
  }
  return 0;
}

const normalizePath = (raw: string) =>
  raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/+|\/+)/, '')
    .replace(/\/+$/, '')
    .toLowerCase();

/** True for docs, translations, lockfiles, barrel files, and test files that unrelated changes often touch together. */
export function isBoilerplatePath(raw: string): boolean {
  const p = normalizePath(raw);
  if (!p || p === '.' || p.startsWith('docs/') || p.includes('/i18n/') || p.startsWith('i18n/')) return true;
  if (p.includes('/migrations/') || p.startsWith('migrations/')) return true;
  const base = p.split('/').at(-1) ?? '';
  return BOILERPLATE_BASENAMES.has(base) || TEST_FILE_RE.test(base) || DOC_OR_CONFIG_EXT_RE.test(base);
}

/** True when a path identifies a concrete source file or narrow module folder (not a whole app or repo root). */
export function isSpecificCodePath(raw: string): boolean {
  const p = normalizePath(raw);
  if (isBoilerplatePath(p)) return false;
  const parts = p.split('/').filter(Boolean);
  if (!parts.length) return false;
  if (/\.[a-z0-9]{1,8}$/.test(parts.at(-1) ?? '')) return true;
  let i = parts.length >= 2 && WORKSPACE_ROOTS.has(parts[0] as string) ? 2 : 0;
  while (i < parts.length && GENERIC_CODE_DIRS.has(parts[i] as string)) i++;
  return i < parts.length;
}

const specificPathsOf = (paths: readonly string[] | null | undefined): string[] =>
  paths?.length ? [...new Set(paths.filter(isSpecificCodePath).map(normalizePath))] : [];

const localSpecificPaths = (paths: readonly string[] | null | undefined): string[] => {
  const specific = specificPathsOf(paths);
  return specific.length <= SPECIFIC_FILES_LOCAL_MAX ? specific : [];
};

/* Shipping history ------------------------------------------------------------------------------------------------ */

function changeUrl(web: string, repo: string, sha: string, prNumber: number | null): string | null {
  if (!RepoFullName.safeParse(repo).success) return null;
  if (prNumber !== null && Number.isInteger(prNumber) && prNumber > 0) {
    return reliableUrl(`${web}/${repo}/pull/${prNumber}`);
  }
  return /^[0-9a-f]{7,40}$/i.test(sha) ? reliableUrl(`${web}/${repo}/commit/${sha}`) : null;
}

const shaFromUrl = (url: string | null | undefined) =>
  /\/commit\/([0-9a-f]{7,40})(?:[/?#]|$)/i.exec(url ?? '')?.[1]?.toLowerCase() ?? null;

function prNumberFromUrl(url: string | null | undefined): number | null {
  const n = Number(/\/pull\/(\d+)(?:[/?#]|$)/i.exec(url ?? '')?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function tryUrlBySha(deployments: readonly Deployment[], repo: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!repo) return out;
  const lowerRepo = repo.toLowerCase();
  for (const d of deployments) {
    if (d.status !== 'succeeded' || !d.sha || d.repo?.toLowerCase() !== lowerRepo) continue;
    const url = reliableTryUrl(d.url);
    const sha = d.sha.toLowerCase();
    if (url && !out.has(sha)) out.set(sha, url);
  }
  return out;
}

interface MilestoneBetaHint {
  inBetaAt: string | null;
  runtime: boolean | null;
}

function milestoneHintsByCommit(
  projects: readonly ProjectRow[],
  repo: string | null,
): Map<string, MilestoneBetaHint> {
  const out = new Map<string, MilestoneBetaHint>();
  const lowerRepo = repo?.toLowerCase() ?? null;
  for (const p of projects) {
    for (const m of p.milestones) {
      if (!m.landedCommit) continue;
      const mRepo = (m.repo ?? p.repo)?.toLowerCase() ?? null;
      if (lowerRepo && mRepo && mRepo !== lowerRepo) continue;
      const key = m.landedCommit.toLowerCase();
      const prev = out.get(key);
      out.set(key, {
        inBetaAt: isoOf(m.inBetaAt) ?? prev?.inBetaAt ?? null,
        runtime: m.runtime ?? prev?.runtime ?? null,
      });
    }
  }
  return out;
}

interface InternalShipment extends ProjectShipment {
  projectId: string | null;
  topic: TopicProfile;
  whatsNewTokens?: Set<string>;
}

const withinDay = (a: number | null, b: number | null) =>
  a !== null && b !== null && Math.abs(a - b) <= FINISHED_DEDUPE_WINDOW_MS;

function buildShippingHistory(
  input: InsightsInput,
  projectStop: ReadonlySet<string>,
): { history: ProjectShipment[]; internal: InternalShipment[] } {
  const { page, now, githubWeb, buildSha, changes } = input;
  const nowMs = now.getTime();
  const historySinceMs = nowMs - HISTORY_DAYS * DAY_MS;
  const betaEnabled = page.project.beta;
  const deployUrls = tryUrlBySha(input.deployments, page.project.repo);
  const milestoneHints = betaEnabled
    ? milestoneHintsByCommit(input.openProjects, page.project.repo)
    : new Map();

  // Along a default branch's first-parent chain, anything older than a change already in Beta is not waiting for Beta.
  let latestBetaLandedMs: number | null = null;
  let runningBuildLandedMs: number | null = null;
  const resolvedBetaAt = new Map<string, string>();
  for (const c of changes) {
    const betaAt = betaEnabled
      ? (isoOf(c.betaAt) ?? findBySha(milestoneHints, c.sha)?.inBetaAt ?? null)
      : null;
    const landedMs = c.landedAt.getTime();
    if (betaAt) {
      resolvedBetaAt.set(c.sha, betaAt);
      if (latestBetaLandedMs === null || landedMs > latestBetaLandedMs) latestBetaLandedMs = landedMs;
    }
    if (betaEnabled && buildSha && sameSha(c.sha, buildSha)) {
      if (runningBuildLandedMs === null || landedMs > runningBuildLandedMs) runningBuildLandedMs = landedMs;
    }
  }

  const byChangeKey = new Map<string, InternalShipment>();
  const seenShas = new Set<string>();
  const seenPrs = new Set<number>();

  for (const c of changes) {
    const lowerSha = c.sha.toLowerCase();
    const betaAt = resolvedBetaAt.get(c.sha) ?? null;
    const landedMs = c.landedAt.getTime();
    const hint = betaEnabled ? findBySha(milestoneHints, c.sha) : null;
    const runtime =
      c.runtime ?? hint?.runtime ?? (c.paths !== null ? affectsRuntime(c.paths, c.pathsMore > 0) : null);
    let stage: ProjectShipmentStage = 'landed';
    let at = c.landedAt.toISOString();
    if (betaEnabled && betaAt) {
      stage = 'beta';
      at = betaAt;
    } else if (betaEnabled && runtime === true) {
      const superseded = latestBetaLandedMs !== null && landedMs < latestBetaLandedMs;
      const running =
        (buildSha !== null && sameSha(c.sha, buildSha)) ||
        (runningBuildLandedMs !== null && landedMs <= runningBuildLandedMs);
      if (!superseded && !running && nowMs - landedMs <= BETA_STOP_MS) stage = 'waiting_beta';
    }
    const atMs = parseMs(at);
    if (atMs === null || atMs < historySinceMs) continue;

    const title = plainChangeTitle(c.prTitle, c.title);
    const entry: InternalShipment = {
      title,
      at: new Date(atMs).toISOString(),
      url: changeUrl(githubWeb, c.repo, c.sha, c.prNumber),
      stage,
      tryUrl: findBySha(deployUrls, c.sha),
      projectId: null,
      topic: topicProfile(title, projectStop),
      ...(c.whatsNew ? { whatsNewTokens: topicProfile(c.whatsNew, projectStop).tokens } : {}),
    };
    const key = c.prNumber !== null ? `pr:${c.prNumber}` : `sha:${lowerSha}`;
    const prev = byChangeKey.get(key);
    if (!prev || STAGE_RANK[stage] > STAGE_RANK[prev.stage] || (stage === prev.stage && entry.at > prev.at)) {
      byChangeKey.set(key, entry);
    }
    seenShas.add(lowerSha);
    if (c.prNumber !== null) seenPrs.add(c.prNumber);
  }

  const changeShipments = [...byChangeKey.values()];
  const allFinished: { id: string | null; title: string; at: string; atMs: number; url: string | null }[] =
    [];
  for (const p of input.finishedProjects) {
    const title = plainWorkTitle(p.title);
    const atMs = parseMs(p.endedAt);
    if (title && atMs !== null && atMs >= historySinceMs) {
      allFinished.push({ id: p.id, title, at: new Date(atMs).toISOString(), atMs, url: null });
    }
  }

  for (const item of page.done) {
    if (item.kind === 'settled') continue;
    const atMs = parseMs(item.at);
    const title = plainTitle(item.title);
    if (atMs === null || atMs < historySinceMs || !title) continue;
    const url = reliableUrl(item.url);
    const at = new Date(atMs).toISOString();
    if (item.kind === 'finished') {
      allFinished.push({ id: null, title, at, atMs, url });
      continue;
    }
    const sha = shaFromUrl(url);
    const pr = prNumberFromUrl(url);
    if ((sha && [...seenShas].some((s) => sameSha(s, sha))) || (pr !== null && seenPrs.has(pr))) continue;
    const topic = topicProfile(title, projectStop);
    if (changeShipments.some((c) => withinDay(parseMs(c.at), atMs) && c.topic.core === topic.core)) continue;
    changeShipments.push({
      title,
      at,
      url,
      stage: item.kind === 'beta' && betaEnabled ? 'beta' : 'landed',
      tryUrl: sha ? findBySha(deployUrls, sha) : null,
      projectId: null,
      topic,
    });
    if (sha) seenShas.add(sha);
    if (pr !== null) seenPrs.add(pr);
  }

  const finishedShipments: InternalShipment[] = [];
  for (const p of allFinished) {
    const topic = topicProfile(p.title, projectStop);
    const dupFinished = finishedShipments.some(
      (e) =>
        (!!p.id && e.projectId === p.id) || (withinDay(parseMs(e.at), p.atMs) && e.topic.core === topic.core),
    );
    if (dupFinished) continue;
    // Suppress a bare finished-project row when a landed/Beta change already reports that exact result.
    const dupOfChange = changeShipments.some((c) => {
      if (!withinDay(parseMs(c.at), p.atMs)) return false;
      if (topic.core.length >= 6 && topic.core === c.topic.core) return true;
      const shared = sharedTokenCount(topic.tokens, c.topic.tokens);
      return shared >= 2 && shared / (topic.tokens.size + c.topic.tokens.size - shared) >= 0.7;
    });
    if (dupOfChange) continue;
    finishedShipments.push({ ...p, stage: 'finished', tryUrl: null, projectId: p.id, topic });
  }

  const combined = [...changeShipments, ...finishedShipments]
    .sort(
      (a, b) =>
        (parseMs(b.at) ?? 0) - (parseMs(a.at) ?? 0) ||
        STAGE_RANK[b.stage] - STAGE_RANK[a.stage] ||
        a.title.localeCompare(b.title),
    )
    .slice(0, HISTORY_MAX);

  return {
    history: combined.map(({ title, at, url, stage, tryUrl }) => ({ title, at, url, stage, tryUrl })),
    internal: combined,
  };
}

/* Proactive signal detectors -------------------------------------------------------------------------------------- */

interface ActiveItem {
  key: string;
  kind: 'project' | 'thread' | 'handoff' | 'idea';
  title: string;
  topic: TopicProfile;
  projectId: string | null;
  threadId: string | null;
  parentThreadId: string | null;
  branch: string | null;
  prNumber: number | null;
  paths: string[];
  prFiles: string[];
  sinceMs: number;
}

function makeActiveItem(
  base: Pick<ActiveItem, 'key' | 'kind' | 'title' | 'sinceMs'> & Partial<Omit<ActiveItem, 'topic'>>,
  projectStop: ReadonlySet<string>,
): ActiveItem {
  return {
    projectId: null,
    threadId: null,
    parentThreadId: null,
    branch: null,
    prNumber: null,
    paths: [],
    prFiles: [],
    ...base,
    topic: topicProfile(base.title, projectStop),
  };
}

const projectSpecificPaths = (row: ProjectRow | undefined): string[] =>
  row
    ? specificPathsOf(row.milestones.flatMap((m) => (LANDED.includes(m.state) ? [] : (m.paths ?? []))))
    : [];

const matchOpenPr = (openPrs: readonly InsightOpenPr[], branch: string | null, prNumber: number | null) =>
  (prNumber !== null ? openPrs.find((p) => p.number === prNumber) : undefined) ??
  (branch ? openPrs.find((p) => p.branch === branch) : undefined) ??
  null;

function nonDefaultBranch(branch: string | null | undefined): string | null {
  const b = branch?.trim().toLowerCase() ?? '';
  return b && !DEFAULT_BRANCHES.has(b) ? b : null;
}

function isProjectMilestoneStalled(row: ProjectRow, now: Date, betaEnabled: boolean): boolean {
  if (row.state === 'paused') return row.pausedWhy === 'stalled';
  if (row.state !== 'running' || row.ask) return false;
  const nowMs = now.getTime();
  for (const m of row.milestones) {
    if (typeof m.handoffs.waitingForProject === 'string') continue;
    if (isLaunchCapped(m, now) || isCouncilCapped(m, now) || billingHeld(m) || landingBeside(row, m))
      continue;
    if (AT_WORK.includes(m.state)) {
      const eventMs = parseMs(typeof m.handoffs.eventAt === 'string' ? m.handoffs.eventAt : null);
      if (eventMs !== null && nowMs - eventMs >= stallLimit(m)) return true;
    } else if (betaEnabled && m.state === 'landed' && m.runtime === true) {
      const landedMs = parseMs(m.landedAt);
      if (landedMs !== null && nowMs - landedMs >= RELEASE_LATE_MS) return true;
    }
  }
  return false;
}

function isProjectRepeatedlyFailing(row: ProjectRow): boolean {
  if (row.state === 'paused' && row.pausedWhy && REPEATED_PAUSE_REASONS.has(row.pausedWhy)) return true;
  if (row.state !== 'running' && row.state !== 'paused') return false;
  return row.milestones.some(
    (m) =>
      !LANDED.includes(m.state) &&
      (restartsOf(m) >= 2 ||
        Object.values(m.fails).some((count) => (count ?? 0) >= 2) ||
        triesOf(m) >= 3 ||
        (typeof m.handoffs.landFails === 'number' && m.handoffs.landFails >= 2)),
  );
}

function isNearFinish(steps: number, done: number, phase: string | null | undefined): boolean {
  const onLast = steps > 0 && done >= steps - 1;
  if (onLast && (phase === 'gate' || phase === 'landing' || phase === 'beta')) return true;
  return steps >= 2 && done === steps - 1 && (phase === 'review' || phase === 'checks' || steps >= 3);
}

function isProjectCardAlmostDone(w: ProjectWork): boolean {
  if (w.state !== 'running' || w.needsYou || w.checks?.some((c) => c.state === 'failed')) return false;
  if (isNearFinish(w.steps, w.done, w.phase)) return true;
  return (
    w.steps <= 1 &&
    w.phase === 'checks' &&
    !!w.checks?.length &&
    w.checks.every((c) => c.state === 'passed' || c.state === 'running') &&
    w.checks.some((c) => c.state === 'passed')
  );
}

function isProjectRowAlmostDone(row: ProjectRow): boolean {
  if (row.state !== 'running' || row.ask || !row.milestones.length) return false;
  const remaining = row.milestones.filter((m) => !LANDED.includes(m.state));
  if (!remaining.length) return row.milestones.some((m) => m.state === 'landed');
  if (remaining.length > 1) return false;
  return isNearFinish(
    row.milestones.length,
    row.milestones.length - remaining.length,
    phaseOf(remaining[0] as ProjectMilestone),
  );
}

function isThreadRepeatedlyFailing(
  card: CodeThreadCard,
  record: InsightThreadRecord | undefined,
  prDetail: InsightOpenPr | null,
  nowMs: number,
): boolean {
  if (!record || record.settledAt) return false;
  const cutoff = nowMs - RETRY_WINDOW_MS;
  let fixChecks = 0;
  let dustyNudges = 0;
  for (const send of record.sends) {
    const atMs = parseMs(send.at);
    if (atMs === null || atMs < cutoff) continue;
    if (send.intent === 'fix_checks') fixChecks++;
    if (
      send.by !== 'person' &&
      (send.intent === 'fix_checks' || send.intent === 'go_on' || send.intent === 'finish')
    ) {
      dustyNudges++;
    }
  }
  const stillFailing =
    card.pullRequest?.state !== 'merged' &&
    card.stage !== 'landing' &&
    card.stage !== 'beta' &&
    !allPrChecksPassed(prDetail);
  return (fixChecks >= 2 && stillFailing) || (card.status === 'failed' && dustyNudges >= 2);
}

function isThreadStalled(card: CodeThreadCard, nowMs: number): boolean {
  if (card.status === 'working' && card.activityAt) {
    const actMs = parseMs(card.activityAt);
    if (actMs !== null && nowMs - actMs >= THREAD_WORKING_STALL_MS) return true;
  }
  if (card.state === 'handed' && card.status === 'idle' && card.pullRequest?.state !== 'merged') {
    const refMs = parseMs(card.handedAt ?? card.since);
    if (refMs !== null && nowMs - refMs >= HANDED_IDLE_STALL_MS) return true;
  }
  return false;
}

const allPrChecksPassed = (pr: InsightOpenPr | null) =>
  !!pr &&
  !pr.draft &&
  pr.checks.length > 0 &&
  pr.checks.every((s) => s === 'passed' || s === 'skipped') &&
  pr.checks.some((s) => s === 'passed');

function isCardStalledFallback(w: ProjectWork, nowMs: number): boolean {
  if (w.state !== 'running' || w.needsYou) return false;
  if (w.live && w.activityAt !== null && (parseMs(w.activityAt) ?? nowMs) <= nowMs - PROJECT_LIVE_STALL_MS) {
    return true;
  }
  const phaseMs = parseMs(w.phaseAt);
  if (phaseMs === null) return false;
  if (!w.live && (w.phase === 'checks' || w.phase === 'gate' || w.phase === 'landing')) {
    return nowMs - phaseMs >= PROJECT_PHASE_STALL_MS;
  }
  return w.phase === 'beta' && nowMs - phaseMs >= RELEASE_LATE_MS;
}

function isHandoffAlmostDone(
  w: CodeProjectResponse['work']['chat'][number],
  h: Handoff | null,
  prDetail: InsightOpenPr | null,
): boolean {
  if (w.stage === 'landing' || w.stage === 'beta' || h?.stage === 'merged' || allPrChecksPassed(prDetail)) {
    return true;
  }
  return (
    h?.stage === 'checks' &&
    !!h.checks?.runs.length &&
    h.checks.failing === null &&
    h.checks.runs.every((r) => r.state === 'passed' || r.state === 'skipped') &&
    h.checks.runs.some((r) => r.state === 'passed')
  );
}

function itemsOverlap(a: ActiveItem, b: ActiveItem): boolean {
  const relatedThreads =
    (!!a.threadId && a.threadId === b.parentThreadId) ||
    (!!b.threadId && b.threadId === a.parentThreadId) ||
    (!!a.parentThreadId && a.parentThreadId === b.parentThreadId);
  if (a.key === b.key || (a.projectId && a.projectId === b.projectId) || relatedThreads) return false;

  if (a.kind !== 'idea' && b.kind !== 'idea') {
    if (a.branch && a.branch === b.branch) return true;
    if (a.prNumber !== null && a.prNumber === b.prNumber) return true;
    if (a.paths.some((pA) => b.paths.some((pB) => pathsOverlap(pA, pB)))) return true;
    if (
      a.prFiles.length > 0 &&
      b.prFiles.length > 0 &&
      a.prFiles.length <= SPECIFIC_FILES_LOCAL_MAX &&
      b.prFiles.length <= SPECIFIC_FILES_LOCAL_MAX
    ) {
      const setB = new Set(b.prFiles);
      const shared = a.prFiles.filter((f) => setB.has(f)).length;
      if (shared >= 2 || (shared >= 1 && shared / Math.min(a.prFiles.length, b.prFiles.length) >= 0.5))
        return true;
    }
  }
  return titlesMatchStrongly(a.topic, b.topic);
}

function connectedComponents<T>(items: readonly T[], linked: (a: T, b: T) => boolean): T[][] {
  const visited = new Array<boolean>(items.length).fill(false);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    if (visited[i]) continue;
    visited[i] = true;
    const queue = [i];
    const group: T[] = [];
    while (queue.length) {
      const cur = items[queue.shift() as number] as T;
      group.push(cur);
      for (let j = 0; j < items.length; j++) {
        if (!visited[j] && linked(cur, items[j] as T)) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    out.push(group);
  }
  return out;
}

function looksLikeBugFix(c: InsightChangeRow): boolean {
  if (c.kind === 'fix') return true;
  if (c.kind === 'feature' || c.kind === 'other') return false;
  if (kindOfSignals({ bugfixWork: false, labels: c.labels, titles: [c.prTitle, c.title] })?.kind === 'fix') {
    return true;
  }
  return FIX_VERB_PREFIX.test(stripMergeWords(c.prTitle ?? '') || stripMergeWords(c.title));
}

function detectRecurringBugs(input: InsightsInput, projectStop: ReadonlySet<string>): ProjectSignal[] {
  const sinceMs = input.now.getTime() - HISTORY_DAYS * DAY_MS;
  type BugFix = {
    id: string;
    landed: boolean;
    title: string;
    topic: TopicProfile;
    files: string[];
    atMs: number;
  };
  const fixes: BugFix[] = [];
  const seenShas = new Set<string>();
  const seenPrs = new Set<number>();

  for (const c of input.changes) {
    const atMs = c.landedAt.getTime();
    const sha = c.sha.toLowerCase();
    if (
      atMs < sinceMs ||
      !looksLikeBugFix(c) ||
      seenShas.has(sha) ||
      (c.prNumber !== null && seenPrs.has(c.prNumber))
    )
      continue;
    seenShas.add(sha);
    if (c.prNumber !== null) seenPrs.add(c.prNumber);
    const title = plainChangeTitle(c.prTitle, c.title);
    fixes.push({
      id: `sha:${sha}`,
      landed: true,
      title,
      topic: topicProfile(title, projectStop),
      files: localSpecificPaths(c.paths),
      atMs,
    });
  }

  const activeFixCores = new Set<string>();
  const pushActiveFix = (id: string, rawTitle: string | null, files: string[], atMs: number) => {
    const title = plainWorkTitle(rawTitle);
    if (!title) return;
    const topic = topicProfile(title, projectStop);
    if (activeFixCores.has(topic.core)) return;
    activeFixCores.add(topic.core);
    fixes.push({
      id,
      landed: false,
      title,
      topic,
      files: files.length <= SPECIFIC_FILES_LOCAL_MAX ? files : [],
      atMs,
    });
  };
  for (const p of input.openProjects) {
    if (
      (p.state === 'running' || p.state === 'paused') &&
      p.milestones.some((m) => !LANDED.includes(m.state) && m.stages.includes('bugfix'))
    ) {
      pushActiveFix(`project:${p.id}`, p.title, projectSpecificPaths(p), p.updatedAt.getTime());
    }
  }
  for (const t of input.threads) {
    if (!t.settledAt && t.workKind === 'bugfix')
      pushActiveFix(`thread:${t.threadId}`, t.title, [], t.updatedAt.getTime());
  }
  if (fixes.length < 2) return [];

  const fileCounts = new Map<string, number>();
  for (const f of fixes) for (const file of f.files) fileCounts.set(file, (fileCounts.get(file) ?? 0) + 1);
  const hotspots = new Set([...fileCounts.entries()].filter(([, n]) => n >= 3).map(([file]) => file));

  const linked = (a: BugFix, b: BugFix) => {
    if (a.id === b.id) return false;
    if (titlesMatchStrongly(a.topic, b.topic)) return true;
    if (!a.files.length || !b.files.length) return false;
    const setB = new Set(b.files);
    const shared = a.files.filter((f) => setB.has(f));
    return (
      shared.length > 0 &&
      (shared.some((f) => hotspots.has(f)) || sharedTokenCount(a.topic.tokens, b.topic.tokens) >= 2)
    );
  };

  // A recurring bug requires at least one prior landed fix (two concurrent active fixes are overlap, not recurrence).
  return connectedComponents(fixes, linked)
    .filter((g) => g.length >= 2 && g.some((item) => item.landed))
    .sort(
      (a, b) => b.length - a.length || Math.max(...b.map((x) => x.atMs)) - Math.max(...a.map((x) => x.atMs)),
    )
    .flatMap((group) => {
      const titles = distinctTitles([...group].sort((a, b) => b.atMs - a.atMs).map((x) => x.title));
      return titles.length ? [{ kind: 'recurring' as const, titles }] : [];
    });
}

/** Fairly ranks candidate signals to at most `SIGNALS_MAX`: one per present kind first, then by priority order. */
function selectTopSignals(byKind: ReadonlyMap<ProjectSignalKind, ProjectSignal[]>): ProjectSignal[] {
  const out: ProjectSignal[] = [];
  const used = new Set<string>();
  const pushUnique = (s: ProjectSignal) => {
    if (out.length >= SIGNALS_MAX) return;
    const titles = s.titles
      .map((t) => plainTitle(t))
      .filter((t): t is string => t !== null)
      .slice(0, SIGNAL_TITLES_MAX);
    if (!titles.length) return;
    const key = `${s.kind}:${titles.map((t) => t.toLowerCase()).join('\0')}`;
    if (used.has(key)) return;
    used.add(key);
    out.push({ kind: s.kind, titles });
  };

  for (const kind of SIGNAL_ORDER) {
    const first = byKind.get(kind)?.[0];
    if (first) pushUnique(first);
  }
  for (const kind of SIGNAL_ORDER) {
    for (const s of byKind.get(kind)?.slice(1) ?? []) {
      if (out.length >= SIGNALS_MAX) break;
      pushUnique(s);
    }
  }
  return out;
}

/* Pure orchestrator ----------------------------------------------------------------------------------------------- */

/** Computes proactive signals and recent shipping history from gathered project data. Pure. */
export function buildProjectInsights(input: InsightsInput): {
  signals: ProjectSignal[];
  history: ProjectShipment[];
} {
  const { page, now, openProjects: openRows, threads, handoffs, openPrs } = input;
  const nowMs = now.getTime();
  const projectStop = topicProfile(page.project.name).tokens;
  const { history, internal: shipped } = buildShippingHistory(input, projectStop);

  const byKind = new Map<ProjectSignalKind, ProjectSignal[]>(SIGNAL_ORDER.map((k) => [k, []]));
  const addSignal = (kind: ProjectSignalKind, titles: string[]) => byKind.get(kind)?.push({ kind, titles });

  const projectById = new Map(openRows.map((p) => [p.id, p]));
  const projectByPlace = new Map(
    openRows.filter((p) => p.threadRootId !== null).map((p) => [`${p.conversationId}\0${p.threadRootId}`, p]),
  );
  const threadById = new Map(threads.map((t) => [t.threadId, t]));
  const handoffByPlace = new Map(
    handoffs.map((h) => [`${h.conversationId}\0${h.rootId ?? ''}\0${h.title.toLowerCase()}`, h]),
  );
  const handoffByConvRoot = groupMap(
    handoffs,
    (h) => `${h.conversationId}\0${h.rootId ?? ''}`,
    (h) => h,
  );
  const findHandoff = (w: CodeProjectResponse['work']['chat'][number]): Handoff | null => {
    const k = `${w.conversationId}\0${w.rootId ?? ''}`;
    const exact = handoffByPlace.get(`${k}\0${w.title.toLowerCase()}`);
    if (exact) return exact;
    const list = handoffByConvRoot.get(k) ?? [];
    return list.length === 1 ? (list[0] ?? null) : null;
  };

  // Track items already flagged as repeated or stalled so lifecycle signals never contradict each other.
  const troubled = new Set<string>();
  const activeItems: ActiveItem[] = [];
  const dustyPlaces = new Set<string>();
  const flagTroubled = (key: string, kind: 'repeated' | 'stalled', title: string) => {
    troubled.add(key);
    addSignal(kind, [title]);
  };
  const pushActive = (
    key: string,
    kind: ActiveItem['kind'],
    title: string,
    sinceMs: number,
    extra: Partial<Omit<ActiveItem, 'key' | 'kind' | 'title' | 'sinceMs' | 'topic'>> = {},
  ) => activeItems.push(makeActiveItem({ key, kind, title, sinceMs, ...extra }, projectStop));

  // 1. Dusty's projects on this code project.
  for (const w of page.work.dusty) {
    const title = plainWorkTitle(w.title);
    if (!title) continue;
    const key = `project:${w.id}`;
    if (w.rootId) dustyPlaces.add(`${w.conversationId}\0${w.rootId}`);
    const row = projectById.get(w.id);
    if (w.phase !== 'beta') {
      pushActive(key, 'project', title, parseMs(w.activityAt ?? w.thread?.since ?? w.pausedAt) ?? nowMs, {
        projectId: w.id,
        paths: projectSpecificPaths(row),
      });
    }
    if (row ? isProjectRepeatedlyFailing(row) : w.state === 'paused' && w.control === 'tryAgain') {
      flagTroubled(key, 'repeated', title);
    } else if (
      row ? isProjectMilestoneStalled(row, now, page.project.beta) : isCardStalledFallback(w, nowMs)
    ) {
      flagTroubled(key, 'stalled', title);
    } else if (isProjectCardAlmostDone(w)) {
      addSignal('almost', [title]);
    }
  }

  // 2. Handed threads and top-level own threads (subagent helpers under a parent are never separate work).
  const threadCards = [...page.work.handed, ...ownTop(page.work.own, page.work.handed)];
  const seenThreadIds = new Set<string>();
  for (const card of threadCards) {
    if (seenThreadIds.has(card.threadId)) continue;
    seenThreadIds.add(card.threadId);
    const title = plainWorkTitle(card.title);
    if (!title) continue;
    const key = `thread:${card.threadId}`;
    const openPrNumber = card.pullRequest?.state === 'open' ? card.pullRequest.number : null;
    const prDetail = matchOpenPr(openPrs, card.branch, openPrNumber);
    if (card.pullRequest?.state !== 'merged') {
      pushActive(key, 'thread', title, parseMs(card.activityAt ?? card.since) ?? nowMs, {
        threadId: card.threadId,
        parentThreadId: card.parentThreadId,
        branch: nonDefaultBranch(card.branch),
        prNumber: openPrNumber,
        prFiles: specificPathsOf(prDetail?.files),
      });
    }
    if (isThreadRepeatedlyFailing(card, threadById.get(card.threadId), prDetail, nowMs))
      flagTroubled(key, 'repeated', title);
    else if (isThreadStalled(card, nowMs)) flagTroubled(key, 'stalled', title);
    else if (
      card.status !== 'failed' &&
      card.status !== 'waiting' &&
      (card.stage === 'landing' || card.stage === 'beta' || allPrChecksPassed(prDetail))
    ) {
      addSignal('almost', [title]);
    }
  }

  // 3. Jobs and projects from Chat.
  for (const w of page.work.chat) {
    if (w.rootId && dustyPlaces.has(`${w.conversationId}\0${w.rootId}`)) continue;
    const title = plainWorkTitle(w.title);
    if (!title) continue;
    const placeKey = `${w.conversationId}\0${w.rootId ?? ''}`;
    const key = `chat:${w.kind}:${placeKey}:${title.toLowerCase()}`;

    if (w.kind === 'project') {
      const row = w.rootId ? projectByPlace.get(placeKey) : undefined;
      if ((w.live || row) && w.stage !== 'beta') {
        pushActive(key, 'project', title, parseMs(w.since) ?? nowMs, {
          projectId: row?.id ?? null,
          paths: projectSpecificPaths(row),
        });
      }
      if (row && isProjectRepeatedlyFailing(row)) flagTroubled(key, 'repeated', title);
      else if (row && isProjectMilestoneStalled(row, now, page.project.beta))
        flagTroubled(key, 'stalled', title);
      else if (
        (row && isProjectRowAlmostDone(row)) ||
        (!row && w.live && !w.needsYou && (w.stage === 'landing' || w.stage === 'beta'))
      ) {
        addSignal('almost', [title]);
      }
      continue;
    }

    const h = findHandoff(w);
    const pr = h?.pullRequest;
    const openPrNumber = pr && (pr.state === 'open' || pr.state === 'draft') ? pr.number : null;
    const prDetail = matchOpenPr(openPrs, h?.branch ?? null, openPrNumber);
    if (w.live && w.stage !== 'beta' && pr?.state !== 'merged') {
      pushActive(key, 'handoff', title, parseMs(w.since) ?? nowMs, {
        threadId: h?.id ?? null,
        branch: nonDefaultBranch(h?.branch),
        prNumber: openPrNumber,
        prFiles: specificPathsOf([
          ...(prDetail?.files ?? []),
          ...(h?.changes?.files.map((f) => f.path) ?? []),
          ...(h?.touchedFiles?.map((f) => f.path) ?? []),
        ]),
      });
    }
    if (h?.checks && h.checks.attempts >= 2 && (h.checks.failing !== null || h.outcome === 'failed')) {
      flagTroubled(key, 'repeated', title);
      continue;
    }
    const waiting = w.needsYou || h?.state === 'asked' || h?.state === 'needs_ok';
    const sinceMs = parseMs(h?.since ?? w.since);
    if (w.live && !waiting && sinceMs !== null && nowMs - sinceMs >= HANDOFF_STALL_MS) {
      flagTroubled(key, 'stalled', title);
    } else if (w.live && !waiting && isHandoffAlmostDone(w, h, prDetail)) {
      addSignal('almost', [title]);
    }
  }

  // 4. Multiple failed/stopped threads on the same topic over the last 7 days.
  const failedCutoff = nowMs - RETRY_WINDOW_MS;
  const failedPool: { key: string; title: string; topic: TopicProfile; atMs: number }[] = [];
  const failedSeen = new Set<string>();
  const addFailed = (threadId: string, rawTitle: string | null, atMs: number | null) => {
    if (failedSeen.has(threadId) || atMs === null || atMs < failedCutoff) return;
    const title = plainWorkTitle(rawTitle);
    if (!title) return;
    failedSeen.add(threadId);
    failedPool.push({ key: `thread:${threadId}`, title, topic: topicProfile(title, projectStop), atMs });
  };
  for (const c of threadCards)
    if (c.status === 'failed') addFailed(c.threadId, c.title, parseMs(c.activityAt ?? c.since) ?? nowMs);
  for (const t of threads)
    if (!t.settledAt && t.quietReason === 'stopped')
      addFailed(t.threadId, t.title, (t.quietSince ?? t.updatedAt).getTime());
  for (const q of page.settle.quiet)
    if (q.reason === 'stopped') addFailed(q.threadId, q.title, parseMs(q.quietSince));
  for (const group of connectedComponents(
    failedPool,
    (a, b) => a.key !== b.key && titlesMatchStrongly(a.topic, b.topic),
  )) {
    if (group.length < 2 || group.some((item) => troubled.has(item.key))) continue;
    const newest = [...group].sort((a, b) => b.atMs - a.atMs)[0];
    if (newest) addSignal('repeated', [newest.title]);
  }

  // 5. Open ideas likely already shipped (`covered`).
  const coveredIdeaIds = new Set<string>();
  for (const idea of page.ideas) {
    const ideaTitle = plainWorkTitle(idea.title);
    if (!ideaTitle) continue;
    const ideaTopic = topicProfile(ideaTitle, projectStop);
    let best: { item: InternalShipment; score: number } | null = null;
    for (const s of shipped) {
      if (s.projectId && s.projectId === idea.projectId) continue;
      const score = ideaCoverageScore(ideaTopic, s.topic, s.whatsNewTokens);
      if (score > 0 && (!best || score > best.score || (score === best.score && s.at > best.item.at))) {
        best = { item: s, score };
      }
    }
    if (!best) continue;
    coveredIdeaIds.add(idea.projectId);
    addSignal(
      'covered',
      ideaTitle.toLowerCase() === best.item.title.toLowerCase() ? [ideaTitle] : [ideaTitle, best.item.title],
    );
  }

  // 6. Duplicate work (`overlap`): active-vs-active first, plus uncovered ideas overlapping active work or each other.
  for (const idea of page.ideas) {
    if (coveredIdeaIds.has(idea.projectId)) continue;
    const title = plainWorkTitle(idea.title);
    if (title) {
      pushActive(`idea:${idea.projectId}`, 'idea', title, parseMs(idea.at) ?? nowMs, {
        projectId: idea.projectId,
      });
    }
  }
  const overlapGroups = connectedComponents(activeItems, itemsOverlap)
    .filter((g) => g.length >= 2)
    .sort(
      (a, b) =>
        b.filter((x) => x.kind !== 'idea').length - a.filter((x) => x.kind !== 'idea').length ||
        b.length - a.length,
    );
  for (const group of overlapGroups) {
    const ordered = [...group].sort(
      (a, b) =>
        Number(a.kind === 'idea') - Number(b.kind === 'idea') ||
        b.sinceMs - a.sinceMs ||
        a.title.localeCompare(b.title),
    );
    const distinct = distinctTitles(ordered.map((x) => x.title));
    addSignal('overlap', distinct.length >= 2 ? distinct : ordered.slice(0, 2).map((item) => item.title));
  }

  // 7. Recurring bugs (`recurring`).
  for (const signal of detectRecurringBugs(input, projectStop)) addSignal('recurring', signal.titles);

  return { signals: selectTopSignals(byKind), history };
}

/* Bounded local Postgres reads ------------------------------------------------------------------------------------ */

function projectTouchesCodeProject(p: ProjectRow, t3ProjectId: string, repo: string | null): boolean {
  if (p.t3ProjectId === t3ProjectId || p.milestones.some((m) => m.t3ProjectId === t3ProjectId)) return true;
  if (!p.t3ProjectId && repo) {
    const lower = repo.toLowerCase();
    return p.repo?.toLowerCase() === lower || p.milestones.some((m) => m.repo?.toLowerCase() === lower);
  }
  return false;
}

async function loadRecentChanges(
  db: Db,
  burrowId: string,
  githubRepoId: number,
  since: Date,
): Promise<InsightChangeRow[]> {
  return db
    .select()
    .from(repoChanges)
    .where(
      and(
        eq(repoChanges.burrowId, burrowId),
        eq(repoChanges.githubRepoId, githubRepoId),
        gte(repoChanges.landedAt, since),
      ),
    )
    .orderBy(desc(repoChanges.landedAt))
    .limit(CHANGES_QUERY_MAX);
}

async function loadRecentThreads(
  db: Db,
  burrowId: string,
  codeProjectId: string,
  t3ProjectId: string,
  connectionId: string | null,
  since: Date,
): Promise<InsightThreadRecord[]> {
  const unlinkedOnT3 = connectionId
    ? and(
        isNull(codeProjectThreads.codeProjectId),
        eq(codeProjectThreads.connectionId, connectionId),
        eq(codeProjectThreads.t3ProjectId, t3ProjectId),
      )
    : and(isNull(codeProjectThreads.codeProjectId), eq(codeProjectThreads.t3ProjectId, t3ProjectId));
  return db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.burrowId, burrowId),
        gte(codeProjectThreads.updatedAt, since),
        or(eq(codeProjectThreads.codeProjectId, codeProjectId), unlinkedOnT3),
      ),
    )
    .orderBy(desc(codeProjectThreads.updatedAt))
    .limit(THREADS_QUERY_MAX);
}

async function loadOpenPrDetails(
  db: Db,
  burrowId: string,
  repo: string | null,
  branches: readonly string[],
  prNumbers: readonly number[],
): Promise<InsightOpenPr[]> {
  if (!repo || (!branches.length && !prNumbers.length)) return [];
  const uniqueBranches = [...new Set(branches)].slice(0, 50);
  const uniqueNumbers = [...new Set(prNumbers)].slice(0, 50);
  const matcher =
    uniqueBranches.length && uniqueNumbers.length
      ? or(inArray(pullRequests.branch, uniqueBranches), inArray(pullRequests.number, uniqueNumbers))
      : uniqueBranches.length
        ? inArray(pullRequests.branch, uniqueBranches)
        : inArray(pullRequests.number, uniqueNumbers);

  const prs = await db
    .select({
      id: pullRequests.id,
      number: pullRequests.number,
      branch: pullRequests.branch,
      draft: pullRequests.draft,
    })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(
      and(
        eq(pullRequests.burrowId, burrowId),
        sql`lower(${repos.fullName}) = lower(${repo})`,
        eq(pullRequests.state, 'open'),
        matcher,
      ),
    )
    .orderBy(desc(pullRequests.openedAt))
    .limit(50);
  if (!prs.length) return [];

  const prIds = prs.map((p) => p.id);
  const [files, checks] = await Promise.all([
    db
      .select({ prId: prFiles.prId, path: prFiles.path })
      .from(prFiles)
      .where(inArray(prFiles.prId, prIds))
      .orderBy(asc(prFiles.position))
      .limit(PR_DETAILS_QUERY_MAX),
    db
      .select({ prId: prChecks.prId, state: prChecks.state })
      .from(prChecks)
      .where(inArray(prChecks.prId, prIds))
      .orderBy(asc(prChecks.position))
      .limit(PR_DETAILS_QUERY_MAX),
  ]);
  const filesByPr = groupMap(
    files,
    (f) => f.prId,
    (f) => f.path,
  );
  const checksByPr = groupMap(
    checks,
    (c) => c.prId,
    (c) => c.state,
  );
  return prs.map((pr) => ({
    number: pr.number,
    branch: pr.branch,
    draft: pr.draft,
    files: filesByPr.get(pr.id) ?? [],
    checks: checksByPr.get(pr.id) ?? [],
  }));
}

/**
 * Computes proactive suggestions (`signals`) and recent multi-day shipping history (`history`) for one code project
 * from bounded local database reads only (no external network requests, no AI model calls).
 */
export async function projectInsights(
  services: Services,
  burrowId: string,
  page: CodeProjectResponse,
): Promise<{ signals: ProjectSignal[]; history: ProjectShipment[] }> {
  const db = services.db;
  const now = services.clock();
  const nowMs = now.getTime();
  const row = await codeProjectRow(db, burrowId, page.project.id);
  const repo = page.project.repo ?? row?.repo ?? null;

  const activeThreads = [...page.work.handed, ...ownTop(page.work.own, page.work.handed)];
  const activeBranches = activeThreads.flatMap((t) => (t.branch ? [t.branch] : []));
  const activePrNumbers = activeThreads.flatMap((t) =>
    t.pullRequest?.state === 'open' ? [t.pullRequest.number] : [],
  );

  const [changes, finishedProjects, allOpenProjects, threads, openPrs, deploys] = await Promise.all([
    row?.githubRepoId != null
      ? loadRecentChanges(db, burrowId, row.githubRepoId, new Date(nowMs - CHANGES_LOOKBACK_DAYS * DAY_MS))
      : Promise.resolve<InsightChangeRow[]>([]),
    finishedOnT3(db, burrowId, page.project.t3ProjectId, new Date(nowMs - HISTORY_DAYS * DAY_MS)),
    openProjects(db, burrowId),
    loadRecentThreads(
      db,
      burrowId,
      page.project.id,
      page.project.t3ProjectId,
      row?.connectionId ?? null,
      new Date(nowMs - THREAD_LOOKBACK_DAYS * DAY_MS),
    ),
    loadOpenPrDetails(db, burrowId, repo, activeBranches, activePrNumbers),
    repo
      ? deploymentsPage(db, burrowId, { limit: DEPLOYMENTS_QUERY_MAX }).then((r) => r.deployments)
      : Promise.resolve<Deployment[]>([]),
  ]);

  const matchingOpenProjects = allOpenProjects.filter((p) =>
    projectTouchesCodeProject(p, page.project.t3ProjectId, repo),
  );
  const whombatThreadIds =
    row && page.work.chat.some((w) => w.kind === 'handoff')
      ? threads.filter((t) => t.origin === 'whombat').map((t) => t.threadId)
      : [];
  const handoffs =
    row && whombatThreadIds.length
      ? await threadHandoffs(db, burrowId, row.connectionId, whombatThreadIds, now)
      : [];

  return buildProjectInsights({
    page,
    now,
    githubWeb: webOf(services.github.adapter),
    buildSha: buildFacts(services).buildSha,
    changes,
    finishedProjects,
    openProjects: matchingOpenProjects,
    threads,
    handoffs,
    openPrs,
    deployments: deploys,
  });
}
