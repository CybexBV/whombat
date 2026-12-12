/**
 * The hub's other sources, as Hermes 1.0.2 has them (`tools/skills_hub_official.py`, `tools/skills_hub_skillssh.py`,
 * `tools/skills_hub_search.py`), limited the way Whombat's plugin limited them:
 *
 * - `official`: the optional skills the release ships, read from disk, never from Hermes's live repository. A catalog
 *   stub (`metadata.hermes.upstream`) is fetched from the repository it points at and is `trusted`, not `builtin`.
 * - Hermes's skills index: only its entries that resolve into the allowed GitHub repositories and skills.sh; the
 *   local catalog stands for `official`. Cached on disk six hours, an older copy used when it can't be fetched.
 * - `skills-sh`: skills.sh's search and pages for discovery, the files from the skill's GitHub repository.
 */
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { HermesHomeError } from './context';
import { BUNDLE_BYTES_MAX, BUNDLE_FILES_MAX, type GitHubSource, LISTING_TTL_MS } from './skill-hub-github';
import { type HubHttp, readJsonIfFresh, writeJsonAtomic } from './skill-hub-http';
import {
  ALLOWED_REPOS,
  EXCLUDED_DIRS,
  githubRepo,
  githubTrust,
  type HubSource,
  hermesTags,
  matchesQuery,
  parseFrontmatter,
  type SkillBundle,
  type SkillMeta,
  SUPPORT_DIRS,
  skipBundleFile,
  sourceOf,
  splitRepoId,
  upstreamPointer,
} from './skill-hub-models';

const last = (path: string) => path.split('/').at(-1) ?? '';
const inside = (path: string, root: string) => path === root || path.startsWith(`${root}${sep}`);
const md5 = (text: string) => createHash('md5').update(text).digest('hex');
const str = (v: unknown, fallback = '') => (v === undefined || v === null ? fallback : String(v));

/** What every source answers to. */
export interface HubSourceAdapter {
  readonly id: string;
  search(query: string, limit: number): Promise<SkillMeta[]>;
  fetch(identifier: string): Promise<SkillBundle | null>;
  inspect(identifier: string): Promise<SkillMeta | null>;
  currentRevision?(identifier: string): Promise<string>;
}

/* official -------------------------------------------------------------------------------------------------------- */

const OFFICIAL_REPO = 'NousResearch/hermes-agent';

/** Path components compared one by one, as Python sorts paths. */
function comparePaths(a: string, b: string): number {
  const pa = a.split('/');
  const pb = b.split('/');
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] !== pb[i]) return (pa[i] as string) < (pb[i] as string) ? -1 : 1;
  }
  return pa.length - pb.length;
}

/** Every `SKILL.md` below `root` that Hermes counts (not in a cache, a dot folder Hermes skips or a skill's support). */
async function skillMds(root: string, maxDepth = 8): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const isSkill = entries.some((e) => e.isFile() && e.name === 'SKILL.md');
    if (isSkill && rel) out.push(`${rel}/SKILL.md`);
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (!e.isDirectory() || EXCLUDED_DIRS.has(e.name)) continue;
      // A skill's support folder (`scripts/`, …) never holds a skill of its own.
      if (isSkill && rel && SUPPORT_DIRS.has(e.name)) continue;
      await walk(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    }
  };
  await walk(root, '', 0);
  return out.sort(comparePaths);
}

/** The files of a folder Hermes's official source takes along (every file, dot files and bytecode left out). */
async function folderFilesOf(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  let bytes = 0;
  const walk = async (d: string, rel: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(abs, r);
        continue;
      }
      const isFile = e.isFile() || (e.isSymbolicLink() && (await stat(abs).catch(() => null))?.isFile());
      if (!isFile || skipBundleFile(r)) continue;
      const data = await readFile(abs).catch(() => null);
      if (!data) continue;
      bytes += data.length;
      if (files.size >= BUNDLE_FILES_MAX || bytes > BUNDLE_BYTES_MAX)
        throw new HermesHomeError('blocked', 'The skill has too many files or is too large to add.');
      files.set(r, data);
    }
  };
  await walk(dir, '');
  return files;
}

