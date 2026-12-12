/**
 * Skills on GitHub, as Hermes 1.0.2's `GitHubSource` reads them (`tools/skills_hub_github.py`): a repository's tree
 * pinned to one revision, every file of the skill's folder from that revision (raw files first, outside the API's
 * limit), the folders of its taps listed through the contents API, and GitHub's limit for anonymous requests noticed.
 * Whombat's `github` source is the instance with `allowedOnly`: only the trusted default taps. skills.sh,
 * Hermes's index and the official catalog's stubs fetch through an instance without it, as Hermes does.
 */
import { HermesHomeError } from './context';
import type { HubHttp, HubResponse } from './skill-hub-http';
import { HubBlockedError, HubTransportError, retryAfterSeconds } from './skill-hub-http';
import {
  ALLOWED_REPOS,
  dedupeByTrust,
  githubRepo,
  githubTrust,
  hermesTags,
  matchesQuery,
  parseFrontmatter,
  providerFor,
  referencedSupportPaths,
  type SkillBundle,
  type SkillMeta,
  skipBundleFile,
  splitRepoId,
  type Tap,
  textOf,
  validateBundlePath,
} from './skill-hub-models';

const API = 'https://api.github.com/repos';
const ACCEPT_JSON = 'application/vnd.github.v3+json';
const ACCEPT_RAW = 'application/vnd.github.v3.raw';
/** A tap's listing is kept an hour (Hermes's `INDEX_CACHE_TTL`). */
export const LISTING_TTL_MS = 3600_000;
/** The most files and bytes one skill may bring (a whole repository can be one skill). */
export const BUNDLE_FILES_MAX = 1000;
export const BUNDLE_BYTES_MAX = 64 * 1024 * 1024;
const TREE_MAX_BYTES = 64 * 1024 * 1024;
const PARALLEL = 4;

interface TreeEntry {
  path?: unknown;
  type?: unknown;
  mode?: unknown;
}

interface Tree {
  branch: string;
  entries: TreeEntry[];
}

