/**
 * Validation, locking, read tracking, and sidecar helpers for `SkillManager` (`skill_manage`).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { type FileLockOptions, withFileLock } from '../memory/lock.ts';
import {
  HERMES_MANUAL_SKILL,
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_NAME_LENGTH,
  parseSkillFrontmatter,
  WHOMBAT_OWN_SKILLS,
  WHOMBAT_SKILLS_NAMESPACE,
} from './catalog.ts';

export { HERMES_MANUAL_SKILL };

export const MAX_SKILL_CONTENT_CHARS = 100_000;
export const MAX_SKILL_MD_BYTES = 256 * 1024;
export const MAX_SKILL_FILE_BYTES = 1_048_576;
export const MAX_SKILL_BATCH_OPS = 20;
export const VALID_SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;
export const ALLOWED_SUPPORT_SUBDIRS: ReadonlySet<string> = new Set([
  'references',
  'templates',
  'scripts',
  'assets',
]);

const NAME_RULE = 'Use lowercase letters, numbers, hyphens, dots, and underscores.';
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const FRONTMATTER_END_RE = /\r?\n---[ \t]*(?:\r?\n|$)/;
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

export const BATCH_OP_ACTIONS = new Set(['create', 'patch', 'write_file', 'remove_file']);
export const ALL_ACTIONS = new Set(['create', 'edit', 'patch', 'write_file', 'remove_file', 'delete']);

export type SkillWriteOrigin = 'foreground' | 'background_review';
export type SkillManageAction = 'create' | 'edit' | 'patch' | 'write_file' | 'remove_file' | 'delete';

export interface SkillManageOperation {
  action?: string;
  name?: string;
  content?: string | null;
  category?: string | null;
  file_path?: string | null;
  file_content?: string | null;
  old_string?: string | null;
  new_string?: string | null;
  replace_all?: boolean | null;
  absorbed_into?: string | null;
}

export interface SkillManageInput extends SkillManageOperation {
  operations?: SkillManageOperation[] | null;
}

export interface SkillManageCallOptions {
  origin?: SkillWriteOrigin;
  readTracker?: SkillReadTracker;
}

export interface SkillManageResult {
  success: boolean;
  message?: string;
  error?: string;
  path?: string;
  skill_md?: string;
  category?: string;
  hint?: string;
  note?: string;
  file_preview?: string;
  available_files?: string[];
  system_prompt_preview?: string;
  operations_applied?: number;
  results?: Array<{
    name: string;
    action: string;
    file_path?: string | null;
    success: boolean;
  }>;
  failed_index?: number;
  completed_before_failure?: number;
  _change?: {
    description?: string;
    old?: string;
    new?: string;
  };
  _locked?: boolean;
  _read_before_write_required?: boolean;
}

export interface SkillManagerOptions {
  /** Person's profile skills folder (`<profile>/skills`). */
  profileSkillsDir: string;
  /** Whombat's own plugin skills directory (never writable). */
  whombatSkillsDir?: string;
  /** Skill names switched off for this turn (e.g. from `turn.start` `disabledSkills`). */
  disabledSkills?: readonly string[];
  /** Merge `.whombat/skills.json`'s `off` list when checking switches (default true). */
  readProfileDisabled?: boolean;
  /** Whether writes are permitted at all (false for capped, read-only, or outsider turns; default true). */
  allowWrites?: boolean;
  /** Whether to scan foreground writes with Hermes's skills guard (default true, matching Whombat's config). */
  guardAgentCreated?: boolean;
  /** Maximum description length for newly created or changed descriptions (default Hermes's 60 chars). */
  descriptionBudget?: number;
  /** Additional built-in skill names treated as read-only alongside `.bundled_manifest`. */
  protectedBuiltins?: readonly string[];
  /** Default write origin (`'foreground'` or `'background_review'`). */
  origin?: SkillWriteOrigin;
  /** Read tracker enforcing read-before-write during background reviews. */
  readTracker?: SkillReadTracker;
  /** Cross-process `flock` options (e.g. `timeoutMs`, `flockBin`). */
  lock?: FileLockOptions;
  /** Whether to update Hermes's `.usage.json` provenance/patch counters best-effort (default true). */
  updateUsageSidecar?: boolean;
}

/** Tracks resolved file paths viewed during a single background-review pass for read-before-write enforcement. */
export class SkillReadTracker {
  readonly #paths = new Set<string>();

  async markRead(filePath: string): Promise<void> {
    const resolved = await safeRealpath(filePath);
    this.#paths.add(resolved);
  }