/** The optional skills the release ships (`OptionalSkillSource` without its live-repository fallback). */
export class OfficialSource implements HubSourceAdapter {
  readonly id = 'official';
  private scanned: Promise<{ meta: SkillMeta; dir: string }[]> | null = null;

  constructor(
    readonly optionalDir: string,
    /** The GitHub instance a catalog stub's skill is fetched with (any repository, as Hermes does). */
    private readonly github: () => GitHubSource,
    private readonly log: (level: 'info' | 'warn', msg: string) => void = () => {},
  ) {}

  private async root(): Promise<string | null> {
    return realpath(this.optionalDir).catch(() => null);
  }

  private meta(
    rel: string,
    name: string,
    description: string,
    tags: unknown[],
    up: { repo: string; path: string } | null,
  ) {
    return {
      name,
      description,
      source: 'official',
      identifier: `official/${rel}`,
      trust: up ? 'trusted' : 'builtin',
      repo: up ? up.repo : OFFICIAL_REPO,
      path: up ? up.path : `optional-skills/${rel}`,
      tags: tags.map(String),
      extra: {},
    } satisfies SkillMeta;
  }

  /** Every optional skill with its front matter. */
  scanAll(): Promise<{ meta: SkillMeta; dir: string }[]> {
    this.scanned ??= (async () => {
      const root = await this.root();
      if (!root) return [];
      const out: { meta: SkillMeta; dir: string }[] = [];
      for (const md of await skillMds(root)) {
        const rel = md.slice(0, -'/SKILL.md'.length);
        const content = await readFile(join(root, md), 'utf8').catch(() => null);
        if (content === null) continue;
        const fm = parseFrontmatter(content);
        const tags = hermesTags(fm);
        out.push({
          meta: this.meta(
            rel,
            str(fm.name, last(rel)),
            str(fm.description).slice(0, 200),
            Array.isArray(tags) ? tags : [],
            upstreamPointer(fm),
          ),
          dir: join(root, rel),
        });
      }
      return out;
    })();
    return this.scanned;
  }

  async search(query: string, limit: number): Promise<SkillMeta[]> {
    const q = query.toLowerCase();
    const results: SkillMeta[] = [];
    for (const { meta } of await this.scanAll()) {
      if (matchesQuery(q, meta.name, meta.description, meta.tags)) results.push({ ...meta, extra: {} });
      if (results.length >= limit) break;
    }
    return results;
  }

  async fetch(identifier: string): Promise<SkillBundle | null> {
    const rel = identifier.startsWith('official/') ? identifier.slice('official/'.length) : identifier;
    const root = await this.root();
    if (!root) return null;
    const lexical = resolve(root, rel);
    if (!inside(lexical, root)) return null;
    const real = await realpath(lexical).catch(() => null);
    if (real && !inside(real, root)) return null;
    let skillDir: string | null = real && (await stat(real).catch(() => null))?.isDirectory() ? real : null;
    // Else by the skill's bare name anywhere in the catalog.
    if (!skillDir) skillDir = (await this.scanAll()).find((s) => last(s.dir) === last(rel))?.dir ?? null;
    if (!skillDir) return null;
    const relId = relative(root, skillDir).split(sep).join('/');
    const skillMd = await readFile(join(skillDir, 'SKILL.md'), 'utf8').catch(() => null);
    const up = skillMd === null ? null : upstreamPointer(parseFrontmatter(skillMd.replace(/^﻿/, '')));
    if (up) return this.fetchUpstream(up, relId);
    const files = await folderFilesOf(skillDir);
    if (files.size === 0) return null;
    return {
      name: last(relId),
      files,
      source: 'official',
      identifier: `official/${relId}`,
      trust: 'builtin',
      metadata: {},
    };
  }

  /** A catalog stub's skill from the repository it names: official in the catalog, `trusted` as live content. */
  private async fetchUpstream(
    up: { repo: string; path: string },
    relId: string,
  ): Promise<SkillBundle | null> {
    const bundle = await this.github().fetch(`${up.repo}/${up.path}`);
    if (!bundle) {
      this.log('info', `skills · hub: ${relId}'s files didn't come from ${up.repo}`);
      return null;
    }
    return {
      name: bundle.name,
      files: bundle.files,
      source: 'official',
      identifier: `official/${relId}`,
      trust: 'trusted',
      metadata: { ...bundle.metadata, upstream_repo: up.repo, upstream_path: up.path },
    };
  }

