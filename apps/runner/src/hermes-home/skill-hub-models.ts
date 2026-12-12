/**
 * The skill hub's shapes and pure rules, as Hermes 1.0.2's hub keeps them (`tools/skills_hub_models.py`,
 * `tools/skills_guard.py`): what a search result and a downloaded skill carry, which paths a download may write, how a
 * skill's content is hashed for the lock and the update check, and which files a `SKILL.md` links to. The hashes and the
 * trust words must stay Hermes's: the lock in the skills folder is read by older releases too.
 */
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { SKILL_HUB_GITHUB_REPOS } from '@whombat/core';
import { parse } from 'yaml';

/** One search result (`SkillMeta`). */
export interface SkillMeta {
  name: string;
  description: string;
  /** `official`, `github`, `skills.sh`, `skills-sh` or `hermes-index`. */
  source: string;
  identifier: string;
  trust: string;
  repo: string | null;
  path: string | null;
  tags: string[];
  extra: Record<string, unknown>;
}

/** A downloaded skill before its scan (`SkillBundle`): relative path → text or bytes. */
export interface SkillBundle {
  name: string;
  files: Map<string, string | Buffer>;
  source: string;
  identifier: string;
  trust: string;
  metadata: Record<string, unknown>;
}

/** Whombat's three sources. */
export const SOURCES = ['official', 'github', 'skills-sh'] as const;
export type HubSource = (typeof SOURCES)[number];

/** Hermes's trusted repositories (`skills_guard.TRUSTED_REPOS`), matched as Hermes matches them: exactly. */
export const TRUSTED_REPOS: ReadonlySet<string> = new Set([
  'openai/skills',
  'anthropics/skills',
  'huggingface/skills',
  'NVIDIA/skills',
  'wandb/skills',
  'qdrant/skills',
  'pinecone-io/skills',
  'makenotion/skills',
  'Airtable/skills',
  'Shopify/Shopify-AI-Toolkit',
]);

/** A GitHub tap: a folder of skills in a repository (`GitHubSource.DEFAULT_TAPS`). */
export interface Tap {
  repo: string;
  path: string;
  bucket?: string;
}

/** Use the same repositories as Settings. Trust alone never opts a repository into search. */
export const ALLOWED_TAPS: readonly Tap[] = SKILL_HUB_GITHUB_REPOS.flatMap<Tap>((repo) =>
  repo === 'openai/skills'
    ? [
        { repo, path: 'skills/.curated/' },
        { repo, path: 'skills/.system/' },
      ]
    : [{ repo, path: 'skills/' }],
);

/** The allowed repositories, lower case. */
export const ALLOWED_REPOS: ReadonlySet<string> = new Set(ALLOWED_TAPS.map((t) => t.repo.toLowerCase()));

/** Provider labels of the taps (`GITHUB_TAP_PROVIDERS`), keyed lower case. */
const PROVIDERS: Readonly<Record<string, string>> = {
  'openai/skills': 'OpenAI',
  'anthropics/skills': 'Anthropic',
  'huggingface/skills': 'HuggingFace',
  'nvidia/skills': 'NVIDIA',
  'wandb/skills': 'Weights & Biases',
  'qdrant/skills': 'Qdrant',
  'pinecone-io/skills': 'Pinecone',
  'makenotion/skills': 'Notion',
  'airtable/skills': 'Airtable',
  'shopify/shopify-ai-toolkit': 'Shopify',
};

export const providerFor = (repo: string): string | null => PROVIDERS[repo.trim().toLowerCase()] ?? null;

export const TRUST_RANK: Readonly<Record<string, number>> = { builtin: 2, trusted: 1, community: 0 };
export const rankOf = (trust: string) => TRUST_RANK[trust] ?? 0;

/** skills.sh's id as a result names it (`skills.sh`) or a lock does (`skills-sh`). */
export const sourceOf = (source: string): string =>
  source === 'skills.sh' || source === 'skills-sh' ? 'skills-sh' : source;

/** `owner/repo` of a GitHub identifier, lower case; null when it names no path in a repository. */
export function githubRepo(identifier: string): string | null {
  const parts = identifier
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/');
  return parts.length >= 3 && parts[0] && parts[1] ? `${parts[0]}/${parts[1]}`.toLowerCase() : null;
}

