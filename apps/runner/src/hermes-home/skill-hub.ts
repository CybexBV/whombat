/**
 * The skill hub in the runner (`docs/decisions/hermes-skills.md`): search, preview, install, the update check,
 * update and uninstall of skills from the official catalog the release ships, Hermes's trusted GitHub repositories and
 * skills.sh, with the inputs, answers and records Hermes 1.0.2's hub and Whombat's plugin had (`hermes_skills.py`'s
 * `hub-*` steps), so the skills folder, its lock and the settings that read them don't change.
 *
 * Every download is written to a staging folder beside the skills folder, scanned there by Digger's copy of Hermes's
 * guard, and judged by Hermes's install policy with the stricter of two trusts (the scan's and the source's), never
 * forced: anything but a plain allow is refused, and a scan that can't run refuses too. Only then is the folder moved
 * into place in one rename; the lock is written after it, and a failure puts back what was there. An update refuses to
 * replace a skill changed here unless asked to. GitHub is always asked without a sign-in.
 *
 * The caller holds the skills folder's lock for install, update and uninstall (`withSkills`).
 */
import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, posix, relative, sep } from 'node:path';
import {
  evaluateSkillInstallPolicy,
  type scanSkillDirectory,
  skillFolders,
  skillNameOf,
} from '@whombat/agent-runtime';
import { type HermesHomeContext, HermesHomeError } from './context';
import { GitHubSource, mapLimit } from './skill-hub-github';
import { type HubFetch, HubHttp } from './skill-hub-http';
import {
  appendAudit,
  installedEntry,
  readLock,
  recordInstall,
  recordInstalledUsage,
  recordUninstall,
} from './skill-hub-lock';
import {
  ALLOWED_REPOS,
  ALLOWED_TAPS,
  bundleContentHash,
  contentDigest,
  contentHash,
  dedupeByTrust,
  githubRepo,
  type HubSource,
  pyIsoNow,
  rankOf,
  type SkillBundle,
  type SkillMeta,
  SOURCES,
  sourceOf,
  sourceUrlForBundle,
  trustOfSource,
  validateBundlePath,
  validateParentPath,
  validateSkillName,
} from './skill-hub-models';
import { beginHubChange, recoverHubChange, resolveInstallPath } from './skill-hub-recovery';
import { type HubSourceAdapter, IndexSource, OfficialSource, SkillsShSource } from './skill-hub-sources';
import { scanDownload } from './skill-scan';
import { makeWritable } from './skills-folder';
import { readBundledManifest, stagingDir } from './skills-state';

/** The six steps this file answers. */
export const HUB_STEPS = [
  'hub-search',
  'hub-inspect',
  'hub-install',
  'hub-check',
  'hub-update',
  'hub-uninstall',
] as const;
export type HubStep = (typeof HUB_STEPS)[number];

/** Seconds a step may spend on the network (an input's `timeout` overrides it, up to 600). */
const BUDGETS_S: Readonly<Record<string, number>> = {
  'hub-search': 20,
  'hub-inspect': 60,
  'hub-install': 90,
  'hub-check': 60,
  'hub-update': 90,
};
/** The most an index miss waits for skills.sh to answer instead. */
const INDEX_MISS_FALLBACK_MS = 8_000;
/** Scanned by Digger's port of Hermes's guard; recorded in the lock's scan provenance. */
const SCANNER_VERSION = 'whombat-digger-skills-scan';
/** Findings Hermes notes but doesn't count against a community skill's own documents. */
const DOC_NOTE_IDS = new Set(['sudo_usage', 'bind_all_interfaces']);
const SKILLS_SH_PREFIXES = ['skills-sh/', 'skills.sh/', 'skils-sh/', 'skils.sh/'];
const REFUSED_PREFIXES = ['clawhub/', 'lobehub/', 'browse-sh/', 'well-known:', 'http://', 'https://'];
/** Identifiers that name Hermes's own copy of a built-in (`bundled_skill_for_install`). */
const OWN_REPO_PREFIXES = ['nousresearch/hermes-agent/skills/', 'skills-sh/nousresearch/hermes-agent/'];
const CATEGORY = /^[a-z][a-z0-9_/-]*$/;
const CHECK_PARALLEL = 3;

type ScanResult = Awaited<ReturnType<typeof scanSkillDirectory>>;
type Finding = ScanResult['findings'][number];
type TrustLevel = ScanResult['trustLevel'];

const invalid = (m: string) => new HermesHomeError('invalid', m);
const notFound = (m: string) => new HermesHomeError('not_found', m);
const conflict = (m: string) => new HermesHomeError('conflict', m);
const blocked = (m: string) => new HermesHomeError('blocked', m);
const unavailable = (m: string) => new HermesHomeError('unavailable', m);
const failed = (m: string) => new HermesHomeError('failed', m);
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const exists = async (p: string) => !!(await lstat(p).catch(() => null));
const isDir = async (p: string) => !!(await stat(p).catch(() => null))?.isDirectory();