  async inspect(identifier: string): Promise<SkillMeta | null> {
    const rel = identifier.startsWith('official/') ? identifier.slice('official/'.length) : identifier;
    const name = last(rel);
    return (await this.scanAll()).find((s) => s.meta.name === name)?.meta ?? null;
  }

  async currentRevision(): Promise<string> {
    return '';
  }
}

/* Hermes's skills index ------------------------------------------------------------------------------------------ */

export const HERMES_INDEX_URL = 'https://hermes-agent.nousresearch.com/docs/api/skills-index.json';
const INDEX_TTL_MS = 6 * 3600_000;
/** The index is tens of megabytes; nothing past this is read. */
const INDEX_MAX_BYTES = 256 * 1024 * 1024;
const INDEX_PREFIXES = ['skills-sh/', 'skills.sh/', 'official/', 'github/', 'clawhub/'];
/** Kept here only: the entries Whombat may use, not the whole index. */
const INDEX_FILE = 'hermes-index-allowed.json';

type IndexEntry = Record<string, unknown>;

/** An index entry Whombat may use: a skills.sh one, or a GitHub one in an allowed repository. */
function usable(e: unknown): e is IndexEntry {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const entry = e as IndexEntry;
  if (sourceOf(str(entry.source)) === 'skills-sh') return true;
  return entry.source === 'github' && ALLOWED_REPOS.has(str(entry.repo).toLowerCase());
}

/** The usable entries read from the cache file, kept while the file stays the same. */
let indexMemo: { file: string; mtimeMs: number; size: number; skills: IndexEntry[] } | null = null;

async function readIndexFile(file: string, ttlMs: number): Promise<IndexEntry[] | null> {
  const info = await stat(file).catch(() => null);
  if (!info || Date.now() - info.mtimeMs > ttlMs) return null;
  if (
    indexMemo &&
    indexMemo.file === file &&
    indexMemo.mtimeMs === info.mtimeMs &&
    indexMemo.size === info.size
  )
    return indexMemo.skills;
  const data = (await readJsonIfFresh(file, ttlMs)) as { skills?: unknown } | null;
  if (!data || !Array.isArray(data.skills)) return null;
  const skills = data.skills.filter(usable);
  indexMemo = { file, mtimeMs: info.mtimeMs, size: info.size, skills };
  return skills;
}

/** Hermes's index (`_load_hermes_index`): fresh from the cache, else fetched, else the cache at any age. */
export async function loadHermesIndex(http: HubHttp, signal?: AbortSignal): Promise<IndexEntry[] | null> {
  const file = join(http.cacheDir, INDEX_FILE);
  const fresh = await readIndexFile(file, INDEX_TTL_MS);
  if (fresh) return fresh;
  const stale = () => readIndexFile(file, Number.POSITIVE_INFINITY);
  const res = await http.tryGet(HERMES_INDEX_URL, {
    timeoutMs: 120_000,
    maxBytes: INDEX_MAX_BYTES,
    ...(signal ? { signal } : {}),
  });
  if (res?.status !== 200) return stale();
  let data: unknown;
  try {
    data = JSON.parse(res.body.toString('utf8'));
  } catch {
    return stale();
  }
  const all = (data as { skills?: unknown } | null)?.skills;
  if (!Array.isArray(all)) return stale();
  const skills = all.filter(usable);
  await writeJsonAtomic(file, { skills }).catch(() => {});
  return skills;
}