/** `owner/repo/path…` → `[owner/repo, path…]` (`_split_repo_id`; the path may be empty: the repository's root). */
export function splitRepoId(identifier: string): [string, string] | null {
  const a = identifier.indexOf('/');
  if (a < 0) return null;
  const b = identifier.indexOf('/', a + 1);
  if (b < 0) return null;
  return [identifier.slice(0, b), identifier.slice(b + 1)];
}

/** The trust Hermes's guard scans with for a source (`_resolve_trust_level`). */
export function trustOfSource(source: string): string {
  const prefix =
    ['skills-sh/', 'skills.sh/', 'skils-sh/', 'skils.sh/'].find((p) => source.startsWith(p)) ?? '';
  const src = source.slice(prefix.length);
  if (src === 'agent-created') return 'agent-created';
  if (src === 'official') return 'builtin';
  for (const t of TRUSTED_REPOS) if (src === t || src.startsWith(`${t}/`)) return 'trusted';
  return 'community';
}

/** A GitHub identifier's trust (`GitHubSource.trust_level_for`). */
export function githubTrust(identifier: string): string {
  const parts = identifier.split('/');
  return parts.length >= 2 && TRUSTED_REPOS.has(`${parts[0]}/${parts[1]}`) ? 'trusted' : 'community';
}

/** Keeps one result per identifier, the more trusted copy (the first on a tie) (`_dedupe_by_trust`). */
export function dedupeByTrust(results: Iterable<SkillMeta>): SkillMeta[] {
  const seen = new Map<string, SkillMeta>();
  for (const r of results) {
    const kept = seen.get(r.identifier);
    if (!kept || rankOf(r.trust) > rankOf(kept.trust)) seen.set(r.identifier, r);
  }
  return [...seen.values()];
}

/** Case-insensitive substring match over the joined fields; an empty query matches everything. */
export function matchesQuery(queryLower: string, ...fields: unknown[]): boolean {
  const parts = fields.map((f) => (Array.isArray(f) ? f.map(String).join(' ') : String(f ?? '')));
  return parts.join(' ').toLowerCase().includes(queryLower);
}

/* Paths ------------------------------------------------------------------------------------------------------------ */

/** A path a download names, normalized, or a thrown `Error` (`_normalize_bundle_path`). */
function normalizeBundlePath(value: unknown, field: string, nested: boolean): string {
  if (typeof value !== 'string') throw new Error(`Unsafe ${field}: expected a string`);
  const raw = value.trim();
  if (!raw) throw new Error(`Unsafe ${field}: empty path`);
  const normalized = raw.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((p) => p !== '' && p !== '.');
  if (
    normalized.startsWith('/') ||
    parts.length === 0 ||
    parts.some((p) => p === '..' || p.includes(':') || p.includes('\0')) ||
    (!nested && parts.length !== 1)
  )
    throw new Error(`Unsafe ${field}: ${value}`);
  return parts.join('/');
}

export const validateSkillName = (name: unknown) => normalizeBundlePath(name, 'skill name', false);
export const validateParentPath = (category: unknown) =>
  normalizeBundlePath(category, 'install parent path', true);
export const validateBundlePath = (path: unknown) => normalizeBundlePath(path, 'bundle file path', true);

/** A lock entry's `install_path`: relative, inside, ending in the skill's name (`_normalize_lock_install_path`). */
export function normalizeLockInstallPath(installPath: unknown, name: string): string {
  const safe = validateSkillName(name);
  const normalized = normalizeBundlePath(installPath, 'install path', true);
  if (normalized.split('/').at(-1) !== safe) throw new Error(`Unsafe install path: ${String(installPath)}`);
  return normalized;
}

/** Dot files, bytecode and caches never ship in a download (`_skip_bundle_file`). */
export function skipBundleFile(rel: string): boolean {
  const base = rel.split('/').at(-1) ?? '';
  return base.startsWith('.') || base.endsWith('.pyc') || rel.split('/').includes('__pycache__');
}

/** Folders no skill is looked for in (`EXCLUDED_SKILL_DIRS`), and the support folders of a skill. */
export const EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.github',
  '.hub',
  '.archive',
  '.curator_backups',
  '.locks',
  '.hermes-dist',
  '.venv',
  'venv',
  'node_modules',
  'site-packages',
  '__pycache__',
  '.tox',
  '.nox',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
]);
export const SUPPORT_DIRS: ReadonlySet<string> = new Set(['references', 'templates', 'assets', 'scripts']);

/* Front matter ------------------------------------------------------------------------------------------------------ */

