/**
 * Read-only skill discovery and viewing for Digger: Whombat's own skills (`whombat:settings`, `whombat:council`,
 * `whombat:delegate`, `whombat:connection-pages`, `whombat:expert`) plus any skills installed in the person's profile (`skills/<name>/SKILL.md`),
 * honouring disabled skills and safe path containment. Writing skills and the hub stay out of the pilot.
 */
import { type Dirent, existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { hermesToolNameNote, hermesToolNamesIn } from './hermes-names.js';

export const WHOMBAT_SKILLS_NAMESPACE = 'whombat';

export const SKILL_PROMPT_DESC_LIMIT = 60;
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

/** Whombat's own skills and the index descriptions registered by the Hermes plugin. */
export const WHOMBAT_OWN_SKILLS: Readonly<Record<string, string>> = {
  settings:
    "Whombat's settings: where everything is, and changing it for the person when they ask (Wi-Fi, backups, notifications, the screen, what you may do).",
  council:
    "The council: several AI models of different companies on one question, each on its own in T3 Code, led there by one thread to one answer, plan or result (review, research, improve a project until they score it high), and the person's council (who sits on it, models, effort).",
  delegate:
    'Handing a list of coding tasks to T3 Code from one checklist card: the person ticks them, one thread leads them in one pull request, Whombat checks and merges the work, you follow it on the card and change it when the person talks about it.',
  'connection-pages':
    'A logo and a page of its own for a Custom connection (an MCP server or API you set up): find its SVG logo, and build its page from what it can read with connection_look.',
  expert:
    "How Whombat works: what each part is for, what it can and can't do, what's new, and why something didn't happen as the person expected (a notification, an automation, a backup, an answer).",
};

export const WHOMBAT_OWN_SKILL_NAMES = Object.keys(WHOMBAT_OWN_SKILLS) as readonly string[];

/** Hermes's own manual (how to set Hermes up): never seeded on a Whombat and never listed in Settings → Skills. */
export const HERMES_MANUAL_SKILL = 'hermes-agent';

const EXCLUDED_DIRS = new Set([
  '.git',
  '.github',
  '.hub',
  '.archive',
  '.curator_backups',
  '.locks',
  '.hermes-dist',
  '.whombat',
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

const SUPPORT_DIRS = ['references', 'templates', 'assets', 'scripts'] as const;
const SKILL_FILE_EXTS = new Set(['.md', '.py', '.yaml', '.yml', '.json', '.tex', '.sh']);

const PLATFORM_MAP: Record<string, string> = {
  macos: 'darwin',
  linux: 'linux',
  windows: 'win32',
};

const NAMESPACE_RE = /^[a-zA-Z0-9_-]+$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const LAST_WS_RE = /\s\S*$/;
const CLIP_TRAIL_RE = /[\s.,;:\-\u2013\u2014(/]+$/;

/**
 * When Hermes's skills index shows a skill (`metadata.hermes.*`): only while every `requires_*` toolset or tool is
 * there, only while no `fallback_for_*` one is (a fallback for something the turn has is noise), and only in the
 * listed session platforms.
 */
export interface SkillConditions {
  requires_toolsets: string[];
  requires_tools: string[];
  fallback_for_toolsets: string[];
  fallback_for_tools: string[];
  session_platforms: string[];
}

export interface SkillFrontmatter {
  name?: string;
  description?: string;
  platforms?: string[];
  tags?: string[];
  related_skills?: string[];
  compatibility?: string;
  /** Runtime environments the skill is for (`environments:`); one of them active is enough. */
  environments?: string[];
  /** Apps the skill needs (`requires_apps:`). */
  requires_apps?: string[];
  conditions: SkillConditions;
  raw: Record<string, unknown>;
}

export interface SkillEntry {
  /** Loadable name passed to `skill_view(name)` (e.g. `whombat:settings` or a profile skill's name/path). */
  name: string;
  /** Declared frontmatter or folder name (without namespace). */
  bareName: string;
  description: string;
  category: string;
  source: 'whombat' | 'profile';
  skillDir: string;
  skillMdPath: string;
  /**
   * The heading the skills index files the skill under when it isn't `category`: a skill at the top of the skills
   * folder is its own (one row each, as in Hermes's index), while `skills_list` keeps calling them `general`.
   */
  indexCategory?: string;
  /** When the skills index shows it, from its `metadata.hermes`; absent: always. */
  conditions?: SkillConditions;
}

export interface SkillCatalogOptions {
  /** Directory holding Whombat's own skills (defaults to `packages/hermes-whombat/whombat_hermes/skills`). */
  whombatSkillsDir?: string;
  /** Person's profile skills directory (`<profile>/skills`), optional. */
  profileSkillsDir?: string | null;
  /** Skill names switched off (e.g. from `turn.start` `disabledSkills`). */
  disabledSkills?: readonly string[];
  /** Whether to also merge `.whombat/skills.json`'s `off` list when `profileSkillsDir` is set (default true). */
  readProfileDisabled?: boolean;
  /** Host platform override for tests (default `process.platform`). */
  platform?: NodeJS.Platform;
  /**
   * Whether each runtime environment a skill's `environments:` names is active here (default: detected, see
   * `detectSkillEnvironment`). Tests set it.
   */
  environments?: Readonly<Record<string, boolean>>;
}

export interface SkillViewResult {
  success: boolean;
  name?: string;
  description?: string;
  content?: string;
  file?: string;
  file_type?: string;
  is_binary?: boolean;
  tags?: string[];
  related_skills?: string[];
  path?: string;
  skill_dir?: string;
  linked_files?: Record<string, string[]> | null;
  available_files?: Record<string, string[]>;
  usage_hint?: string | null;
  readiness_status?: 'available' | 'unsupported';
  error?: string;
  available_skills?: string[];
  load_names?: string[];
  hint?: string;
  /** Which tools to use for the Hermes tool names the skill's text uses (absent when it uses none). */
  tool_names_note?: string;
}

export interface SkillViewOptions {
  /** The session the turn runs in, for `${HERMES_SESSION_ID}` in a skill's text (left as written when absent). */
  sessionId?: string | null;
}

/**
 * The folder beside a release's `digger.mjs` (and `runner.mjs`) that holds a copy of Whombat's own skills: a release
 * has no repository, and the Hermes plugin's copy sits in another package the pod can't read.
 */
export const BUNDLED_WHOMBAT_SKILLS_DIR = 'whombat-skills';

/**
 * Where Whombat's own skills are: `WHOMBAT_DIGGER_SKILLS_DIR` when set, else the copy beside a release's bundle
 * (`here` is the bundle's folder there), else the Hermes plugin's folder in this repository.
 */
export function defaultWhombatSkillsDir(
  env: NodeJS.ProcessEnv = process.env,
  here: string = dirname(fileURLToPath(import.meta.url)),
): string {
  const override = env.WHOMBAT_DIGGER_SKILLS_DIR?.trim();
  if (override) return override;
  const bundled = join(here, BUNDLED_WHOMBAT_SKILLS_DIR);
  if (existsSync(bundled)) return bundled;
  return resolve(here, '../../../hermes-whombat/whombat_hermes/skills');
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseListValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner
    .split(',')
    .map((item) => unquote(item))
    .filter(Boolean);
}

/** The header lines as plain `key: value` pairs and `- item` lists: the fallback when a header isn't valid YAML. */
function parseHeaderLines(yamlText: string): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  let currentListKey: string | null = null;
  for (const line of yamlText.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (currentListKey && /^\s+-\s+/.test(line)) {
      const item = unquote(line.replace(/^\s+-\s+/, ''));
      if (item) {
        const list = (raw[currentListKey] as string[]) ?? [];
        list.push(item);
        raw[currentListKey] = list;
      }
      continue;
    }
    currentListKey = null;
    if (/^\s/.test(line)) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (!key) continue;
    if (val === '') {
      currentListKey = key;
      raw[key] = [];
    } else if (val.startsWith('[') && val.endsWith(']')) {
      raw[key] = parseListValue(val);
    } else {
      raw[key] = unquote(val);
    }
  }
  return raw;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The header as YAML (nested `metadata.hermes`, block scalars, flow lists), as Hermes reads it: not a mapping gives
 * `{}`, and a header YAML can't read falls back to plain `key: value` lines, so one odd skill never hides the others.
 */
function parseHeader(yamlText: string): Record<string, unknown> {
  try {
    const data = parseYaml(yamlText, { maxAliasCount: 10, uniqueKeys: false, logLevel: 'error' }) as unknown;
    return isRecord(data) ? data : {};
  } catch {
    return parseHeaderLines(yamlText);
  }
}

const scalarOf = (v: unknown): string | undefined => {
  const text = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return text.trim() || undefined;
};

const listOf = (v: unknown): string[] | undefined => {
  if (Array.isArray(v)) {
    const items = v.map((x) => scalarOf(x)).filter((x): x is string => x !== undefined);
    return items.length > 0 ? items : undefined;
  }
  const text = scalarOf(v);
  if (!text) return undefined;
  const items = parseListValue(text);
  return items.length > 0 ? items : undefined;
};

/** `metadata.hermes`, where Hermes's skills keep their conditions, tags and related skills (`{}` when absent). */
function hermesMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  const metadata = raw.metadata;
  const hermes = isRecord(metadata) ? metadata.hermes : undefined;
  return isRecord(hermes) ? hermes : {};
}

export const emptySkillConditions = (): SkillConditions => ({
  requires_toolsets: [],
  requires_tools: [],
  fallback_for_toolsets: [],
  fallback_for_tools: [],
  session_platforms: [],
});

/** YAML frontmatter of a `SKILL.md`, with the fields Digger uses read the way Hermes reads them. */
export function parseSkillFrontmatter(content: string): { frontmatter: SkillFrontmatter; body: string } {
  const clean = content.replace(/^\uFEFF/, '');
  const match = FRONTMATTER_RE.exec(clean);
  if (!match) return { frontmatter: { conditions: emptySkillConditions(), raw: {} }, body: clean };

  const body = clean.slice(match[0].length);
  const raw = parseHeader(match[1] ?? '');
  const hermes = hermesMetadata(raw);
  const conditions = emptySkillConditions();
  for (const key of Object.keys(conditions) as Array<keyof SkillConditions>) {
    conditions[key] = listOf(hermes[key]) ?? [];
  }
  // Hermes strips quotes left around a description (a header that fell back to plain lines keeps them).
  const description =
    scalarOf(raw.description)
      ?.replace(/^['"]+|['"]+$/g, '')
      .trim() || undefined;

  return {
    frontmatter: {
      name: scalarOf(raw.name),
      description,
      platforms: listOf(raw.platforms),
      tags: listOf(hermes.tags) ?? listOf(raw.tags),
      related_skills: listOf(hermes.related_skills) ?? listOf(raw.related_skills),
      compatibility: scalarOf(raw.compatibility),
      environments: listOf(raw.environments),
      requires_apps: listOf(raw.requires_apps),
      conditions,
      raw,
    },
    body,
  };
}

/** Word-boundary description clipping matching Hermes's `clip_skill_description`. */
export function clipSkillDescription(desc: string, limit = SKILL_PROMPT_DESC_LIMIT): string {
  const clean = desc.trim();
  if (clean.length <= limit) return clean;
  const head = clean.slice(0, Math.max(1, limit - 2));
  const match = LAST_WS_RE.exec(head);
  if (!match || match.index === 0) return `${clean.slice(0, Math.max(1, limit - 3))}...`;
  return `${head.slice(0, match.index).replace(CLIP_TRAIL_RE, '')}...`;
}

function truncateDescription(desc: string): string {
  if (desc.length <= MAX_SKILL_DESCRIPTION_LENGTH) return desc;
  return `${desc.slice(0, MAX_SKILL_DESCRIPTION_LENGTH - 3)}...`;
}

/** Whether a skill's `platforms:` list matches the host platform (absent = all platforms). */
export function skillMatchesPlatform(
  platforms: readonly string[] | undefined,
  currentPlatform: NodeJS.Platform = process.platform,
): boolean {
  if (!platforms || platforms.length === 0) return true;
  for (const raw of platforms) {
    const norm = raw.trim().toLowerCase();
    const mapped = PLATFORM_MAP[norm] ?? norm;
    if (currentPlatform.startsWith(mapped)) return true;
  }
  return false;
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

const CONTAINER_CGROUP_MARKS = ['docker', 'podman', '/lxc/', 'kubepods', 'containerd', 'crio'];

async function detectEnvironment(tag: string): Promise<boolean> {
  switch (tag) {
    // Hermes's kanban board and its tools don't exist in Digger.
    case 'kanban':
      return false;
    case 'docker': {
      if ((await exists('/.dockerenv')) || (await exists('/run/.containerenv'))) return true;
      if (process.env.KUBERNETES_SERVICE_HOST) return true;
      const cgroup = await readFile('/proc/1/cgroup', 'utf8').catch(() => '');
      return CONTAINER_CGROUP_MARKS.some((mark) => cgroup.includes(mark));
    }
    case 's6':
      return (await exists('/run/s6')) || (await exists('/package/admin/s6-overlay'));
    default:
      return true;
  }
}

const environmentCache = new Map<string, Promise<boolean>>();

/**
 * Whether a runtime environment named in a skill's `environments:` is active here, as Hermes detects it: `kanban`
 * never (Digger has no kanban), `docker` inside a container, `s6` under s6-overlay, and any other name counts as
 * active (Hermes fails open on names it doesn't know). Detected once per process.
 */
export function detectSkillEnvironment(tag: string): Promise<boolean> {
  const key = tag.trim().toLowerCase();
  let found = environmentCache.get(key);
  if (!found) {
    found = detectEnvironment(key);
    environmentCache.set(key, found);
  }
  return found;
}

const SKILL_TEMPLATE_RE = /\$\{(HERMES_SKILL_DIR|HERMES_SESSION_ID)\}/g;

/**
 * A skill's text with `${HERMES_SKILL_DIR}` (its absolute folder) and `${HERMES_SESSION_ID}` filled in, as Hermes does
 * when a skill is viewed, so the scripts a skill runs are found where they are. A token without a value stays as
 * written, so whoever wrote the skill can see it wasn't filled.
 */
export function substituteSkillTemplateVars(
  content: string,
  skillDir: string | null | undefined,
  sessionId: string | null | undefined,
): string {
  const values: Record<string, string | null> = {
    HERMES_SKILL_DIR: skillDir ? resolve(skillDir) : null,
    HERMES_SESSION_ID: sessionId || null,
  };
  return content.replace(SKILL_TEMPLATE_RE, (whole, key: string) => values[key] ?? whole);
}

/** Reads disabled skill names from `<profileSkillsDir>/.whombat/skills.json` (empty when absent). */
export async function readDisabledSkills(profileSkillsDir: string): Promise<string[]> {
  try {
    const text = await readFile(join(profileSkillsDir, '.whombat', 'skills.json'), 'utf8');
    const parsed = JSON.parse(text) as { v?: unknown; off?: unknown } | null;
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 2 || !Array.isArray(parsed.off)) return [];
    return [...new Set(parsed.off.filter((x): x is string => typeof x === 'string' && x.length > 0))].sort();
  } catch {
    return [];
  }
}

function hasTraversal(input: string): boolean {
  const normalized = input.replaceAll('\\', '/');
  return normalized.split('/').some((seg) => seg === '..');
}

function skillLookupPathError(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Skill name must be a non-empty string.';
  const candidate = name.trim();
  if (isAbsolute(candidate) || candidate.startsWith('/') || WINDOWS_DRIVE_RE.test(candidate)) {
    return 'Skill name must be a relative path within the skills directory.';
  }
  if (hasTraversal(candidate)) return "Skill name cannot contain '..' path traversal components.";
  return null;
}

function toPosix(relPath: string): string {
  return sep === '/' ? relPath : relPath.split(sep).join('/');
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isWithinDir(target: string, root: string): Promise<boolean> {
  try {
    const [realTarget, realRoot] = await Promise.all([realpath(target), realpath(root)]);
    const rel = relative(realRoot, realTarget);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

async function collectFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectFilesRecursive(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** Lists linked support files (`references/`, `templates/`, `assets/`, `scripts/`) inside a skill directory. */
export async function listSkillLinkedFiles(
  skillDir: string,
  includeOther = false,
): Promise<Record<string, string[]> | null> {
  const groups: Record<string, string[]> = {};
  for (const sub of SUPPORT_DIRS) {
    const files = await collectFilesRecursive(join(skillDir, sub));
    const safe: string[] = [];
    for (const f of files) {
      if (await isWithinDir(f, skillDir)) safe.push(toPosix(relative(skillDir, f)));
    }
    if (safe.length > 0) groups[sub] = safe;
  }
  if (includeOther) {
    let entries: Dirent[] = [];
    try {
      entries = await readdir(skillDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const other: string[] = [];
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.isFile() && entry.name !== 'SKILL.md' && SKILL_FILE_EXTS.has(extname(entry.name))) {
        const full = join(skillDir, entry.name);
        if (await isWithinDir(full, skillDir)) other.push(entry.name);
      }
    }
    if (other.length > 0) groups.other = other;
  }
  return Object.keys(groups).length > 0 ? groups : null;
}

async function walkProfileSkillFiles(root: string, maxDepth = 4): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const hasSkillMd = dir !== root && entries.some((e) => e.isFile() && e.name === 'SKILL.md');
    if (hasSkillMd) {
      out.push(join(dir, 'SKILL.md'));
      return;
    }
    if (depth >= maxDepth) return;
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.') || EXCLUDED_DIRS.has(e.name)) continue;
      await walk(join(dir, e.name), depth + 1);
    }
  };
  await walk(root, 0);
  return out;
}

interface ScannedProfileSkill {
  declaredName: string;
  folderName: string;
  relativePath: string;
  category: string;
  /** Set for a skill at the top of the skills folder: the index gives it a row of its own. */
  indexCategory?: string;
  description: string;
  platforms?: string[];
  environments?: string[];
  requiresApps?: string[];
  conditions: SkillConditions;
  tags?: string[];
  relatedSkills?: string[];
  skillDir: string;
  skillMdPath: string;
}

function firstBodyLine(body: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith('#')) return line;
  }
  return '';
}

export class SkillCatalog {
  readonly whombatSkillsDir: string;
  readonly profileSkillsDir: string | null;
  readonly #explicitDisabled: ReadonlySet<string>;
  readonly #readProfileDisabled: boolean;
  readonly #platform: NodeJS.Platform;
  readonly #environments: Readonly<Record<string, boolean>>;

  constructor(options: SkillCatalogOptions = {}) {
    this.whombatSkillsDir = options.whombatSkillsDir ?? defaultWhombatSkillsDir();
    this.profileSkillsDir = options.profileSkillsDir ?? null;
    this.#explicitDisabled = new Set((options.disabledSkills ?? []).map((s) => s.trim()).filter(Boolean));
    this.#readProfileDisabled = options.readProfileDisabled ?? true;
    this.#platform = options.platform ?? process.platform;
    this.#environments = options.environments ?? {};
  }

  /**
   * Hermes's offer-time gates besides the platform: one of the skill's `environments:` is active, and every app in
   * `requires_apps:` is there. Digger registers no apps, so a skill that needs one is never offered (Hermes hides a
   * name it can't resolve too). An explicit `skill_view` still loads it, as in Hermes.
   */
  async #offeredHere(skill: ScannedProfileSkill): Promise<boolean> {
    if (skill.requiresApps && skill.requiresApps.length > 0) return false;
    const tags = (skill.environments ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (tags.length === 0) return true;
    for (const tag of tags) {
      const active = Object.hasOwn(this.#environments, tag)
        ? this.#environments[tag] === true
        : await detectSkillEnvironment(tag);
      if (active) return true;
    }
    return false;
  }

  /** Effective set of disabled skill identifiers (explicit + profile `.whombat/skills.json`). */
  async disabledSet(): Promise<Set<string>> {
    const disabled = new Set(this.#explicitDisabled);
    if (this.#readProfileDisabled && this.profileSkillsDir) {
      for (const name of await readDisabledSkills(this.profileSkillsDir)) disabled.add(name);
    }
    return disabled;
  }

  /** Lists available skills (Whombat's own skills + profile skills), honouring disabled skills and platform. */
  async list(options: { includeDisabled?: boolean; category?: string } = {}): Promise<SkillEntry[]> {
    const disabled = options.includeDisabled ? new Set<string>() : await this.disabledSet();
    const results: SkillEntry[] = [];

    // 1. Whombat's own skills (`whombat:<name>`).
    for (const [bare, desc] of Object.entries(WHOMBAT_OWN_SKILLS)) {
      const qualified = `${WHOMBAT_SKILLS_NAMESPACE}:${bare}`;
      if (disabled.has(qualified) || disabled.has(bare)) continue;
      const skillDir = join(this.whombatSkillsDir, bare);
      const skillMdPath = join(skillDir, 'SKILL.md');
      if (!(await isFile(skillMdPath))) continue;
      results.push({
        name: qualified,
        bareName: bare,
        description: desc,
        category: 'plugin',
        source: 'whombat',
        skillDir,
        skillMdPath,
      });
    }

    // 2. Profile skills (`<profile>/skills/<name>/SKILL.md` or `<category>/<name>/SKILL.md`).
    if (this.profileSkillsDir) {
      const scanned = await this.#scanProfileSkills(this.profileSkillsDir);
      const nameCounts = new Map<string, number>();
      for (const s of scanned) {
        nameCounts.set(s.declaredName, (nameCounts.get(s.declaredName) ?? 0) + 1);
      }
      for (const s of scanned) {
        if (s.declaredName === HERMES_MANUAL_SKILL) continue;
        if (!skillMatchesPlatform(s.platforms, this.#platform)) continue;
        if (!(await this.#offeredHere(s))) continue;
        const loadName = (nameCounts.get(s.declaredName) ?? 0) > 1 ? s.relativePath : s.declaredName;
        if (disabled.has(s.declaredName) || disabled.has(loadName)) continue;
        results.push({
          name: loadName,
          bareName: s.declaredName,
          description: s.description,
          category: s.category,
          ...(s.indexCategory ? { indexCategory: s.indexCategory } : {}),
          source: 'profile',
          skillDir: s.skillDir,
          skillMdPath: s.skillMdPath,
          conditions: s.conditions,
        });
      }
    }

    const filtered = options.category ? results.filter((s) => s.category === options.category) : results;
    return filtered.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  /**
   * Reads a skill's `SKILL.md` (template tokens filled, see `substituteSkillTemplateVars`) or one of its linked files
   * (as they are), read-only.
   */
  async view(rawName: string, filePath?: string, options: SkillViewOptions = {}): Promise<SkillViewResult> {
    const lookupErr = skillLookupPathError(rawName);
    if (lookupErr) {
      return {
        success: false,
        error: lookupErr,
        hint: 'Use a skill name or relative path within the skills directory.',
      };
    }

    let name = rawName.trim();
    const disabled = await this.disabledSet();

    // Handle `plugin:whombat:<bare>` prefix that models occasionally copy from the index heading.
    if (name.startsWith('plugin:') && name.slice('plugin:'.length).includes(':')) {
      name = name.slice('plugin:'.length);
    }

    // 1. Namespaced plugin skill (`whombat:<bare>`).
    const colonIdx = name.indexOf(':');
    let localCategoryFallback: string | null = null;
    if (colonIdx !== -1) {
      const namespace = name.slice(0, colonIdx);
      const bare = name.slice(colonIdx + 1);
      if (!NAMESPACE_RE.test(namespace)) {
        return {
          success: false,
          error: `Invalid namespace '${namespace}' in '${name}'. Namespaces must match [a-zA-Z0-9_-]+.`,
        };
      }
      if (namespace === WHOMBAT_SKILLS_NAMESPACE) {
        return this.#viewWhombatSkill(bare, filePath, disabled, options);
      }
      localCategoryFallback = bare ? `${namespace}/${bare}` : null;
    }

    // 2. Profile skill lookup.
    if (this.profileSkillsDir) {
      return this.#viewProfileSkill(
        this.profileSkillsDir,
        name,
        localCategoryFallback,
        filePath,
        disabled,
        options,
      );
    }

    const available = (await this.list()).map((s) => s.name);
    return {
      success: false,
      error: `Skill '${name}' not found.`,
      available_skills: available,
      hint: 'Use skills_list to see all available skills.',
    };
  }

  async #viewWhombatSkill(
    bare: string,
    filePath: string | undefined,
    disabled: ReadonlySet<string>,
    options: SkillViewOptions,
  ): Promise<SkillViewResult> {
    const qualified = `${WHOMBAT_SKILLS_NAMESPACE}:${bare}`;
    // Own keys only: `in` would take inherited names such as `constructor` for one of Whombat's skills.
    if (!Object.hasOwn(WHOMBAT_OWN_SKILLS, bare)) {
      const available = WHOMBAT_OWN_SKILL_NAMES.filter(
        (n) => !disabled.has(`${WHOMBAT_SKILLS_NAMESPACE}:${n}`) && !disabled.has(n),
      ).map((n) => `${WHOMBAT_SKILLS_NAMESPACE}:${n}`);
      return {
        success: false,
        error: `Skill '${bare}' not found in plugin '${WHOMBAT_SKILLS_NAMESPACE}'.`,
        available_skills: available,
        hint: `The '${WHOMBAT_SKILLS_NAMESPACE}' plugin provides ${available.length} skill(s).`,
      };
    }

    if (disabled.has(qualified) || disabled.has(bare)) {
      return { success: false, error: `Skill '${qualified}' is disabled.` };
    }

    const skillDir = join(this.whombatSkillsDir, bare);
    const skillMdPath = join(skillDir, 'SKILL.md');
    if (!(await isFile(skillMdPath))) {
      return { success: false, error: `Skill '${qualified}' file not found at ${skillMdPath}.` };
    }

    if (filePath) return this.#serveLinkedFile(skillDir, filePath, qualified);

    let content: string;
    try {
      content = (await readFile(skillMdPath, 'utf8')).replace(/^\uFEFF/, '');
    } catch (err) {
      return { success: false, error: `Failed to read skill '${qualified}': ${(err as Error).message}` };
    }

    const { frontmatter } = parseSkillFrontmatter(content);
    const siblings = WHOMBAT_OWN_SKILL_NAMES.filter(
      (s) => s !== bare && !disabled.has(`${WHOMBAT_SKILLS_NAMESPACE}:${s}`) && !disabled.has(s),
    );
    const banner =
      `[Bundle context: This skill is part of the '${WHOMBAT_SKILLS_NAMESPACE}' plugin.` +
      (siblings.length > 0
        ? `\nSibling skills: ${siblings.join(', ')}.\nUse qualified form to invoke siblings (e.g. ${WHOMBAT_SKILLS_NAMESPACE}:${siblings[0]}).`
        : '') +
      ']\n\n';
    const linkedFiles = await listSkillLinkedFiles(skillDir, false);
    const toolNamesNote = hermesToolNameNote(hermesToolNamesIn(content));
    return {
      success: true,
      name: qualified,
      description: truncateDescription(frontmatter.description ?? WHOMBAT_OWN_SKILLS[bare] ?? ''),
      ...(toolNamesNote ? { tool_names_note: toolNamesNote } : {}),
      content: banner + substituteSkillTemplateVars(content, skillDir, options.sessionId),
      linked_files: linkedFiles,
      usage_hint: linkedFiles
        ? "To view linked files, call skill_view(name, file_path) where file_path is e.g. 'references/you.md'"
        : null,
      readiness_status: 'available',
      skill_dir: skillDir,
    };
  }

  async #viewProfileSkill(
    root: string,
    name: string,
    localCategoryFallback: string | null,
    filePath: string | undefined,
    disabled: ReadonlySet<string>,
    options: SkillViewOptions,
  ): Promise<SkillViewResult> {
    const scanned = await this.#scanProfileSkills(root);
    const candidates = scanned.filter(
      (s) =>
        s.declaredName === name ||
        s.folderName === name ||
        s.relativePath === name ||
        (localCategoryFallback !== null && s.relativePath === localCategoryFallback),
    );

    if (candidates.length === 0) {
      const available = (await this.list()).slice(0, 20).map((s) => s.name);
      return {
        success: false,
        error: `Skill '${name}' not found.`,
        available_skills: available,
        hint: 'Use skills_list to see all available skills.',
      };
    }

    if (candidates.length > 1) {
      const loadNames = candidates.map((c) => c.relativePath).sort();
      return {
        success: false,
        error: `Ambiguous skill name '${name}': use one of ${loadNames.join(', ')}. ${candidates.length} different skills share this name; refusing to guess.`,
        load_names: loadNames,
        hint: 'Pass the exact relative path instead of the bare name.',
      };
    }

    const match = candidates[0] as ScannedProfileSkill;
    if (!skillMatchesPlatform(match.platforms, this.#platform)) {
      return {
        success: false,
        error: `Skill '${match.declaredName}' is not supported on this platform.`,
        readiness_status: 'unsupported',
      };
    }

    const nameCount = scanned.filter((s) => s.declaredName === match.declaredName).length;
    const loadName = nameCount > 1 ? match.relativePath : match.declaredName;
    if (disabled.has(match.declaredName) || disabled.has(loadName)) {
      return { success: false, error: `Skill '${match.declaredName}' is disabled.` };
    }

    if (filePath) return this.#serveLinkedFile(match.skillDir, filePath, match.declaredName);

    if (!(await isWithinDir(match.skillMdPath, root))) {
      return {
        success: false,
        error: `Skill '${match.declaredName}' resolves outside the skills directory.`,
      };
    }

    let content: string;
    try {
      content = (await readFile(match.skillMdPath, 'utf8')).replace(/^\uFEFF/, '');
    } catch (err) {
      return { success: false, error: `Failed to read skill '${name}': ${(err as Error).message}` };
    }

    const linkedFiles = await listSkillLinkedFiles(match.skillDir, false);
    const toolNamesNote = hermesToolNameNote(hermesToolNamesIn(content));
    return {
      success: true,
      name: match.declaredName,
      description: match.description,
      tags: match.tags ?? [],
      related_skills: match.relatedSkills ?? [],
      ...(toolNamesNote ? { tool_names_note: toolNamesNote } : {}),
      content: substituteSkillTemplateVars(content, match.skillDir, options.sessionId),
      path: toPosix(relative(root, match.skillMdPath)),
      skill_dir: match.skillDir,
      linked_files: linkedFiles,
      usage_hint: linkedFiles
        ? "To view linked files, call skill_view(name, file_path) where file_path is e.g. 'references/api.md'"
        : null,
      readiness_status: 'available',
    };
  }

  async #serveLinkedFile(skillRoot: string, filePath: string, label: string): Promise<SkillViewResult> {
    if (hasTraversal(filePath) || isAbsolute(filePath) || WINDOWS_DRIVE_RE.test(filePath)) {
      return {
        success: false,
        error: "Path traversal ('..') or absolute paths are not allowed.",
        hint: 'Use a relative path within the skill directory.',
      };
    }
    const target = join(skillRoot, filePath);
    if (!(await isFile(target))) {
      const available = await listSkillLinkedFiles(skillRoot, true);
      return {
        success: false,
        error: `File '${filePath}' not found in skill '${label}'.`,
        ...(available
          ? { available_files: available, hint: 'Use one of the available file paths listed above.' }
          : {}),
      };
    }
    if (!(await isWithinDir(target, skillRoot))) {
      return {
        success: false,
        error: `File '${filePath}' resolves outside skill '${label}'.`,
        hint: 'Use a relative path within the skill directory.',
      };
    }
    try {
      const bytes = await readFile(target);
      try {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
        return {
          success: true,
          name: label,
          file: filePath,
          content,
          file_type: extname(target),
        };
      } catch {
        return {
          success: true,
          name: label,
          file: filePath,
          is_binary: true,
          content: `[Binary file: ${filePath}, size: ${bytes.length} bytes]`,
        };
      }
    } catch (err) {
      return { success: false, error: `Failed to read '${filePath}': ${(err as Error).message}` };
    }
  }

  async #scanProfileSkills(root: string): Promise<ScannedProfileSkill[]> {
    const skillMds = await walkProfileSkillFiles(root);
    const out: ScannedProfileSkill[] = [];
    for (const skillMdPath of skillMds) {
      try {
        const raw = (await readFile(skillMdPath, 'utf8')).slice(0, 8000);
        const { frontmatter, body } = parseSkillFrontmatter(raw);
        const skillDir = dirname(skillMdPath);
        const relDir = toPosix(relative(root, skillDir));
        const parts = relDir.split('/');
        const folderName = parts[parts.length - 1] ?? relDir;
        const topLevel = parts.length < 2;
        const category = topLevel ? 'general' : parts.slice(0, -1).join('/');
        const declaredName = (frontmatter.name ?? folderName).slice(0, MAX_SKILL_NAME_LENGTH);
        const description = truncateDescription(frontmatter.description ?? firstBodyLine(body));
        out.push({
          declaredName,
          folderName,
          relativePath: relDir,
          category,
          ...(topLevel ? { indexCategory: folderName } : {}),
          description,
          platforms: frontmatter.platforms,
          environments: frontmatter.environments,
          requiresApps: frontmatter.requires_apps,
          conditions: frontmatter.conditions,
          tags: frontmatter.tags,
          relatedSkills: frontmatter.related_skills,
          skillDir,
          skillMdPath,
        });
      } catch {
        // Skip unreadable skill files without breaking the rest of the catalog.
      }
    }
    return out;
  }
}