export interface HubStepOptions {
  /** The release's optional skills (the `official` source). */
  optionalDir: string;
  /** The network (tests hand in their own); default `fetch`. */
  fetch?: HubFetch;
}

/** One hub step: its answer as the plugin gave it, or a `HermesHomeError`. */
export function hubStep(
  ctx: HermesHomeContext,
  step: string,
  input: Record<string, unknown>,
  optionalDir: string,
): Promise<unknown> {
  return hubStepWith(ctx, step, input, { optionalDir });
}

export async function hubStepWith(
  ctx: HermesHomeContext,
  step: string,
  input: Record<string, unknown>,
  options: HubStepOptions,
): Promise<unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw invalid('The input must be a JSON object.');
  const stop = new AbortController();
  const http = new HubHttp({
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    signal: stop.signal,
    cacheDir: join(ctx.skillsState, 'hub', 'cache'),
  });
  const hub = new Hub(ctx, http, options.optionalDir);
  try {
    switch (step) {
      case 'hub-search':
        return await hub.search(input);
      case 'hub-inspect':
        return await hub.inspect(input);
      case 'hub-install':
        return await hub.install(input);
      case 'hub-uninstall':
        return await hub.uninstall(input);
      case 'hub-check':
        return await hub.check(input);
      case 'hub-update':
        return await hub.update(input);
      default:
        throw invalid(`Unknown step ${JSON.stringify(step)}; one of ${HUB_STEPS.join(', ')}.`);
    }
  } catch (err) {
    if (err instanceof HermesHomeError) throw err;
    ctx.log('warn', `skills · hub ${step} failed: ${message(err)}`);
    throw failed(message(err).slice(0, 900));
  } finally {
    // Whatever a source still has under way (one that didn't answer in time) stops with the step.
    stop.abort();
  }
}

/* Inputs ---------------------------------------------------------------------------------------------------------- */

function budgetOf(input: Record<string, unknown>, step: string): number {
  const value = input.timeout ?? BUDGETS_S[step] ?? 60;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 600)
    throw invalid('timeout must be a number of seconds up to 600.');
  return value;
}

function identifierOf(input: Record<string, unknown>): string {
  const v = input.identifier;
  if (typeof v !== 'string' || !v.trim()) throw invalid('identifier must name a skill of the hub.');
  return v.trim();
}

function nameOf(input: Record<string, unknown>): string {
  const v = input.name;
  if (typeof v !== 'string' || !v.trim() || v.includes('/') || v === '.' || v === '..')
    throw invalid('name must be a skill’s name.');
  return v.trim();
}

function categoryOf(input: Record<string, unknown>): string | null {
  const v = input.category;
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !CATEGORY.test(v) || v.split('/').includes('..'))
    throw invalid('category must be a folder name in lower case (letters, digits, - and _).');
  return v.replace(/^\/+|\/+$/g, '');
}

/** Which source an identifier belongs to; `invalid` for any other (ClawHub, LobeHub, links, other repositories). */
export function route(identifier: string): HubSource {
  const ident = identifier.trim();
  const low = ident.toLowerCase();
  if (!ident || ident.split('/').some((s) => s === '.' || s === '..'))
    throw invalid('identifier must name a skill of the hub.');
  if (low.startsWith('official/')) return 'official';
  if (SKILLS_SH_PREFIXES.some((p) => low.startsWith(p))) return 'skills-sh';
  if (!REFUSED_PREFIXES.some((p) => low.startsWith(p)) && !low.includes('://')) {
    const repo = githubRepo(ident);
    if (repo && ALLOWED_REPOS.has(repo)) return 'github';
  }
  throw invalid('Skills come only from the official catalog, trusted GitHub repositories and skills.sh.');
}

/** Where an official skill sits in its catalog is where it installs; others install at the top. */
const defaultCategory = (bundle: SkillBundle) =>
  bundle.source === 'official' ? bundle.identifier.split('/').slice(1, -1).join('/') : '';

/** A search or preview row (`_meta_row`). */
function metaRow(meta: SkillMeta) {
  const installs = meta.extra.installs;
  return {
    source: sourceOf(meta.source),
    identifier: meta.identifier,
    name: meta.name,
    description: meta.description || '',
    trust: meta.trust,
    repo: meta.repo || null,
    path: meta.path || null,
    installs: typeof installs === 'number' && Number.isInteger(installs) ? installs : null,
  };
}