/** Hermes's index as a source, its entries limited to the allowed sources (`HermesIndexSource` and Whombat's `Index`). */
export class IndexSource implements HubSourceAdapter {
  readonly id = 'hermes-index';
  /** The index didn't load in time: the registries answer for it, as Hermes does without one. */
  dropped = false;
  private entries: IndexEntry[] | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly http: HubHttp,
    private readonly allowed: readonly HubSource[],
    private readonly github: () => GitHubSource,
  ) {}

  /** Loads the index once (`signal` stops it early). */
  load(signal?: AbortSignal): Promise<void> {
    this.loading ??= loadHermesIndex(this.http, signal).then((all) => {
      this.entries = (all ?? []).filter(
        (e) =>
          (sourceOf(str(e.source)) === 'skills-sh' && this.allowed.includes('skills-sh')) ||
          (e.source === 'github' && this.allowed.includes('github')),
      );
    });
    return this.loading;
  }

  skills(): IndexEntry[] {
    return this.dropped ? [] : (this.entries ?? []);
  }

  /** Loaded, and with entries for the allowed sources. */
  get available(): boolean {
    return this.skills().length > 0;
  }

  private static toMeta(e: IndexEntry): SkillMeta {
    const extra =
      e.extra && typeof e.extra === 'object' && !Array.isArray(e.extra) ? { ...(e.extra as object) } : {};
    return {
      name: str(e.name),
      description: str(e.description),
      source: str(e.source, 'hermes-index'),
      identifier: str(e.identifier),
      trust: str(e.trust_level, 'community'),
      repo: e.repo == null ? null : str(e.repo),
      path: e.path == null ? null : str(e.path),
      tags: Array.isArray(e.tags) ? e.tags.map(String) : [],
      extra,
    };
  }

  async search(query: string, limit: number): Promise<SkillMeta[]> {
    await this.load();
    const skills = this.skills();
    if (!skills.length) return [];
    if (!query.trim()) return skills.slice(0, limit).map(IndexSource.toMeta);
    const q = query.toLowerCase();
    const scored: [number, number, IndexEntry][] = [];
    skills.forEach((s, i) => {
      const name = str(s.name).toLowerCase();
      const provider = str((s.extra as { provider?: unknown } | undefined)?.provider).toLowerCase();
      const haystack = [
        name,
        str(s.description).toLowerCase(),
        (Array.isArray(s.tags) ? s.tags : []).map((t) => String(t).toLowerCase()).join(' '),
        str(s.identifier).toLowerCase(),
        provider,
      ].join(' ');
      if (!haystack.includes(q)) return;
      const words = (v: string) => v.split(/\s+/).filter(Boolean);
      const ranks = [
        name === q,
        name.startsWith(q),
        provider === q,
        words(name).includes(q) || words(provider).includes(q),
        name.includes(q),
        true,
      ];
      scored.push([ranks.indexOf(true), i, s]);
    });
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return scored.slice(0, limit).map(([, , s]) => IndexSource.toMeta(s));
  }

  private findEntry(identifier: string): IndexEntry | null {
    const strip = (v: string) => {
      const p = INDEX_PREFIXES.find((x) => v.startsWith(x));
      return p ? v.slice(p.length) : v;
    };
    const skills = this.skills();
    const normalized = strip(identifier);
    return (
      skills.find((s) => s.identifier === identifier) ??
      skills.find((s) => strip(str(s.identifier)) === normalized) ??
      null
    );
  }

  async fetch(identifier: string): Promise<SkillBundle | null> {
    await this.load();
    const entry = this.findEntry(identifier);
    if (!entry) return null;
    const repo = str(entry.repo);
    const path = str(entry.path);
    const github = this.github();
    const slug = last(path.replace(/\/+$/, ''));
    const skillsSh = sourceOf(str(entry.source)) === 'skills-sh';
    let candidates = [entry.resolved_github_id, repo && path ? `${repo}/${path}` : null].filter(
      (c): c is string => typeof c === 'string' && !!c,
    );
    // A GitHub entry's files come only from an allowed repository, wherever the index says they are.
    if (entry.source === 'github')
      candidates = candidates.filter((c) => ALLOWED_REPOS.has(githubRepo(c) ?? ''));
    let bundle: SkillBundle | null = null;
    for (const c of candidates) {
      bundle = await github.fetch(c);
      if (bundle) break;
    }
    if (!bundle) {
      // A skills.sh entry not resolved yet: its folder found in the repository's tree.
      if (!(skillsSh && repo && slug)) return null;
      const found = (await github.findSkillInRepoTree(repo, slug)) ?? (await github.findRepoRootSkill(repo));
      bundle = found ? await github.fetch(found) : null;
      if (!bundle) return null;
    }
    if (skillsSh && bundle.name === 'skills') bundle.name = slug;
    bundle.source = str(entry.source, 'hermes-index');
    bundle.identifier = identifier;
    if (bundle.source === 'github' && !ALLOWED_REPOS.has(githubRepo(bundle.identifier) ?? '')) return null;
    return bundle;
  }

  async inspect(identifier: string): Promise<SkillMeta | null> {
    await this.load();
    const entry = this.findEntry(identifier);
    return entry ? IndexSource.toMeta(entry) : null;
  }
}