/** Runs `fn` over `items`, `limit` at a time, results in order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A path for a URL, `/` kept (Python's `quote(path, safe='/')`). */
export const quotePath = (path: string) =>
  path
    .split('/')
    .map((s) =>
      encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/');

const skillFilePath = (skillPath: string, file = 'SKILL.md') => (skillPath ? `${skillPath}/${file}` : file);
const last = (path: string) => path.split('/').at(-1) ?? '';
const isRateLimit = (r: HubResponse) =>
  r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0');
const tooLarge = () => new HermesHomeError('blocked', 'The skill has too many files or is too large to add.');

export interface GitHubSourceOptions {
  /** Whombat's `github` source: only `ALLOWED_REPOS` are read. */
  allowedOnly?: boolean;
  /** The taps a search reads. */
  taps?: readonly Tap[];
  log?: (level: 'info' | 'warn', msg: string) => void;
}

export class GitHubSource {
  readonly id = 'github';
  /** GitHub's limit for anonymous requests ran out during this step. */
  rateLimited = false;
  readonly taps: readonly Tap[];
  private readonly allowedOnly: boolean;
  private readonly log: (level: 'info' | 'warn', msg: string) => void;
  private readonly trees = new Map<string, Promise<Tree | null>>();
  private readonly revisions = new Map<string, string>();
  private readonly groupings = new Map<string, Promise<Map<string, string> | null>>();
  private rawUnusable = false;

  constructor(
    readonly http: HubHttp,
    options: GitHubSourceOptions = {},
  ) {
    this.allowedOnly = options.allowedOnly ?? false;
    this.taps = options.taps ?? [];
    this.log = options.log ?? (() => {});
  }

  private allowed(identifier: string): boolean {
    return !this.allowedOnly || ALLOWED_REPOS.has(githubRepo(identifier) ?? '');
  }

  trustFor(identifier: string): string {
    return githubTrust(identifier);
  }

  async search(query: string, limit: number): Promise<SkillMeta[]> {
    const q = query.toLowerCase();
    const results: SkillMeta[] = [];
    for (const tap of this.taps) {
      try {
        for (const skill of await this.listSkillsInRepo(tap.repo, tap.path, tap.bucket))
          if (matchesQuery(q, skill.name, skill.description, skill.tags)) results.push(skill);
      } catch (err) {
        if (this.http.signal.aborted) throw err;
      }
    }
    return dedupeByTrust(results).slice(0, limit);
  }

  /** The skill's folder at one revision of its repository; null when it can't be had or isn't safe. */
  async fetch(identifier: string): Promise<SkillBundle | null> {
    const split = splitRepoId(identifier);
    if (!split || !this.allowed(identifier)) return null;
    const [repo, skillPath] = split;
    const skillDir = skillPath.replace(/\/+$/, '');
    // The tree first, so every file (SKILL.md too) comes from the revision its paths were checked against.
    const tree = await this.repoTree(repo);
    const pinned = this.revisions.get(repo);
    const skillMd = await this.fileContent(repo, skillFilePath(skillDir), pinned);
    if (skillMd === null) return null;
    const referenced = referencedSupportPaths(skillMd);
    if (referenced === null) return null;
    const files = new Map<string, string | Buffer>([['SKILL.md', skillMd]]);
    let revision = '';
    if (tree) {
      const complete = await this.collectTreeFiles(repo, skillDir, tree.entries, pinned, referenced, files);
      if (complete === null) return null;
      // A file that didn't come: no revision recorded, so the next update check fetches the skill again.
      revision = complete ? (pinned ?? tree.branch) : '';
    } else {
      for (const rel of [...referenced].sort())
        await this.addFile(repo, skillFilePath(skillDir, rel), rel, files);
    }
    const url = revision
      ? `https://github.com/${repo}/tree/${revision}${skillPath ? `/${skillPath}` : ''}`
      : `https://github.com/${repo}/${skillPath}`;
    return {
      name: last(skillDir) || last(repo),
      files,
      source: 'github',
      identifier,
      trust: this.trustFor(identifier),
      metadata: { source_url: url, source_revision: revision },
    };
  }

  /** The revision the default branch is at now (one cached tree lookup), or ''. */
  async currentRevision(identifier: string): Promise<string> {
    const split = splitRepoId(identifier);
    if (!split) return '';
    await this.repoTree(split[0]);
    return this.revisions.get(split[0]) ?? '';
  }

  /** A skill's `SKILL.md` read for its name and description (a preview without its files). */
  async inspect(identifier: string): Promise<SkillMeta | null> {
    const split = splitRepoId(identifier);
    if (!split || !this.allowed(identifier)) return null;
    const repo = split[0];
    const skillPath = split[1].replace(/\/+$/, '');
    const content = await this.fileContent(repo, skillFilePath(skillPath));
    if (!content) return null;
    const fm = parseFrontmatter(content);
    let tags = hermesTags(fm);
    if (!Array.isArray(tags) || tags.length === 0) tags = Array.isArray(fm.tags) ? fm.tags : [];
    const provider = providerFor(repo);
    return {
      name: fm.name != null ? String(fm.name) : last(skillPath) || last(repo),
      description: fm.description != null ? String(fm.description) : '',
      source: 'github',
      identifier,
      trust: this.trustFor(identifier),
      repo,
      path: skillPath,
      tags: (tags as unknown[]).map(String),
      extra: provider ? { provider } : {},
    };
  }

  /** The skills in one folder of a repository (one level down), cached an hour. */
  async listSkillsInRepo(repo: string, path: string, bucket?: string): Promise<SkillMeta[]> {
    const key = `gh_${repo}_${path}_${bucket ?? ''}`;
    const cached = await this.http.readCache(key, LISTING_TTL_MS);
    if (Array.isArray(cached)) return cached as SkillMeta[];
    const prefix = path.replace(/\/+$/, '');
    const res = await this.apiGet(`${API}/${repo}/contents/${quotePath(prefix)}`);
    if (res?.status !== 200) return [];
    let entries: unknown;
    try {
      entries = JSON.parse(res.body.toString('utf8'));
    } catch {
      return [];
    }
    if (!Array.isArray(entries)) return [];
    const groupings = await this.skillshGroupings(repo);
    const dirs = entries
      .filter((e): e is { name: string; type: string } => !!e && typeof e === 'object' && e.type === 'dir')
      .map((e) => String(e.name))
      .filter((name) => !name.startsWith('.') && !name.startsWith('_'));
    const metas = await mapLimit(dirs, PARALLEL, (dir) =>
      this.inspect(prefix ? `${repo}/${prefix}/${dir}` : `${repo}/${dir}`).catch(() => null),
    );
    const skills: SkillMeta[] = [];
    metas.forEach((meta, i) => {
      if (!meta) return;
      const category = groupings?.get(meta.name) ?? groupings?.get(dirs[i] as string) ?? bucket;
      if (category) meta.extra.category = category;
      skills.push(meta);
    });
    await this.http.writeCache(key, skills);
    return skills;
  }

  /** `(default branch, entries)` of a repository's whole tree, or null (truncated or unreachable); kept per step. */
  repoTree(repo: string): Promise<Tree | null> {
    let hit = this.trees.get(repo);
    if (!hit) {
      hit = this.loadTree(repo).catch((err) => {
        if (this.http.signal.aborted) throw err;
        return null;
      });
      this.trees.set(repo, hit);
    }
    return hit;
  }

  private async loadTree(repo: string): Promise<Tree | null> {
    const info = (await this.apiJson(`${API}/${repo}`)) as { default_branch?: unknown } | null;
    if (!info) return null;
    const branch = typeof info.default_branch === 'string' ? info.default_branch : 'main';
    const tree = (await this.apiJson(`${API}/${repo}/git/trees/${quotePath(branch)}`, {
      params: { recursive: '1' },
      timeoutMs: 30_000,
      maxBytes: TREE_MAX_BYTES,
    })) as { truncated?: unknown; sha?: unknown; tree?: unknown } | null;
    if (!tree || tree.truncated) return null;
    if (typeof tree.sha === 'string' && tree.sha) this.revisions.set(repo, tree.sha);
    return { branch, entries: Array.isArray(tree.tree) ? (tree.tree as TreeEntry[]) : [] };
  }

  /** Every file of the folder from the tree; null on an unsafe path or a linked file that is a link; false on a gap. */
  private async collectTreeFiles(
    repo: string,
    skillPath: string,
    entries: readonly TreeEntry[],
    ref: string | undefined,
    referenced: ReadonlySet<string>,
    files: Map<string, string | Buffer>,
  ): Promise<boolean | null> {
    const prefix = skillPath ? `${skillPath}/` : '';
    const notRegular = new Set<string>();
    const wanted: [string, string][] = [];
    for (const item of entries) {
      const itemPath = typeof item.path === 'string' ? item.path : '';
      if (!itemPath.startsWith(prefix)) continue;
      const rel = itemPath.slice(prefix.length);
      if (item.type !== 'blob' || item.mode === '120000') {
        notRegular.add(rel);
        continue;
      }
      if (rel === 'SKILL.md' || skipBundleFile(rel)) continue;
      try {
        wanted.push([validateBundlePath(rel), itemPath]);
      } catch {
        this.log('warn', `skills · hub: an unsafe file path in a skill: ${itemPath}`);
        return null;
      }
    }
    if (wanted.length + 1 > BUNDLE_FILES_MAX) throw tooLarge();
    const got = await mapLimit(wanted, PARALLEL, ([rel, itemPath]) =>
      this.addFile(repo, itemPath, rel, files, ref),
    );
    let bytes = 0;
    for (const content of files.values())
      bytes += typeof content === 'string' ? Buffer.byteLength(content) : content.length;
    if (bytes > BUNDLE_BYTES_MAX) throw tooLarge();
    for (const rel of [...referenced].sort()) {
      // A linked file that is a link (or a folder) in the tree is an escape attempt; one that is missing is a gap.
      if (notRegular.has(rel)) return null;
      if (!files.has(rel)) this.log('info', `skills · hub: a linked file is missing: ${prefix}${rel}`);
    }
    return got.every(Boolean);
  }

  private async addFile(
    repo: string,
    itemPath: string,
    rel: string,
    files: Map<string, string | Buffer>,
    ref?: string,
  ): Promise<boolean> {
    const content = await this.fileBytes(repo, itemPath, ref);
    if (content === null) {
      this.log('info', `skills · hub: a skill file didn't come: ${itemPath}`);
      return false;
    }
    files.set(rel, content);
    return true;
  }

  /** `<name>/SKILL.md` anywhere in the tree (or a lone generic skills folder), as an identifier; null when not. */
  async findSkillInRepoTree(repo: string, name: string): Promise<string | null> {
    const tree = await this.repoTree(repo);
    if (!tree) return null;
    const suffix = `/${name}/SKILL.md`;
    const dirs: string[] = [];
    for (const e of tree.entries) {
      const path = typeof e.path === 'string' ? e.path : '';
      if (e.type !== 'blob' || e.mode === '120000' || !`/${path}`.endsWith('/SKILL.md')) continue;
      if (path.endsWith(suffix) || path === suffix.slice(1))
        return `${repo}/${path.slice(0, -'/SKILL.md'.length)}`;
      dirs.push(path.slice(0, -'SKILL.md'.length).replace(/\/+$/, ''));
    }
    const lone = dirs.length === 1 ? dirs[0] : null;
    return lone === 'skills' || lone === '.agents/skills' || lone === '.claude/skills'
      ? `${repo}/${lone}`
      : null;
  }

  /** `owner/repo/` when the repository's only `SKILL.md` is at its root. */
  async findRepoRootSkill(repo: string): Promise<string | null> {
    const tree = await this.repoTree(repo);
    if (!tree) return null;
    const mds = tree.entries
      .filter((e) => e.type === 'blob' && e.mode !== '120000' && typeof e.path === 'string')
      .map((e) => e.path as string)
      .filter((p) => p === 'SKILL.md' || p.endsWith('/SKILL.md'));
    return mds.length === 1 && mds[0] === 'SKILL.md' ? `${repo}/` : null;
  }

  /** A text file, or null (missing, or not UTF-8). */
  async fileContent(repo: string, path: string, ref?: string): Promise<string | null> {
    const bytes = await this.fileBytes(repo, path, ref);
    return bytes === null ? null : textOf(bytes);
  }

  /** A file's bytes: pinned ones from raw.githubusercontent.com first, else the contents API. */
  async fileBytes(repo: string, path: string, ref?: string): Promise<Buffer | null> {
    if (ref && !this.rawUnusable) {
      try {
        const raw = await this.http.get(
          `https://raw.githubusercontent.com/${repo}/${ref}/${quotePath(path)}`,
          {
            timeoutMs: 15_000,
          },
        );
        if (raw.status === 200) return raw.body;
        if (raw.status === 404) return null;
      } catch (err) {
        if (this.http.signal.aborted) throw err;
        if (err instanceof HubTransportError) this.rawUnusable = true;
        else throw err;
      }
    }
    const res = await this.apiGet(`${API}/${repo}/contents/${quotePath(path)}`, {
      ...(ref ? { params: { ref } } : {}),
      accept: ACCEPT_RAW,
    });
    return res?.status === 200 ? res.body : null;
  }

  private async skillshGroupings(repo: string): Promise<Map<string, string> | null> {
    let hit = this.groupings.get(repo);
    if (!hit) {
      hit = this.fileContent(repo, 'skills.sh.json')
        .then((text) => (text ? parseGroupings(text) : null))
        .catch(() => null);
      this.groupings.set(repo, hit);
    }
    return hit;
  }

  private async apiJson(
    url: string,
    options: { params?: Record<string, string>; timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<Record<string, unknown> | null> {
    const res = await this.apiGet(url, options);
    if (res?.status !== 200) return null;
    try {
      const data = JSON.parse(res.body.toString('utf8')) as unknown;
      return data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  /**
   * A GET of GitHub's API with Hermes's retries: GitHub's limit waited out (at most a minute), server errors and
   * dropped connections tried three times; the limit still out at the end marks the source rate-limited.
   */
  async apiGet(
    url: string,
    options: { params?: Record<string, string>; timeoutMs?: number; maxBytes?: number; accept?: string } = {},
  ): Promise<HubResponse | null> {
    const retries = 3;
    let backoff = 1;
    let lastRes: HubResponse | null = null;
    for (let attempt = 0; attempt < retries; attempt++) {
      const lastAttempt = attempt >= retries - 1;
      let wait = backoff;
      try {
        const res = await this.http.get(url, {
          headers: { Accept: options.accept ?? ACCEPT_JSON },
          timeoutMs: options.timeoutMs ?? 15_000,
          ...(options.params ? { params: options.params } : {}),
          ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
        });
        lastRes = res;
        if (res.status === 200) return res;
        if (res.status === 403 || res.status === 429) {
          const limited = isRateLimit(res);
          if (!limited || lastAttempt) {
            if (limited) this.rateLimited = true;
            return res;
          }
          const after = retryAfterSeconds(res.headers);
          const reset = Number(res.headers.get('x-ratelimit-reset'));
          if (after !== null) wait = Math.min(after, 60);
          else if (Number.isFinite(reset)) {
            const delta = reset - Date.now() / 1000;
            if (delta > 0 && delta <= 60) wait = delta;
          }
        } else if (res.status < 500 || res.status >= 600 || lastAttempt) return res;
      } catch (err) {
        if (this.http.signal.aborted || err instanceof HubBlockedError) {
          if (err instanceof HubBlockedError) return null;
          throw err;
        }
        if (!(err instanceof HubTransportError)) throw err;
        if (lastAttempt) return null;
      }
      await this.http.sleep(wait * 1000);
      backoff = Math.min(backoff * 2, 30);
    }
    return lastRes;
  }
}

/** A repository's `skills.sh.json` groupings as `{skill → title}` (the first grouping wins). */
export function parseGroupings(text: string): Map<string, string> | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const groupings = (data as { groupings?: unknown } | null)?.groupings;
  if (!Array.isArray(groupings)) return null;
  const out = new Map<string, string>();
  for (const g of groupings) {
    const title = (g as { title?: unknown } | null)?.title;
    const skills = (g as { skills?: unknown } | null)?.skills;
    if (typeof title !== 'string' || !Array.isArray(skills)) continue;
    for (const s of skills) if (typeof s === 'string' && s && !out.has(s)) out.set(s, title);
  }
  return out;
}