/** A finding as Hermes writes it. */
const pyFinding = (f: Finding) => ({
  pattern_id: f.patternId,
  severity: f.severity,
  category: f.category,
  file: f.file,
  line: f.line,
  match: f.match,
  description: f.description,
});

/** A sudo or all-interfaces line in a community skill's own documents is informational (Hermes's `_community_note`). */
function communityNote(f: Finding): Finding {
  if (
    (f.severity === 'critical' || f.severity === 'high') &&
    DOC_NOTE_IDS.has(f.patternId) &&
    f.file.toLowerCase().endsWith('.md')
  )
    return {
      ...f,
      severity: 'medium',
      description: `${f.description} (not executed on install; informational)`,
    };
  return f;
}

/** Hermes's verdict: a critical finding is dangerous, a high one caution, else safe. */
function verdictOf(findings: readonly Finding[]): ScanResult['verdict'] {
  if (findings.some((f) => f.severity === 'critical')) return 'dangerous';
  return findings.some((f) => f.severity === 'high') ? 'caution' : 'safe';
}

const asTrust = (t: string): TrustLevel =>
  t === 'builtin' || t === 'trusted' || t === 'community' || t === 'agent-created' ? t : 'community';

/** Every file below a folder, `/`-separated and sorted, with its size. */
async function listFiles(dir: string): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = [];
  const walk = async (d: string, rel: string): Promise<void> => {
    const entries: Dirent[] = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const abs = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(abs, r);
      else if (e.isFile()) out.push({ path: r, size: (await stat(abs)).size });
    }
  };
  await walk(dir, '');
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Folders directly below `dir` that hold a skill somewhere (a category's, `_category_skill_dirs`). */
async function categorySkillDirs(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[])) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const child = join(dir, e.name);
    if (
      (await stat(join(child, 'SKILL.md')).catch(() => null))?.isFile() ||
      (await skillFolders(child, 6)).length
    )
      out.push(e.name);
  }
  return out.sort();
}

/** `conflict` when installing at `installDir` would harm other skills (`_check_install_target`). */
async function checkInstallTarget(root: string, installDir: string): Promise<void> {
  for (let at = dirname(installDir); at !== root && at.startsWith(`${root}${sep}`); at = dirname(at))
    if ((await stat(join(at, 'SKILL.md')).catch(() => null))?.isFile())
      throw conflict(`“${basename(at)}” is a skill, not a category; choose another category.`);
  const info = await lstat(installDir).catch(() => null);
  if (!info) return;
  if (!info.isDirectory())
    throw conflict(`“${basename(installDir)}” already exists here and isn’t a folder.`);
  if (await exists(join(installDir, 'SKILL.md'))) return;
  const skills = await categorySkillDirs(installDir);
  if (skills.length)
    throw conflict(
      `“${basename(installDir)}” is a category with ${skills.length} skill(s) in it: ${skills.join(', ')}.`,
    );
}

/** A link anywhere in a staged folder (the download would leak what it points at). */
async function firstLink(dir: string, rel = ''): Promise<string | null> {
  for (const e of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [] as Dirent[])) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) return r;
    if (e.isDirectory()) {
      const found = await firstLink(dir, r);
      if (found) return found;
    }
  }
  return null;
}

/** Every skill in the skills folder by the name it answers to. */
async function skillNamesIn(shared: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const path of await skillFolders(shared, 6)) {
    const text = await readFile(join(shared, path, 'SKILL.md'), 'utf8').catch(() => '');
    names.add(skillNameOf(text, basename(path)));
  }
  return names;
}

/** A scan as a step answers it, with its provenance for the lock. */
interface Scan {
  trust: TrustLevel;
  verdict: ScanResult['verdict'];
  findings: ReturnType<typeof pyFinding>[];
  decision: 'allow' | 'block';
  reason: string;
  provenance: Record<string, unknown>;
}

/** A download written to disk for its scan. */
interface Staged {
  /** The staging folder (removed afterwards). */
  root: string;
  /** The skill's own folder inside it, named after the skill (the scan reports that name). */
  dir: string;
}

class Hub {
  private plain: GitHubSource | null = null;
  private readonly log: HermesHomeContext['log'];

  constructor(
    private readonly ctx: HermesHomeContext,
    private readonly http: HubHttp,
    private readonly optionalDir: string,
  ) {
    this.log = ctx.log;
  }

  /** GitHub for every repository (skills.sh, the index, the catalog's stubs). */
  private github(): GitHubSource {
    this.plain ??= new GitHubSource(this.http, { log: this.log });
    return this.plain;
  }