/* skills.sh ------------------------------------------------------------------------------------------------------- */

const SKILLS_SH = 'https://skills.sh';
const SEARCH_URL = `${SKILLS_SH}/api/search`;
const SITEMAP_INDEX_URL = 'https://www.skills.sh/sitemap.xml';
const SITEMAP_LOC = /<loc>([^<]+)<\/loc>/gi;
const SITEMAP_SKILL = /^https?:\/\/(?:www\.)?skills\.sh\/([^/]+)\/([^/]+)\/([^/]+)\/?$/i;
const SKILL_LINK = /href=["']\/((?!agents\/|_next\/|api\/)[^"'/]+\/[^"'/]+\/[^"'/]+)["']/g;
const INSTALL_CMD =
  /npx\s+skills\s+add\s+(https?:\/\/github\.com\/[^\s<]+|[^\s<]+)(?:\s+--skill\s+([^\s<]+))?/i;
const PAGE_H1 = /<h1[^>]*>(.*?)<\/h1>/is;
const PROSE_H1 = /<div[^>]*class=["'][^"']*prose[^"']*["'][^>]*>.*?<h1[^>]*>(.*?)<\/h1>/is;
const PROSE_P = /<div[^>]*class=["'][^"']*prose[^"']*["'][^>]*>.*?<p[^>]*>(.*?)<\/p>/is;
const WEEKLY_INSTALLS = /Weekly Installs.*?children\\":\\"([0-9.,Kk]+)\\"/s;
const ID_PREFIXES = ['skills-sh/', 'skills.sh/', 'skils-sh/', 'skils.sh/'];
const STANDARD_BASES = ['skills/', '.agents/skills/', '.claude/skills/'];
const PAGE_RETRIES = 5;

const stripHtml = (v: string) => v.replace(/<[^>]+>/g, '');

function firstMatch(pattern: RegExp, text: string): string | null {
  const m = pattern.exec(text);
  const value = m?.slice(1).find((g) => g);
  return value === undefined ? null : stripHtml(value).trim() || null;
}

function tokenVariants(value: unknown): Set<string> {
  if (!value) return new Set();
  const plain = stripHtml(String(value))
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  if (!plain) return new Set();
  const base = last(plain);
  const sanitized = plain.replace(/[^a-z0-9/_-]+/g, '-').replace(/^-+|-+$/g, '');
  const tail = base.replace(/^@+/, '');
  return new Set(
    [
      plain,
      plain.replace(/_/g, '-'),
      plain.replace(/\//g, '-'),
      base,
      base.replace(/_/g, '-'),
      sanitized,
      sanitized.replace(/\//g, '-'),
      last(sanitized),
      tail,
      tail.replace(/_/g, '-'),
    ].filter(Boolean),
  );
}

type Detail = Record<string, unknown>;

/** skills.sh for discovery, GitHub for the files (`SkillsShSource`). */
export class SkillsShSource implements HubSourceAdapter {
  readonly id = 'skills-sh';

  constructor(
    private readonly http: HubHttp,
    readonly github: GitHubSource,
  ) {}

  get rateLimited(): boolean {
    return this.github.rateLimited;
  }

  static normalize(identifier: string): string {
    const p = ID_PREFIXES.find((x) => identifier.startsWith(x)) ?? '';
    return identifier.slice(p.length);
  }

  static wrap(canonical: string): string {
    return `skills-sh/${canonical}`;
  }

  trustFor(identifier: string): string {
    return githubTrust(SkillsShSource.normalize(identifier));
  }

  private meta(
    canonical: string,
    o: { name: string; description: string; path: string; extra?: Record<string, unknown> },
  ) {
    return {
      name: o.name,
      description: o.description,
      source: 'skills.sh',
      identifier: SkillsShSource.wrap(canonical),
      trust: githubTrust(canonical),
      repo: canonical.split('/').slice(0, 2).join('/'),
      path: o.path,
      tags: [],
      extra: o.extra ?? {},
    } satisfies SkillMeta;
  }

  private static urls(canonical: string, repo: string) {
    return { detail_url: `${SKILLS_SH}/${canonical}`, repo_url: `https://github.com/${repo}` };
  }

  async search(query: string, limit: number): Promise<SkillMeta[]> {
    if (!query.trim()) return this.sitemapCatalog(limit);
    const key = `skills_sh_search_${md5(`${query}|${limit}`)}`;
    const cached = await this.http.readCache(key, LISTING_TTL_MS);
    if (Array.isArray(cached)) return (cached as SkillMeta[]).slice(0, limit);
    const data = (await this.http.json(SEARCH_URL, { params: { q: query, limit: String(limit) } })) as {
      skills?: unknown;
    } | null;
    if (!data || typeof data !== 'object') return [];
    const items = Array.isArray(data.skills) ? data.skills : [];
    const results = items
      .slice(0, limit)
      .map((item) => this.metaFromSearchItem(item))
      .filter((m): m is SkillMeta => m !== null);
    await this.http.writeCache(key, results);
    return results;
  }

  private metaFromSearchItem(item: unknown): SkillMeta | null {
    if (!item || typeof item !== 'object') return null;
    const it = item as Record<string, unknown>;
    let canonical = it.id;
    if (typeof canonical !== 'string' || canonical.split('/').length - 1 < 2) {
      if (typeof it.source !== 'string' || typeof it.skillId !== 'string') return null;
      canonical = `${it.source}/${it.skillId}`;
    }
    const split = splitRepoId(canonical as string);
    if (!split) return null;
    const [repo, skillPath] = split;
    const installs = it.installs;
    const label =
      typeof installs === 'number' && Number.isInteger(installs)
        ? ` · ${installs.toLocaleString('en-US')} installs`
        : '';
    return this.meta(canonical as string, {
      name: str(it.name) || last(skillPath),
      description: `Indexed by skills.sh from ${repo}${label}`,
      path: skillPath,
      extra: { installs, ...SkillsShSource.urls(canonical as string, repo) },
    });
  }

  /** The whole catalog from skills.sh's sitemaps (an empty search), cached an hour; its featured skills without them. */
  private async sitemapCatalog(limit: number): Promise<SkillMeta[]> {
    const key = 'skills_sh_sitemap_v1';
    const cached = await this.http.readCache(key, LISTING_TTL_MS);
    if (Array.isArray(cached))
      return limit > 0 ? (cached as SkillMeta[]).slice(0, limit) : (cached as SkillMeta[]);
    const xml = (url: string, timeoutMs: number) => this.http.text(url, { timeoutMs });
    const index = (await xml(SITEMAP_INDEX_URL, 20_000)) ?? '';
    const sitemaps = [...index.matchAll(SITEMAP_LOC)]
      .map((m) => (m[1] as string).trim())
      .filter((u) => u.includes('sitemap-skills'));
    if (!sitemaps.length) return this.featured(limit);
    const seen = new Set<string>();
    const results: SkillMeta[] = [];
    let partial = false;
    for (const url of sitemaps) {
      let body: string | null = null;
      for (let attempt = 1; attempt <= PAGE_RETRIES; attempt++) {
        body = await xml(url, 30_000);
        if (body !== null || attempt === PAGE_RETRIES) break;
        await this.http.sleep(Math.min(2 ** attempt, 8) * 1000);
      }
      if (body === null) {
        partial = true;
        continue;
      }
      for (const loc of body.matchAll(SITEMAP_LOC)) {
        const m = SITEMAP_SKILL.exec((loc[1] as string).trim());
        if (!m) continue;
        const repo = `${m[1]}/${m[2]}`;
        const canonical = `${repo}/${m[3]}`;
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        results.push(
          this.meta(canonical, {
            name: m[3] as string,
            description: `Indexed by skills.sh from ${repo}`,
            path: m[3] as string,
            extra: SkillsShSource.urls(canonical, repo),
          }),
        );
      }
    }
    if (!results.length) return this.featured(limit);
    if (!partial) await this.http.writeCache(key, results);
    return limit > 0 ? results.slice(0, limit) : results;
  }

  private async featured(limit: number): Promise<SkillMeta[]> {
    const key = 'skills_sh_featured';
    const cached = await this.http.readCache(key, LISTING_TTL_MS);
    if (Array.isArray(cached)) return (cached as SkillMeta[]).slice(0, limit);
    const html = await this.http.text(SKILLS_SH);
    if (html === null) return [];
    const seen = new Set<string>();
    const results: SkillMeta[] = [];
    for (const m of html.matchAll(SKILL_LINK)) {
      const canonical = m[1] as string;
      const split = seen.has(canonical) ? null : splitRepoId(canonical);
      seen.add(canonical);
      if (!split) continue;
      results.push(
        this.meta(canonical, {
          name: last(split[1]),
          description: `Featured on skills.sh from ${split[0]}`,
          path: split[1],
        }),
      );
      if (results.length >= limit) break;
    }
    await this.http.writeCache(key, results);
    return results;
  }

  private async detailPage(canonical: string): Promise<Detail | null> {
    return this.http.memo<Detail>(
      `skills_sh_detail_${md5(canonical)}`,
      LISTING_TTL_MS,
      async () => {
        const html = await this.http.text(`${SKILLS_SH}/${canonical}`);
        return html === null ? null : this.parseDetail(canonical, html);
      },
      (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    );
  }

  private parseDetail(identifier: string, html: string): Detail | null {
    const split = splitRepoId(identifier);
    if (!split) return null;
    let [repo, installSkill] = split;
    let installCommand: string | null = null;
    const m = INSTALL_CMD.exec(html);
    if (m) {
      installCommand = m[0].trim();
      installSkill = (m[2] || installSkill).trim();
      const parts = (m[1] ?? '')
        .trim()
        .replace(/^https:\/\/github\.com\//, '')
        .replace(/^\/+|\/+$/g, '')
        .split('/');
      if (parts.length >= 2) repo = `${parts[0]}/${parts[1]}`;
    }
    const audits: Record<string, string> = {};
    for (const audit of ['agent-trust-hub', 'socket', 'snyk']) {
      const at = html.indexOf(`/security/${audit}`);
      const v = at < 0 ? null : /(Pass|Warn|Fail)/i.exec(html.slice(at, at + 500));
      if (v)
        audits[audit] = (v[1] as string).charAt(0).toUpperCase() + (v[1] as string).slice(1).toLowerCase();
    }
    return {
      repo,
      install_skill: installSkill,
      page_title: firstMatch(PAGE_H1, html),
      body_title: firstMatch(PROSE_H1, html),
      body_summary: firstMatch(PROSE_P, html),
      weekly_installs: WEEKLY_INSTALLS.exec(html)?.[1] ?? null,
      install_command: installCommand,
      ...SkillsShSource.urls(identifier, repo),
      security_audits: audits,
    };
  }

  private static candidates(identifier: string): string[] {
    const split = splitRepoId(identifier);
    if (!split) return [identifier];
    const path = split[1].replace(/^\/+/, '');
    return [...new Set([`${split[0]}/${path}`, ...STANDARD_BASES.map((b) => `${split[0]}/${b}${path}`)])];
  }

  private static matchesTokens(meta: SkillMeta, tokens: unknown[]): boolean {
    const candidates = new Set([
      ...tokenVariants(meta.name),
      ...tokenVariants(meta.path),
      ...tokenVariants(meta.identifier ? meta.identifier.split('/').slice(2).join('/') : null),
    ]);
    return tokens.some((t) => [...tokenVariants(t)].some((v) => candidates.has(v)));
  }

  /** The skill's real place in its repository when its id isn't one (`_discover_identifier`). */
  private async discover(identifier: string, detail: Detail | null): Promise<string | null> {
    const split = splitRepoId(identifier);
    if (!split) return null;
    const repo = detail && typeof detail.repo === 'string' ? detail.repo : split[0];
    const token = last(split[1]);
    const tokens: unknown[] = [token];
    if (detail) tokens.push(detail.install_skill, detail.page_title, detail.body_title);
    const matchIn = async (base: string) => {
      try {
        const skills = await this.github.listSkillsInRepo(repo, base);
        return skills.find((m) => SkillsShSource.matchesTokens(m, tokens))?.identifier ?? null;
      } catch (err) {
        if (this.http.signal.aborted) throw err;
        return null;
      }
    };
    for (const base of STANDARD_BASES) {
      const found = await matchIn(base);
      if (found) return found;
    }
    const found =
      (await this.github.findSkillInRepoTree(repo, token)) ?? (await this.github.findRepoRootSkill(repo));
    if (found) return found;
    const entries = await this.http.json(`https://api.github.com/repos/${repo}/contents/`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
      timeoutMs: 15_000,
    });
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e || typeof e !== 'object' || (e as { type?: unknown }).type !== 'dir') continue;
      const dir = str((e as { name?: unknown }).name);
      if (
        !dir ||
        dir.startsWith('.') ||
        dir.startsWith('_') ||
        ['skills', '.agents', '.claude'].includes(dir)
      )
        continue;
      const meta = await this.github.inspect(`${repo}/${dir}/${token}`);
      if (meta) return meta.identifier;
      const inDir = await matchIn(`${dir}/`);
      if (inDir) return inDir;
    }
    return null;
  }

  private detailMetadata(canonical: string, detail: Detail | null): Record<string, unknown> {
    const parts = canonical.split('/');
    const out: Record<string, unknown> = { detail_url: `${SKILLS_SH}/${canonical}` };
    if (parts.length >= 2) out.repo_url = `https://github.com/${parts[0]}/${parts[1]}`;
    if (detail)
      for (const k of ['weekly_installs', 'install_command', 'repo_url', 'detail_url', 'security_audits']) {
        const v = detail[k];
        if (v && !(typeof v === 'object' && Object.keys(v).length === 0)) out[k] = v;
      }
    return out;
  }

  async fetch(identifier: string): Promise<SkillBundle | null> {
    const canonical = SkillsShSource.normalize(identifier);
    const detail = await this.detailPage(canonical);
    const relabel = async (githubId: string | null) => {
      const bundle = githubId ? await this.github.fetch(githubId) : null;
      if (!bundle) return null;
      bundle.source = 'skills.sh';
      bundle.identifier = SkillsShSource.wrap(canonical);
      // A generic `skills/` folder installs under the skill's own name, as the index does.
      if (bundle.name === 'skills') bundle.name = last(canonical.replace(/\/+$/, ''));
      Object.assign(bundle.metadata, this.detailMetadata(canonical, detail));
      return bundle;
    };
    for (const c of SkillsShSource.candidates(canonical)) {
      const bundle = await relabel(c);
      if (bundle) return bundle;
    }
    return relabel(await this.discover(canonical, detail));
  }

  async inspect(identifier: string): Promise<SkillMeta | null> {
    const canonical = SkillsShSource.normalize(identifier);
    const detail = await this.detailPage(canonical);
    let meta: SkillMeta | null = null;
    for (const c of SkillsShSource.candidates(canonical)) {
      meta = await this.github.inspect(c);
      if (meta) break;
    }
    if (!meta) {
      const resolved = await this.discover(canonical, detail);
      meta = resolved ? await this.github.inspect(resolved) : null;
    }
    if (!meta) return null;
    meta.source = 'skills.sh';
    meta.identifier = SkillsShSource.wrap(canonical);
    meta.trust = this.trustFor(canonical);
    meta.extra = { ...meta.extra, ...this.detailMetadata(canonical, detail) };
    if (detail) {
      if (detail.body_summary) meta.description = String(detail.body_summary);
      else if (meta.description && detail.weekly_installs)
        meta.description = `${meta.description} · ${String(detail.weekly_installs)} weekly installs on skills.sh`;
    }
    return meta;
  }

  async currentRevision(): Promise<string> {
    return '';
  }
}