  markReadSync(filePath: string): void {
    this.#paths.add(resolve(filePath));
  }

  async hasRead(filePath: string): Promise<boolean> {
    const resolved = await safeRealpath(filePath);
    return this.#paths.has(resolved) || this.#paths.has(resolve(filePath));
  }

  reset(): void {
    this.#paths.clear();
  }
}

/**
 * Computes Hermes's exact per-skill lock file path (`<skills>/.locks/<sha256(basename)>.lock`),
 * matching `tools/skill_manager_tool.py:_skill_lock_path` so Digger and Hermes mutually exclude each other.
 */
export function skillLockPath(profileSkillsDir: string, name: string): string {
  const normalized = name.replaceAll('\\', '/').replace(/\/+$/, '');
  const base = posix.basename(normalized);
  const digest = createHash('sha256').update(base, 'utf8').digest('hex');
  return join(profileSkillsDir, '.locks', `${digest}.lock`);
}

/** Acquires exclusive `flock` locks for all named skills in sorted path order (deadlock-free). */
export async function withSkillLocks<T>(
  profileSkillsDir: string,
  names: readonly string[],
  fn: () => Promise<T>,
  lockOptions: FileLockOptions = {},
): Promise<T> {
  const uniquePaths = [...new Set(names.map((n) => skillLockPath(profileSkillsDir, n)))].sort();
  const runNested = async (index: number): Promise<T> => {
    if (index >= uniquePaths.length) return fn();
    const path = uniquePaths[index] as string;
    return withFileLock(path, () => runNested(index + 1), lockOptions);
  };
  return runNested(0);
}

export function toPosix(relPath: string): string {
  return sep === '/' ? relPath : relPath.split(sep).join('/');
}