  /** The allowed sources in Hermes's order: official, the index, skills.sh, GitHub. */
  private sources(allowed: readonly HubSource[]): HubSourceAdapter[] {
    const out: HubSourceAdapter[] = [];
    if (allowed.includes('official'))
      out.push(new OfficialSource(this.optionalDir, () => this.github(), this.log));
    if (allowed.includes('github') || allowed.includes('skills-sh'))
      out.push(
        new IndexSource(
          this.http,
          allowed.filter((s) => s !== 'official'),
          () => this.github(),
        ),
      );
    if (allowed.includes('skills-sh'))
      out.push(new SkillsShSource(this.http, new GitHubSource(this.http, { log: this.log })));
    if (allowed.includes('github'))
      out.push(new GitHubSource(this.http, { allowedOnly: true, taps: ALLOWED_TAPS, log: this.log }));
    return out;
  }

  /** Whether GitHub's limit for anonymous requests ran out for any of them. */
  private rateLimited(sources: readonly HubSourceAdapter[]): boolean {
    return (
      !!this.plain?.rateLimited ||
      sources.some((s) => (s instanceof GitHubSource || s instanceof SkillsShSource) && s.rateLimited)
    );
  }

  /** `fn` within `ms`, else `unavailable` (what it still has under way stops when the step ends). */
  private async within<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number, what: string): Promise<T> {
    const own = new AbortController();
    const run = fn(AbortSignal.any([own.signal, this.http.signal]));
    run.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              own.abort();
              reject(unavailable(`${what} didn’t answer in time.`));
            },
            Math.max(ms, 0),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async shared(input: Record<string, unknown>): Promise<string> {
    const raw = input.dir;
    if (typeof raw !== 'string' || !raw.trim() || !isAbsolute(raw))
      throw invalid('dir must be the skills folder’s absolute path.');
    const shared = normalize(raw).replace(/(.)\/+$/, '$1');
    const state = normalize(this.ctx.skillsState);
    const within = (a: string, b: string) => a === b || a.startsWith(`${b}${sep}`);
    if (within(shared, state) || within(state, shared))
      throw invalid('The skills folder and the runner’s own state must be apart.');
    await mkdir(shared, { recursive: true });
    return shared;
  }

  /* Search -------------------------------------------------------------------------------------------------------- */

  async search(input: Record<string, unknown>) {
    const query = input.query ?? '';
    const source = input.source || 'all';
    const limit = input.limit ?? 20;
    if (typeof query !== 'string') throw invalid('query must be text.');
    if (source !== 'all' && !SOURCES.includes(source as HubSource))
      throw invalid(`source must be one of ${SOURCES.join(', ')} or all.`);
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100)
      throw invalid('limit must be a number from 1 to 100.');
    const budget = budgetOf(input, 'hub-search');
    const deadline = Date.now() + budget * 1000;
    const allowed: readonly HubSource[] = source === 'all' ? SOURCES : [source as HubSource];
    const sources = this.sources(allowed);
    const index = sources.find((s): s is IndexSource => s instanceof IndexSource);
    if (index) {
      // The index is a large download (cached for hours): within part of the budget, or the registries answer.
      const ms = Math.max(Math.min(budget * 0.6, (deadline - Date.now()) / 1000 - 1), 0.5) * 1000;
      try {
        await this.within((signal) => index.load(signal), ms, 'The skills index');
      } catch (err) {
        if (!(err instanceof HermesHomeError)) throw err;
        index.dropped = true;
      }
    }
    const q = query.trim();
    // With the index, it stands for skills.sh and GitHub (they would cost dozens of GitHub requests a search).
    const active = sources.filter(
      (s) =>
        !(s === index && index.dropped) && !(index?.available && (s.id === 'github' || s.id === 'skills-sh')),
    );
    const results: SkillMeta[] = [];
    const counts = new Map<string, number>();
    const late: string[] = [];
    await this.fanOut(active, q, limit, deadline, results, counts, late);
    if (q && index && active.includes(index) && counts.get(index.id) === 0) {
      // The index lags the registries: skills.sh is asked too when it found nothing.
      const fallback = sources.filter((s) => s.id === 'skills-sh' && !active.includes(s));
      if (fallback.length)
        await this.fanOut(
          fallback,
          q,
          limit,
          Math.min(deadline, Date.now() + INDEX_MISS_FALLBACK_MS),
          results,
          counts,
          late,
        );
    }
    const unanswered = new Set<string>();
    for (const id of late) {
      // The index didn't answer: nor did the sources it stands for.
      const missing = id === 'hermes-index' ? allowed.filter((s) => s !== 'official') : [sourceOf(id)];
      for (const s of missing) unanswered.add(s);
    }
    if (this.rateLimited(sources)) unanswered.add('github');
    const rows = dedupeByTrust(results.filter((r) => allowed.includes(sourceOf(r.source) as HubSource)));
    rows.sort((a, b) => rankOf(b.trust) - rankOf(a.trust));
    return {
      results: rows.slice(0, limit).map(metaRow),
      unanswered: [...unanswered].filter((s) => allowed.includes(s as HubSource)).sort(),
    };
  }

  /** Asks the sources at once until `deadline`; the ones that didn't answer go into `late`. */
  private async fanOut(
    active: readonly HubSourceAdapter[],
    query: string,
    limit: number,
    deadline: number,
    results: SkillMeta[],
    counts: Map<string, number>,
    late: string[],
  ): Promise<void> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      late.push(...active.map((s) => s.id));
      return;
    }
    const done = new Set<HubSourceAdapter>();
    let open = true;
    const tasks = active.map((src) =>
      src
        .search(query, limit)
        .catch(() => [] as SkillMeta[])
        .then((found) => {
          if (!open) return;
          counts.set(src.id, found.length);
          results.push(...found);
          done.add(src);
        }),
    );
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(tasks),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    clearTimeout(timer);
    open = false;
    for (const src of active) if (!done.has(src)) late.push(src.id);
  }

  /* Resolving and scanning ----------------------------------------------------------------------------------------- */

  /** `{meta, bundle}` from one source's adapters (Hermes's `_resolve_source_meta_and_bundle`), within the budget. */
  private async resolve(identifier: string, source: HubSource, budgetS: number) {
    const sources = this.sources([source]);
    const attempt = <T>(fn: () => Promise<T>) =>
      fn().catch((err: unknown) => {
        if (err instanceof HermesHomeError && err.code === 'blocked') throw err;
        return null;
      });
    const { meta, bundle } = await this.within(
      async () => {
        let first: SkillMeta | null = null;
        for (const src of sources) {
          if (src instanceof IndexSource) {
            // Reserve time for a direct lookup when the optional index is cold or unavailable.
            await attempt(() =>
              this.within((signal) => src.load(signal), Math.min(8000, budgetS * 300), 'The skills index'),
            );
            if (!src.available) continue;
          }
          const meta = await attempt(() => src.inspect(identifier));
          const bundle = await attempt(() => src.fetch(identifier));
          if (bundle) return { meta: meta ?? (await attempt(() => src.inspect(identifier))), bundle };
          first ??= meta;
        }
        return { meta: first, bundle: null };
      },
      budgetS * 1000,
      'The skill’s source',
    );
    if (!bundle) {
      if (this.rateLimited(sources))
        throw unavailable('GitHub’s limit for requests without a sign-in is used up for now.');
      throw notFound(`${identifier} couldn’t be found or fetched.`);
    }
    checkProvenance(bundle, source);
    return { meta, bundle };
  }

  /** The names of the skills that come with the release (and those Hermes's sync tracks), for the built-in guard. */
  private async builtinNames(): Promise<Set<string>> {
    const names = new Set<string>();
    const bundled = join(dirname(this.optionalDir), 'skills');
    for (const path of await skillFolders(bundled, 6).catch(() => [] as string[])) {
      const text = await readFile(join(bundled, path, 'SKILL.md'), 'utf8').catch(() => '');
      names.add(skillNameOf(text, basename(path)));
    }
    for (const [name, hash] of await readBundledManifest(this.ctx.skillsDir)) if (hash) names.add(name);
    return names;
  }

  /** `conflict` for an identifier that names a built-in skill (`bundled_skill_for_install`). */
  private async notBuiltin(identifier: string): Promise<void> {
    const ident = identifier.trim().replace(/^\/+|\/+$/g, '');
    const low = ident.toLowerCase();
    if (ident.includes('/') && !OWN_REPO_PREFIXES.some((p) => low.startsWith(p))) return;
    if ((await this.builtinNames()).has(ident.split('/').at(-1) ?? ''))
      throw conflict('That’s one of the built-in skills, which come with Whombat.');
  }

  /** Writes a download into its own folder below `parent` (`quarantine_bundle`): `blocked` on an unsafe path. */
  private async stage(bundle: SkillBundle, parent: string): Promise<Staged> {
    let name: string;
    const files: [string, string | Buffer][] = [];
    try {
      name = validateSkillName(bundle.name);
      for (const [rel, content] of bundle.files) files.push([validateBundlePath(rel), content]);
    } catch (err) {
      throw blocked(message(err));
    }
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const root = join(parent, `${name}-${randomBytes(6).toString('hex')}`);
    const dir = join(root, name);
    try {
      await mkdir(dir, { recursive: true, mode: 0o755 });
      for (const [rel, content] of files) {
        const target = join(dir, ...rel.split('/'));
        await mkdir(dirname(target), { recursive: true, mode: 0o755 });
        await writeFile(target, content, { mode: 0o644 });
      }
    } catch (err) {
      await rm(root, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    return { root, dir };
  }

  /**
   * Digger's scan of a staged folder and Hermes's install policy, never forced (`_scan`): the stricter of the scan's
   * trust (from where it came) and the source's. A scan that can't run blocks.
   */
  private async scan(
    dir: string,
    bundle: SkillBundle,
    meta: SkillMeta | null,
    identifier: string,
  ): Promise<Scan> {
    const scanSource =
      bundle.source === 'official' ? 'official' : bundle.identifier || meta?.identifier || identifier;
    const scanTrust = asTrust(trustOfSource(scanSource));
    let result: ScanResult;
    try {
      result = await scanDownload(dir, { source: scanSource, trustLevel: scanTrust }, this.http.signal);
    } catch (err) {
      this.log('warn', `skills · hub: the scan of ${bundle.name} failed: ${message(err)}`);
      throw blocked('The skill couldn’t be checked, so it can’t be added.');
    }
    const findings = scanTrust === 'community' ? result.findings.map(communityNote) : result.findings;
    const verdict = verdictOf(findings);
    const trust = rankOf(bundle.trust) < rankOf(scanTrust) ? asTrust(bundle.trust) : scanTrust;
    const policy = evaluateSkillInstallPolicy({ ...result, findings, verdict, trustLevel: trust });
    const rows = findings.map(pyFinding);
    const categories = [...new Set(findings.map((f) => f.category))].sort().join(', ');
    return {
      trust,
      verdict,
      findings: rows,
      decision: policy.allowed === true ? 'allow' : 'block',
      reason: policy.reason,
      provenance: {
        bundle_hash: `sha256:${await contentDigest(dir)}`,
        scanner_version: SCANNER_VERSION,
        source: scanSource,
        source_url: sourceUrlForBundle(bundle),
        trust_level: scanTrust,
        verdict,
        findings: rows,
        rules: [...new Set(rows.map((f) => f.pattern_id))].sort(),
        scanned_at: pyIsoNow(),
        summary: findings.length
          ? `${result.skillName}: ${verdict} — ${findings.length} finding(s) in ${categories}`
          : `${result.skillName}: clean scan, no threats detected`,
        fresh: true,
      },
    };
  }

  /* Preview -------------------------------------------------------------------------------------------------------- */

  async inspect(input: Record<string, unknown>) {
    const identifier = identifierOf(input);
    const budget = budgetOf(input, 'hub-inspect');
    const source = route(identifier);
    await this.notBuiltin(identifier);
    const { meta, bundle } = await this.resolve(identifier, source, budget);
    const staged = await this.stage(bundle, join(this.ctx.skillsState, 'hub', 'quarantine'));
    let scan: Scan;
    let files: { path: string; size: number }[];
    let skillMd: string;
    try {
      scan = await this.scan(staged.dir, bundle, meta, identifier);
      files = await listFiles(staged.dir);
      const raw = await readFile(join(staged.dir, 'SKILL.md')).catch(() => null);
      skillMd = '';
      if (raw)
        try {
          skillMd = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/^﻿/, '');
        } catch {
          skillMd = '';
        }
    } finally {
      await rm(staged.root, { recursive: true, force: true }).catch(() => {});
    }
    return {
      identifier: bundle.identifier,
      name: bundle.name,
      description: meta?.description || '',
      source: sourceOf(bundle.source),
      trust: scan.trust,
      repo: meta?.repo ?? null,
      path: meta?.path ?? null,
      category: defaultCategory(bundle),
      skill_md: skillMd,
      files,
      verdict: scan.verdict,
      findings: scan.findings,
      decision: scan.decision,
      reason: scan.reason,
    };
  }

  /* Install, update, uninstall ------------------------------------------------------------------------------------- */

  async install(input: Record<string, unknown>) {
    const shared = await this.shared(input);
    const identifier = identifierOf(input);
    const category = categoryOf(input);
    const budget = budgetOf(input, 'hub-install');
    const source = route(identifier);
    await this.notBuiltin(identifier);
    const { meta, bundle } = await this.resolve(identifier, source, budget);
    try {
      validateSkillName(bundle.name);
    } catch (err) {
      throw blocked(message(err));
    }
    if (installedEntry(await readLock(shared), bundle.name))
      throw conflict(`${bundle.name} is already installed.`);
    if ((await skillNamesIn(shared)).has(bundle.name))
      throw conflict(`A skill named ${bundle.name} is already here.`);
    return this.installBundle(shared, bundle, meta, identifier, category ?? defaultCategory(bundle));
  }

  /**
   * Stage, scan, policy, then the folder into place in one move, then the lock, the audit line and the usage record
   * (`install_from_quarantine`). Whatever was at the place (an update's old version) waits in the staging folder until
   * the lock is written, and comes back if anything fails.
   */
  private async installBundle(
    shared: string,
    bundle: SkillBundle,
    meta: SkillMeta | null,
    identifier: string,
    category: string,
    update = false,
  ) {
    const work = join(stagingDir(shared), `hub-${randomBytes(6).toString('hex')}`);
    try {
      let staged: Staged;
      try {
        staged = await this.stage(bundle, work);
      } catch (err) {
        if (err instanceof HermesHomeError && err.code === 'blocked')
          await appendAudit(
            shared,
            'BLOCKED',
            bundle.name,
            bundle.source,
            bundle.trust,
            'invalid_path',
            err.message,
          );
        throw err;
      }
      const scan = await this.scan(staged.dir, bundle, meta, identifier);
      if (scan.decision !== 'allow') {
        await appendAudit(
          shared,
          'BLOCKED',
          bundle.name,
          bundle.source,
          bundle.trust,
          scan.verdict,
          `${scan.findings.length}_findings`,
        );
        throw blocked(scan.reason);
      }
      const name = validateSkillName(bundle.name);
      let installDir: string;
      try {
        const parent = category ? validateParentPath(category) : '';
        installDir = await resolveInstallPath(shared, parent ? `${parent}/${name}` : name, name);
      } catch (err) {
        throw conflict(message(err));
      }
      const root = await realpath(shared);
      await checkInstallTarget(root, installDir);
      const link = await firstLink(staged.dir);
      if (link) throw conflict(`The skill holds a link, which isn’t allowed: ${link}`);

      await mkdir(dirname(installDir), { recursive: true });
      await beginHubChange(shared, work, installDir, name, staged.dir, update);
      if (update) {
        await makeWritable(dirname(installDir), false);
        await rename(installDir, join(work, 'previous'));
      }
      await rename(staged.dir, installDir);
      const path = relative(root, installDir).split(sep).join('/');
      const hash = await contentHash(installDir);
      await recordInstall(shared, {
        name,
        source: bundle.source,
        identifier: bundle.identifier,
        trustLevel: bundle.trust,
        scanVerdict: scan.verdict,
        contentHash: hash,
        installPath: path,
        files: [...bundle.files.keys()],
        metadata: bundle.metadata,
        scanProvenance: scan.provenance,
      });
      await appendAudit(shared, 'INSTALL', name, bundle.source, bundle.trust, scan.verdict, hash);
      await recordInstalledUsage(shared, name);
      return {
        name,
        identifier: bundle.identifier,
        source: sourceOf(bundle.source),
        trust: scan.trust,
        verdict: scan.verdict,
        path,
        files: [...bundle.files.keys()].sort(),
      };
    } finally {
      if (await exists(work)) await recoverHubChange(shared, work);
    }
  }

  async uninstall(input: Record<string, unknown>) {
    const shared = await this.shared(input);
    const name = nameOf(input);
    const entry = installedEntry(await readLock(shared), name);
    if (!entry) throw notFound(`${name} isn’t a skill installed from the hub.`);
    const target = await resolveInstallPath(shared, entry.install_path, name);
    const work = join(stagingDir(shared), `hub-${randomBytes(6).toString('hex')}`);
    await mkdir(work, { recursive: true, mode: 0o700 });
    try {
      await beginHubChange(shared, work, target, name, null, true);
      if (await exists(target)) {
        await makeWritable(dirname(target), false);
        await rename(target, join(work, 'previous'));
      }
      await recordUninstall(shared, name);
    } finally {
      await recoverHubChange(shared, work);
    }
    await appendAudit(
      shared,
      'UNINSTALL',
      name,
      str(entry.source),
      str(entry.trust_level),
      'n/a',
      'user_request',
    );
    return { name, path: entry.install_path ?? null, removed: true };
  }

  /** The sources an installed skill is checked against: its own only (a same-named skill elsewhere never answers). */
  private checkSources(): HubSourceAdapter[] {
    return this.sources(SOURCES).filter((s) => !(s instanceof IndexSource));
  }

  /** One installed skill's update check (`check_for_skill_updates`). */
  private async checkOne(
    shared: string,
    entry: Record<string, unknown> & { name: string },
    sources: readonly HubSourceAdapter[],
  ) {
    const identifier = str(entry.identifier);
    const sourceName = str(entry.source);
    const row = { name: entry.name, identifier, source: sourceName };
    let dir: string;
    try {
      dir = await resolveInstallPath(shared, entry.install_path, entry.name || 'skill');
    } catch {
      return { ...row, status: 'invalid_install' };
    }
    if (!(await isDir(dir))) return { ...row, status: 'orphaned' };
    const want = sourceName === 'skills.sh' ? 'skills-sh' : sourceName;
    const matching = sources.filter((s) => s.id === want);
    const recorded = str((entry.metadata as Record<string, unknown> | undefined)?.source_revision);
    const contentHashNow = str(entry.content_hash);
    if (recorded)
      for (const src of matching)
        if ((await (src.currentRevision?.(identifier) ?? Promise.resolve('')).catch(() => '')) === recorded)
          return { ...row, status: 'up_to_date', current_hash: contentHashNow, latest_hash: contentHashNow };
    let bundle: SkillBundle | null = null;
    for (const src of matching) {
      bundle = await src.fetch(identifier).catch(() => null);
      if (bundle) break;
    }
    if (!bundle) return { ...row, status: 'unavailable' };
    const latest = bundleContentHash(bundle);
    return {
      ...row,
      status: contentHashNow === latest ? 'up_to_date' : 'update_available',
      current_hash: contentHashNow,
      latest_hash: latest,
      bundle,
    };
  }

  /** The update check of `entries`, as many as answer within the budget. */
  private async checks(
    shared: string,
    entries: (Record<string, unknown> & { name: string })[],
    budgetS: number,
  ) {
    const sources = this.checkSources();
    const done = new Map<string, Awaited<ReturnType<Hub['checkOne']>>>();
    try {
      await this.within(
        () =>
          mapLimit(entries, CHECK_PARALLEL, async (e) => {
            const row = await this.checkOne(shared, e, sources);
            done.set(row.name, row);
          }),
        budgetS * 1000,
        'The skills’ sources',
      );
    } catch (err) {
      if (!(err instanceof HermesHomeError && err.code === 'unavailable')) throw err;
    }
    return new Map(done);
  }

  async check(input: Record<string, unknown>) {
    const shared = await this.shared(input);
    const budget = budgetOf(input, 'hub-check');
    const lock = await readLock(shared);
    const entries = Object.keys(lock.installed)
      .map((n) => installedEntry(lock, n))
      .filter((e): e is NonNullable<typeof e> => e !== null);
    const done = await this.checks(shared, entries, budget);
    return {
      skills: entries.map((e) => {
        const status = done.get(e.name)?.status ?? 'unavailable';
        return {
          name: e.name,
          identifier: str(e.identifier),
          source: sourceOf(str(e.source)),
          status,
          update_available: status === 'update_available',
        };
      }),
    };
  }

  async update(input: Record<string, unknown>) {
    const shared = await this.shared(input);
    const name = nameOf(input);
    const overwrite = input.overwrite === true;
    const budget = budgetOf(input, 'hub-update');
    const installed = installedEntry(await readLock(shared), name);
    if (!installed) throw notFound(`${name} isn’t a skill installed from the hub.`);
    const source = sourceOf(str(installed.source)) as HubSource;
    if (!SOURCES.includes(source)) throw invalid(`${name} came from a source Whombat doesn’t use.`);
    const row = (await this.checks(shared, [installed], budget)).get(name);
    const status = row?.status ?? 'unavailable';
    if (status === 'up_to_date') return { name, updated: false };
    if (status === 'orphaned' || status === 'invalid_install') throw notFound(`${name}’s folder is missing.`);
    const bundle = row && 'bundle' in row ? row.bundle : null;
    if (status !== 'update_available' || !bundle) throw unavailable(`${name}’s source didn’t answer.`);
    checkProvenance(bundle, source);
    if (bundle.name !== name) throw failed(`${name} has a different name at its source now.`);
    if (!overwrite && (await hasLocalEdits(shared, installed)))
      throw conflict(`${name} was changed here; updating it would replace those changes.`);
    const parent = posix.dirname(str(installed.install_path));
    const done = await this.installBundle(
      shared,
      bundle,
      null,
      str(installed.identifier),
      parent === '.' ? '' : parent,
      true,
    );
    return { ...done, updated: true };
  }
}

/** `invalid` when a download didn't come from the source its identifier names (`_check_provenance`). */
function checkProvenance(bundle: SkillBundle, source: HubSource): void {
  if (
    sourceOf(bundle.source) !== source ||
    (source === 'github' && !ALLOWED_REPOS.has(githubRepo(bundle.identifier) ?? ''))
  )
    throw invalid('The skill didn’t come from the source its identifier names.');
}

/** Whether a hub skill's folder differs from what was installed (`_has_local_edits`). */
async function hasLocalEdits(
  shared: string,
  installed: Record<string, unknown> & { name: string },
): Promise<boolean> {
  const recorded = str(installed.content_hash);
  if (!recorded) return true;
  try {
    const dir = await resolveInstallPath(shared, installed.install_path, installed.name);
    return !(await isDir(dir)) || (await contentHash(dir)) !== recorded;
  } catch {
    return true;
  }
}