/** A `SKILL.md`'s front matter as a mapping, `{}` when it has none or it doesn't read (`_parse_frontmatter`). */
export function parseFrontmatter(content: string): Record<string, unknown> {
  const text = content.replace(/^﻿/, '');
  if (!text.startsWith('---')) return {};
  const end = /\n---\s*\n/.exec(text.slice(3));
  if (!end) return {};
  try {
    const data = parse(text.slice(3, end.index + 3), { maxAliasCount: 10, uniqueKeys: false }) as unknown;
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** `metadata.hermes.tags`, else `[]`. */
export function hermesTags(fm: Record<string, unknown>): unknown {
  return record(record(fm.metadata)?.hermes)?.tags ?? [];
}

/** An official catalog stub's pointer (`metadata.hermes.upstream: {repo, path}`), or null for a skill of its own. */
export function upstreamPointer(fm: Record<string, unknown>): { repo: string; path: string } | null {
  const upstream = record(record(record(fm.metadata)?.hermes)?.upstream);
  if (!upstream) return null;
  const strip = (v: unknown) =>
    String(v ?? '')
      .trim()
      .replace(/^\/+|\/+$/g, '');
  const repo = strip(upstream.repo);
  const path = strip(upstream.path);
  if (repo.split('/').length !== 2 || !repo || !path) return null;
  const parts = path.split('/').filter((p) => p !== '' && p !== '.');
  return parts.length === 0 || parts.includes('..') ? null : { repo, path: parts.join('/') };
}

/** Text of a downloaded file (`str` as is, bytes as UTF-8), or null when it isn't UTF-8. */
export function textOf(content: string | Buffer): string | null {
  if (typeof content === 'string') return content;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return null;
  }
}

/* Linked files ------------------------------------------------------------------------------------------------------ */

const SUPPORT_LINK =
  /(?:\]\(|`|(?:^|[\s"']))((?:references|templates|scripts|assets|examples)\/[^\s)`"'<>]+)/gm;
const SUSPICIOUS_LINK =
  /(?:references|templates|scripts|assets|examples)\/(?:[^\s)`"'<>]*\/)?\.\.(?:\/|\n?$)/;
const VALUELESS_FLAG = /^(?:[A-Za-z0-9_~-]|%[0-9A-Fa-f]{2})+$/;
const SAMEDIR_LINK = /\]\(([^)\s"'<>]+)/g;
const SAMEDIR_NAME = /^(?:\.\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ALLOWED_SUPPORT = new Set(['references', 'templates', 'scripts', 'assets', 'examples']);

/** Python's `unquote`: `%xx` runs decoded as UTF-8, anything else left as it is. */
export function unquote(value: string): string {
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8');
    }
  });
}

/** `urlsplit`'s scheme, path and query of a link. */
function splitUrl(value: string): { scheme: string; path: string; query: string } {
  let rest = value;
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  let query = '';
  const q = rest.indexOf('?');
  if (q >= 0) {
    query = rest.slice(q + 1);
    rest = rest.slice(0, q);
  }
  let scheme = '';
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(rest);
  if (m) {
    scheme = (m[1] as string).toLowerCase();
    rest = rest.slice(m[0].length);
    if (rest.startsWith('//')) {
      const slash = rest.indexOf('/', 2);
      rest = slash < 0 ? '' : rest.slice(slash);
    }
  }
  return { scheme, path: rest, query };
}

const queryIsConcrete = (query: string) =>
  query.split('&').every((part) => (part.includes('=') && !!part.split('=')[0]) || VALUELESS_FLAG.test(part));

/**
 * The files a `SKILL.md` links to that a download takes along (`_referenced_support_paths`): its support folders'
 * files and same-folder links with an extension; null when a link tries to leave the folder (refused, fail closed).
 */
export function referencedSupportPaths(skillMd: string): Set<string> | null {
  const normalized = skillMd.replace(/\\/g, '/');
  if (SUSPICIOUS_LINK.test(normalized)) return null;
  const paths = new Set<string>();
  for (const m of normalized.matchAll(SUPPORT_LINK)) {
    const candidate = (m[1] as string).replace(/[.,;:]+$/, '');
    const parsed = splitUrl(candidate);
    const raw = unquote(parsed.path);
    if (candidate.endsWith('?') || /[*?[\]]/.test(raw) || (parsed.query && !queryIsConcrete(parsed.query)))
      continue;
    let safe: string;
    try {
      safe = validateBundlePath(raw);
    } catch {
      return null;
    }
    if (!ALLOWED_SUPPORT.has(safe.split('/')[0] as string)) continue;
    const base = safe.split('/').at(-1) ?? '';
    if (/[*?<>]/.test(safe) || !/[A-Za-z0-9]$/.test(base)) continue;
    paths.add(safe);
  }
  for (const m of normalized.matchAll(SAMEDIR_LINK)) {
    const raw = (m[1] as string).replace(/[.,;:]+$/, '');
    let name = unquote(splitUrl(raw).path);
    if (name.startsWith('./')) name = name.slice(2);
    if (!name || raw.includes('://') || /^(mailto:|#|\/)/.test(raw)) continue;
    // A link to a document outside the skill's folder is prose: nothing is fetched for it.
    if (name.startsWith('..')) continue;
    if (
      name.includes('/') ||
      name.toLowerCase() === 'skill.md' ||
      !name.replace(/^\.+/, '').includes('.') ||
      !SAMEDIR_NAME.test(name)
    )
      continue;
    try {
      paths.add(validateBundlePath(name));
    } catch {
      return null;
    }
  }
  // Two names that differ only in case would land on one file: neither is taken.
  const folded = new Map<string, string[]>();
  for (const p of [...paths].sort()) folded.set(p.toLowerCase(), [...(folded.get(p.toLowerCase()) ?? []), p]);
  for (const group of folded.values()) if (group.length > 1) for (const p of group) paths.delete(p);
  return paths;
}

/* Hashes ------------------------------------------------------------------------------------------------------------ */

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A download's content hash (`bundle_content_hash`): `sha256:` and 16 hex digits over its sorted paths and bytes. */
export function bundleContentHash(bundle: SkillBundle): string {
  const h = createHash('sha256');
  const files = new Map([...bundle.files].map(([p, c]) => [p.replace(/\\/g, '/'), c]));
  for (const rel of [...files.keys()].sort(compare)) {
    h.update(Buffer.from(rel, 'utf8'));
    h.update(Buffer.from([0]));
    const content = files.get(rel) as string | Buffer;
    h.update(typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
  }
  return `sha256:${h.digest('hex').slice(0, 16)}`;
}

/** Every file of a folder as `[relative path, absolute path]` (links to files followed, linked folders not). */
async function filesBelow(dir: string): Promise<[string, string][]> {
  const out: [string, string][] = [];
  const walk = async (d: string, rel: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(abs, r);
      else if (e.isFile()) out.push([r, abs]);
      else if (e.isSymbolicLink() && (await stat(abs).catch(() => null))?.isFile()) out.push([r, abs]);
    }
  };
  await walk(dir, '');
  return out.sort((a, b) => compare(a[0], b[0]));
}

/** A folder's full content digest (`_content_digest`, hex). */
export async function contentDigest(dir: string): Promise<string> {
  const h = createHash('sha256');
  for (const [rel, abs] of await filesBelow(dir)) {
    h.update(Buffer.from(`${rel}\0`, 'utf8'));
    h.update(await readFile(abs));
  }
  return h.digest('hex');
}

/** A folder's content hash as the lock records it (`content_hash`): the same rule as `bundleContentHash`. */
export async function contentHash(dir: string): Promise<string> {
  return `sha256:${(await contentDigest(dir)).slice(0, 16)}`;
}

/** Now as Python's `datetime.now(UTC).isoformat()` writes it, as Hermes writes its lock's times. */
export function pyIsoNow(date = new Date()): string {
  return `${date.toISOString().slice(0, 23)}000+00:00`;
}

/** The link a person can follow to where a skill came from (`source_url_for_bundle`). */
export function sourceUrlForBundle(bundle: SkillBundle): string {
  const explicit = bundle.metadata.source_url || bundle.metadata.url;
  if (explicit) return String(explicit);
  if (bundle.source === 'github') {
    const a = bundle.identifier.indexOf('/');
    const b = a < 0 ? -1 : bundle.identifier.indexOf('/', a + 1);
    if (a >= 0) {
      const repo = b < 0 ? bundle.identifier : bundle.identifier.slice(0, b);
      return `https://github.com/${repo}${b < 0 ? '' : `/tree/main/${bundle.identifier.slice(b + 1)}`}`;
    }
  }
  return bundle.identifier;
}