export async function safeRealpath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export async function isRealDirectory(path: string): Promise<boolean> {
  try {
    const st = await lstat(path);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

export async function isStrictlyWithinDir(target: string, root: string): Promise<boolean> {
  try {
    const [realTarget, realRoot] = await Promise.all([realpath(target), realpath(root)]);
    const rel = relative(realRoot, realTarget);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

/** Checks that a target (existing or not yet created) resolves strictly inside `root` without escaping via symlinks. */
export async function isTargetContained(target: string, root: string): Promise<boolean> {
  const realRoot = await safeRealpath(root);
  const absTarget = resolve(target);

  // Walk up to the nearest existing ancestor so symlinked intermediate directories cannot escape `root`.
  let probe = absTarget;
  const tail: string[] = [];
  while (!(await pathExists(probe))) {
    const parent = dirname(probe);
    if (parent === probe) break;
    tail.unshift(basename(probe));
    probe = parent;
  }

  let resolvedProbe: string;
  try {
    resolvedProbe = await realpath(probe);
  } catch {
    // Broken/dangling symlink at `probe` fails closed.
    return false;
  }

  const finalPath = tail.length > 0 ? join(resolvedProbe, ...tail) : resolvedProbe;
  const rel = relative(realRoot, finalPath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function hasTraversal(input: string): boolean {
  return input
    .replaceAll('\\', '/')
    .split('/')
    .some((part) => part === '..');
}

export function clipText(text: string, max: number, suffix: string): string {
  return text.length <= max ? text : `${text.slice(0, max)}${suffix}`;
}

export async function atomicWriteText(target: string, content: string): Promise<void> {
  let mode = 0o644;
  try {
    mode = (await stat(target)).mode & 0o777;
  } catch {
    mode = 0o644;
  }
  const dir = dirname(target);
  await mkdir(dir, { recursive: true, mode: 0o755 });
  const tmp = join(dir, `.${basename(target)}.digger-${process.pid}-${randomBytes(4).toString('hex')}`);
  await writeFile(tmp, content, { encoding: 'utf8', mode });
  await chmod(tmp, mode);
  await rename(tmp, target);
}

export async function rmdirIfEmpty(dir: string, stopAt: string): Promise<void> {
  const realStop = await safeRealpath(stopAt);
  let current = dir;
  while (true) {
    const realCurrent = await safeRealpath(current);
    if (realCurrent === realStop) break;
    const rel = relative(realStop, realCurrent);
    if (rel.startsWith('..') || isAbsolute(rel)) break;
    try {
      const entries = await readdir(current);
      if (entries.length > 0) break;
      await rmdir(current);
    } catch {
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export function isWhombatOwnSkillName(rawName: string): boolean {
  let candidate = rawName.trim();
  if (!candidate) return false;
  if (candidate.startsWith('plugin:') && candidate.slice('plugin:'.length).includes(':')) {
    candidate = candidate.slice('plugin:'.length);
  }
  const colonIdx = candidate.indexOf(':');
  if (colonIdx !== -1) {
    const ns = candidate.slice(0, colonIdx);
    return ns === WHOMBAT_SKILLS_NAMESPACE;
  }
  return Object.hasOwn(WHOMBAT_OWN_SKILLS, candidate);
}

/** Validates a bare skill identifier (lowercase alphanumerics, dots, hyphens, underscores; max 64 chars). */
export function validateSkillName(name: string): string | null {
  if (!name) return 'Skill name is required.';
  if (name.length > MAX_SKILL_NAME_LENGTH) return `Skill name exceeds ${MAX_SKILL_NAME_LENGTH} characters.`;
  if (!VALID_SKILL_NAME_RE.test(name)) {
    return `Invalid skill name '${name}'. ${NAME_RULE} Must start with a letter or digit.`;
  }
  return null;
}

/** Validates an optional single-directory category name. */
export function validateSkillCategory(category: unknown): string | null {
  if (category === undefined || category === null) return null;
  if (typeof category !== 'string') return 'Category must be a string.';
  const trimmed = category.trim();
  if (!trimmed) return null;
  const invalid = `Invalid category '${trimmed}'. ${NAME_RULE} Categories must be a single directory name.`;
  if (trimmed.includes('/') || trimmed.includes('\\')) return invalid;
  if (trimmed.length > MAX_SKILL_NAME_LENGTH) return `Category exceeds ${MAX_SKILL_NAME_LENGTH} characters.`;
  return VALID_SKILL_NAME_RE.test(trimmed) ? null : invalid;
}

export function validateTargetNameForLookup(name: string, action: string): string | null {
  if (!name?.trim()) return 'Skill name is required.';
  const trimmed = name.trim();
  if (isAbsolute(trimmed) || trimmed.startsWith('/') || WINDOWS_DRIVE_RE.test(trimmed)) {
    return `Invalid skill name '${trimmed}'. Must be a relative skill name.`;
  }
  if (hasTraversal(trimmed)) return "Skill name cannot contain '..' path traversal components.";
  if (action === 'create') return validateSkillName(trimmed);
  const parts = trimmed.replaceAll('\\', '/').split('/');
  for (const part of parts) {
    if (!part || part.startsWith('.')) {
      return `Invalid skill name '${trimmed}'. ${NAME_RULE}`;
    }
  }
  const leaf = parts[parts.length - 1] ?? '';
  return validateSkillName(leaf);
}

/** Validates a supporting file path inside a skill directory (or `SKILL.md` when allowed). */
export function validateSkillFilePath(
  filePath: unknown,
  options: { allowSkillMd?: boolean } = {},
): string | null {
  if (typeof filePath !== 'string' || !filePath.trim()) return 'file_path is required.';
  const trimmed = filePath.trim();
  if (isAbsolute(trimmed) || trimmed.startsWith('/') || WINDOWS_DRIVE_RE.test(trimmed)) {
    return 'file_path must be relative to the skill directory.';
  }
  if (hasTraversal(trimmed)) return "Path traversal ('..') is not allowed.";
  const parts = trimmed.replaceAll('\\', '/').split('/').filter(Boolean);
  if (parts.length === 0) return 'file_path is required.';
  if (parts.some((p) => p === '.')) return "Invalid file_path containing '.' segments.";

  const isSkillMd = parts[parts.length - 1] === 'SKILL.md' && (parts.length === 1 || parts.length === 2);
  if (isSkillMd) {
    if (options.allowSkillMd) return null;
    return "Cannot target SKILL.md with this action; use action='patch' or action='delete' instead.";
  }

  const head = parts[0] as string;
  if (!ALLOWED_SUPPORT_SUBDIRS.has(head)) {
    const allowed = [...ALLOWED_SUPPORT_SUBDIRS].sort().join(', ');
    return `File must be under one of: ${allowed}. Got: '${trimmed}'`;
  }
  if (parts.length < 2) {
    return `Provide a file path, not just a directory. Example: '${head}/myfile.md'`;
  }
  return null;
}

interface ParsedValidatedFrontmatter {
  name: string;
  description: string;
  body: string;
}

function unquoteYamlScalar(raw: string): { value: string; error?: string } {
  const s = raw.trim();
  if (!s) return { value: '' };
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) return { value: '', error: 'Unclosed double-quoted YAML value.' };
    try {
      return { value: JSON.parse(s) as string };
    } catch {
      return { value: s.slice(1, -1) };
    }
  }
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) return { value: '', error: 'Unclosed single-quoted YAML value.' };
    return { value: s.slice(1, -1).replaceAll("''", "'") };
  }
  return { value: s };
}

/** Validates YAML frontmatter structure (`name`, `description`, non-empty body) without external YAML deps. */
export function validateSkillFrontmatter(content: string): {
  parsed?: ParsedValidatedFrontmatter;
  error?: string;
} {
  if (!content.trim()) return { error: 'Content cannot be empty.' };
  const clean = content.replace(/^\uFEFF/, '');
  if (!clean.startsWith('---')) {
    return { error: 'SKILL.md must start with YAML frontmatter (---). See existing skills for format.' };
  }
  const afterOpen = clean.slice(3);
  if (!afterOpen.startsWith('\n') && !afterOpen.startsWith('\r\n')) {
    return { error: 'SKILL.md frontmatter opening --- must be followed by a newline.' };
  }
  const endMatch = FRONTMATTER_END_RE.exec(afterOpen);
  if (!endMatch) {
    return { error: "SKILL.md frontmatter is not closed. Ensure you have a closing '---' line." };
  }

  const yamlBlock = afterOpen.slice(0, endMatch.index);
  const body = afterOpen.slice(endMatch.index + endMatch[0].length);
  const lines = yamlBlock.replace(/\r\n?/g, '\n').split('\n');

  const mapping = new Map<string, string | string[]>();
  let sawAnyKey = false;
  let blockScalarKey: string | null = null;
  let blockScalarMode: '|' | '>' | null = null;
  let blockScalarLines: string[] = [];
  let listKey: string | null = null;

  const flushBlockScalar = () => {
    if (!blockScalarKey || !blockScalarMode) return;
    const joined =
      blockScalarMode === '|'
        ? blockScalarLines.join('\n').trim()
        : blockScalarLines
            .map((l) => l.trim())
            .filter(Boolean)
            .join(' ')
            .trim();
    mapping.set(blockScalarKey, joined);
    blockScalarKey = null;
    blockScalarMode = null;
    blockScalarLines = [];
  };

  for (const rawLine of lines) {
    if (blockScalarKey) {
      if (!rawLine.trim()) {
        blockScalarLines.push('');
        continue;
      }
      if (/^[ ]+/.test(rawLine)) {
        blockScalarLines.push(rawLine.trimStart());
        continue;
      }
      flushBlockScalar();
    }

    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    if (rawLine.startsWith('\t')) {
      return { error: 'YAML frontmatter parse error: tab indentation is not valid YAML.' };
    }

    if (/^[ ]+/.test(rawLine)) {
      if (listKey && /^[ ]+-[ \t]+/.test(rawLine)) {
        const item = unquoteYamlScalar(rawLine.replace(/^[ ]+-[ \t]+/, ''));
        if (item.error) return { error: `YAML frontmatter parse error: ${item.error}` };
        const list = (mapping.get(listKey) as string[]) ?? [];
        list.push(item.value);
        mapping.set(listKey, list);
      }
      // Tolerate nested mapping metadata (e.g. `metadata:`) under a parent key.
      continue;
    }

    listKey = null;
    if (rawLine.startsWith('- ')) {
      return { error: 'Frontmatter must be a YAML mapping (key: value pairs).' };
    }
    const colon = rawLine.indexOf(':');
    if (colon === -1) {
      return { error: `YAML frontmatter parse error: expected 'key: value' line, got '${rawLine.trim()}'.` };
    }

    const key = rawLine.slice(0, colon).trim();
    const rest = rawLine.slice(colon + 1).trim();
    if (!key) return { error: 'YAML frontmatter parse error: empty key.' };
    sawAnyKey = true;

    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
      blockScalarKey = key;
      blockScalarMode = rest.startsWith('|') ? '|' : '>';
      blockScalarLines = [];
      continue;
    }

    if (rest === '') {
      listKey = key;
      mapping.set(key, []);
      continue;
    }

    if (rest.startsWith('[')) {
      if (!rest.endsWith(']')) {
        return { error: `YAML frontmatter parse error: unclosed list for '${key}'.` };
      }
      const items = rest
        .slice(1, -1)
        .split(',')
        .map((s) => unquoteYamlScalar(s).value)
        .filter(Boolean);
      mapping.set(key, items);
      continue;
    }

    const parsedScalar = unquoteYamlScalar(rest);
    if (parsedScalar.error) return { error: `YAML frontmatter parse error: ${parsedScalar.error}` };
    mapping.set(key, parsedScalar.value);
  }
  flushBlockScalar();

  if (!sawAnyKey) return { error: 'Frontmatter must be a YAML mapping (key: value pairs).' };

  const rawName = mapping.get('name');
  const rawDesc = mapping.get('description');
  const nameVal = typeof rawName === 'string' ? rawName.trim() : '';
  const descVal = typeof rawDesc === 'string' ? rawDesc.trim() : '';

  if (!mapping.has('name') || !nameVal) {
    return { error: "Frontmatter must include 'name' field." };
  }
  if (!mapping.has('description') || !descVal) {
    return { error: "Frontmatter must include 'description' field." };
  }
  if (descVal.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    return { error: `Description exceeds ${MAX_SKILL_DESCRIPTION_LENGTH} characters.` };
  }
  if (!body.trim()) {
    return { error: 'SKILL.md must have content after the frontmatter (instructions, procedures, etc.).' };
  }

  return { parsed: { name: nameVal, description: descVal, body } };
}

export function validateContentSize(content: string, label: string, maxBytes: number): string | null {
  if (content.length > MAX_SKILL_CONTENT_CHARS) {
    return (
      `${label} content is ${content.length.toLocaleString('en-US')} characters ` +
      `(limit: ${MAX_SKILL_CONTENT_CHARS.toLocaleString('en-US')}). ` +
      'Consider splitting into a smaller SKILL.md with supporting files in references/ or templates/.'
    );
  }
  const byteLen = Buffer.byteLength(content, 'utf8');
  if (byteLen > maxBytes) {
    return `${label} content is ${byteLen.toLocaleString('en-US')} bytes (limit: ${maxBytes.toLocaleString('en-US')} bytes).`;
  }
  return null;
}

export function descriptionOf(content: string | null | undefined): string | null {
  if (!content) return null;
  const validated = validateSkillFrontmatter(content);
  if (validated.parsed) return validated.parsed.description;
  const fallback = parseSkillFrontmatter(content).frontmatter.description;
  return fallback ?? null;
}

export function descriptionBudgetError(
  content: string,
  budget: number,
  before: string | null,
): string | null {
  const desc = descriptionOf(content) ?? '';
  if (desc.length <= budget) return null;
  if (before !== null && desc === descriptionOf(before)) return null;
  return (
    `Description is ${desc.length} chars; a skill description must fit the ${budget}-char skill index ` +
    '(one sentence, trigger first, ends with a period, without repeating the category name). ' +
    'The index clips anything longer. Move detail into the skill body.'
  );
}

const PATCH_NEEDS_OLD_STRING =
  "old_string is required for 'patch' and must be the EXACT text currently in the file. " +
  'Read the target file first with skill_view and copy the snippet verbatim, then retry patch. ' +
  "Do NOT fall back to action='write_file' — that rewrites the entire file and destroys unrelated content.";
const PATCH_NEEDS_NEW_STRING =
  "new_string is required for 'patch'. Use an empty string to delete matched text.";
const PATCH_EITHER_OR =
  'Pass EITHER content (full SKILL.md rewrite) OR old_string/new_string (targeted replacement), not both.';

const TEXT_SLOT_OWNER: Readonly<Record<string, string>> = {
  content: 'create (and a full-rewrite patch)',
  new_string: 'a targeted patch (with old_string)',
  file_content: 'write_file',
};

const TEXT_SLOT_FOR: Readonly<Record<string, readonly [readonly string[], string]>> = {
  create: [['content'], "'content'"],
  edit: [['content'], "'content'"],
  patch: [
    ['content', 'new_string'],
    "old_string/new_string (targeted) or 'content' (full rewrite, last resort)",
  ],
  write_file: [['file_content'], "'file_content'"],
};

function misplacedTextHint(action: string, op: SkillManageOperation): string {
  const spec = TEXT_SLOT_FOR[action];
  if (!spec) return '';
  const [reads, dest] = spec;
  const stray: string[] = [];
  for (const key of Object.keys(TEXT_SLOT_OWNER)) {
    const val = op[key as keyof SkillManageOperation];
    if (!reads.includes(key) && val !== undefined && val !== null) stray.push(key);
  }
  if (stray.length === 0) return '';
  const carried = stray.map((k) => `'${k}' (that key is for ${TEXT_SLOT_OWNER[k]})`).join(' and ');
  return ` Note: this op carries ${carried} — move that text to ${dest}.`;
}

export function opShapeError(action: string, op: SkillManageOperation): string | null {
  if (action === 'create') {
    if (!op.content) {
      return `content is required for 'create'. Provide the full SKILL.md text (frontmatter + body).${misplacedTextHint(action, op)}`;
    }
  } else if (action === 'edit') {
    if (!op.content) {
      return `content is required for a full rewrite. Provide the full updated SKILL.md text.${misplacedTextHint(action, op)}`;
    }
  } else if (action === 'write_file') {
    if (!op.file_path) {
      return `file_path is required for 'write_file'. Example: 'references/api-guide.md'${misplacedTextHint(action, op)}`;
    }
    if (op.file_content === undefined || op.file_content === null) {
      return `file_content is required for 'write_file'.${misplacedTextHint(action, op)}`;
    }
  } else if (action === 'remove_file') {
    if (!op.file_path) return "file_path is required for 'remove_file'.";
  } else if (action === 'patch') {
    const hasContent = Boolean(op.content);
    const hasOld = Boolean(op.old_string);
    const hasNew = op.new_string !== undefined && op.new_string !== null;
    if (hasContent && (hasOld || hasNew)) return PATCH_EITHER_OR;
    if (!hasOld && !hasContent) return `${PATCH_NEEDS_OLD_STRING}${misplacedTextHint(action, op)}`;
    if (!hasContent && !hasNew) return PATCH_NEEDS_NEW_STRING;
  }
  return null;
}

export interface FoundSkill {
  skillDir: string;
  skillMdPath: string;
  folderName: string;
  declaredName: string;
  relativePath: string;
}

export async function readBundledBuiltinNames(profileSkillsDir: string): Promise<Set<string>> {
  const names = new Set<string>([HERMES_MANUAL_SKILL]);
  try {
    const raw = await readFile(join(profileSkillsDir, '.bundled_manifest'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      const name = (colon < 0 ? line : line.slice(0, colon)).trim();
      if (name) names.add(name);
    }
  } catch {
    // No manifest yet.
  }
  return names;
}

export async function readHubInstalledNames(profileSkillsDir: string): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const text = await readFile(join(profileSkillsDir, '.hub', 'lock.json'), 'utf8');
    const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as { installed?: unknown } | null;
    const installed = parsed?.installed;
    if (!installed || typeof installed !== 'object' || Array.isArray(installed)) return names;
    for (const [key, val] of Object.entries(installed as Record<string, unknown>)) {
      if (key) names.add(key);
      const entry = val as { install_path?: unknown } | null;
      if (typeof entry?.install_path === 'string' && entry.install_path.trim()) {
        const candidateDir = join(profileSkillsDir, entry.install_path);
        if (await isStrictlyWithinDir(candidateDir, profileSkillsDir)) {
          names.add(basename(candidateDir));
          try {
            const raw = (await readFile(join(candidateDir, 'SKILL.md'), 'utf8')).slice(0, 4000);
            const fmName = parseSkillFrontmatter(raw).frontmatter.name;
            if (fmName) names.add(fmName);
          } catch {
            // Ignore missing/unreadable SKILL.md.
          }
        }
      }
    }
  } catch {
    // No hub lock file.
  }
  return names;
}

interface UsageSidecarRead {
  records: Record<string, Record<string, unknown>>;
  unreadableError?: string;
}

export async function readUsageSidecar(profileSkillsDir: string): Promise<UsageSidecarRead> {
  const usagePath = join(profileSkillsDir, '.usage.json');
  if (!(await pathExists(usagePath))) return { records: {} };
  try {
    const raw = (await readFile(usagePath, 'utf8')).replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { records: {}, unreadableError: '.usage.json does not contain a JSON object' };
    }
    const records: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        records[k] = v as Record<string, unknown>;
      }
    }
    return { records };
  } catch (err) {
    return {
      records: {},
      unreadableError: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function walkSkillDirs(root: string, maxDepth = 4): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (dir !== root && entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      out.push(dir);
      return;
    }
    if (depth >= maxDepth) return;
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || EXCLUDED_DIRS.has(entry.name)) continue;
      await walk(join(dir, entry.name), depth + 1);
    }
  };
  await walk(root, 0);
  return out;
}

export async function listSupportFiles(skillDir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) found.push(toPosix(relative(skillDir, full)));
    }
  };
  for (const sub of ALLOWED_SUPPORT_SUBDIRS) {
    await walk(join(skillDir, sub));
  }
  return found.sort();
}
