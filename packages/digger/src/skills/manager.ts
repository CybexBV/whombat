/**
 * Agent-managed skill writes (`skill_manage`) in `<profile>/skills/`, matching Hermes's format, validation,
 * size limits, fuzzy patching, threat scanning with atomic rollback, atomic multi-op batches, and cross-process
 * `flock` locking under `<profile>/skills/.locks/<sha256(basename)>.lock`.
 *
 * Built-in skills (tracked in `.bundled_manifest`) may be improved, never deleted. Refuses to modify Whombat's own skills,
 * skills switched off by the person, or user-locked skills.
 */
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { type FileLockOptions, withFileLock } from '../memory/lock.ts';
import {
  clipSkillDescription,
  defaultWhombatSkillsDir,
  MAX_SKILL_NAME_LENGTH,
  parseSkillFrontmatter,
  readDisabledSkills,
  SKILL_PROMPT_DESC_LIMIT,
} from './catalog.ts';
import { fuzzyFindAndReplace } from './fuzzy-match.ts';
import {
  ALL_ACTIONS,
  ALLOWED_SUPPORT_SUBDIRS,
  atomicWriteText,
  BATCH_OP_ACTIONS,
  clipText,
  descriptionBudgetError,
  descriptionOf,
  type FoundSkill,
  HERMES_MANUAL_SKILL,
  isRealDirectory,
  isStrictlyWithinDir,
  isSymlink,
  isTargetContained,
  isWhombatOwnSkillName,
  listSupportFiles,
  MAX_SKILL_BATCH_OPS,
  MAX_SKILL_CONTENT_CHARS,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_MD_BYTES,
  opShapeError,
  pathExists,
  readBundledBuiltinNames,
  readHubInstalledNames,
  readUsageSidecar,
  rmdirIfEmpty,
  type SkillManageAction,
  type SkillManageCallOptions,
  type SkillManageInput,
  type SkillManageOperation,
  type SkillManageResult,
  type SkillManagerOptions,
  SkillReadTracker,
  type SkillWriteOrigin,
  safeRealpath,
  skillLockPath,
  toPosix,
  VALID_SKILL_NAME_RE,
  validateContentSize,
  validateSkillCategory,
  validateSkillFilePath,
  validateSkillFrontmatter,
  validateSkillName,
  validateTargetNameForLookup,
  walkSkillDirs,
  withSkillLocks,
} from './manage-helpers.ts';
import {
  captureSkillScanBaseline,
  evaluateSkillInstallPolicy,
  filterIntroducedFindings,
  formatSkillScanReport,
  scanSkillDirectory,
} from './scan.ts';

export {
  ALLOWED_SUPPORT_SUBDIRS,
  HERMES_MANUAL_SKILL,
  MAX_SKILL_BATCH_OPS,
  MAX_SKILL_CONTENT_CHARS,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_MD_BYTES,
  type SkillManageAction,
  type SkillManageCallOptions,
  type SkillManageInput,
  type SkillManageOperation,
  type SkillManageResult,
  type SkillManagerOptions,
  SkillReadTracker,
  type SkillWriteOrigin,
  skillLockPath,
  VALID_SKILL_NAME_RE,
  validateSkillCategory,
  validateSkillFilePath,
  validateSkillFrontmatter,
  validateSkillName,
  withSkillLocks,
};

export class SkillManager {
  readonly profileSkillsDir: string;
  readonly whombatSkillsDir: string;
  readonly #explicitDisabled: ReadonlySet<string>;
  readonly #readProfileDisabled: boolean;
  readonly #allowWrites: boolean;
  readonly #guardAgentCreated: boolean;
  readonly #descriptionBudget: number;
  readonly #extraProtectedBuiltins: ReadonlySet<string>;
  readonly #defaultOrigin: SkillWriteOrigin;
  readonly #defaultReadTracker?: SkillReadTracker;
  readonly #lockOptions: FileLockOptions;
  readonly #updateUsageSidecar: boolean;

  constructor(options: SkillManagerOptions) {
    this.profileSkillsDir = resolve(options.profileSkillsDir);
    this.whombatSkillsDir = resolve(options.whombatSkillsDir ?? defaultWhombatSkillsDir());
    this.#explicitDisabled = new Set((options.disabledSkills ?? []).map((s) => s.trim()).filter(Boolean));
    this.#readProfileDisabled = options.readProfileDisabled ?? true;
    this.#allowWrites = options.allowWrites ?? true;
    this.#guardAgentCreated = options.guardAgentCreated ?? true;
    this.#descriptionBudget = options.descriptionBudget ?? SKILL_PROMPT_DESC_LIMIT;
    this.#extraProtectedBuiltins = new Set(
      (options.protectedBuiltins ?? []).map((s) => s.trim()).filter(Boolean),
    );
    this.#defaultOrigin = options.origin ?? 'foreground';
    this.#defaultReadTracker = options.readTracker;
    this.#lockOptions = options.lock ?? {};
    this.#updateUsageSidecar = options.updateUsageSidecar ?? true;
  }

  /** Dispatches either an atomic `operations` batch or a flat single-op `skill_manage` call. */
  async execute(input: SkillManageInput, callOpts: SkillManageCallOptions = {}): Promise<SkillManageResult> {
    if (!this.#allowWrites) {
      return {
        success: false,
        error: 'Skill changes are turned off for this turn.',
      };
    }

    if (input.operations !== undefined && input.operations !== null) {
      return this.applyBatch(input.operations, input.name ?? undefined, callOpts);
    }

    const action = typeof input.action === 'string' ? input.action.trim() : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!action) {
      return {
        success: false,
        error:
          "Missing required parameter: 'operations' (array of skill operations) or 'action' (create, edit, patch, write_file, remove_file, delete).",
      };
    }
    if (!ALL_ACTIONS.has(action)) {
      return {
        success: false,
        error: `Unknown action '${action}'. Use: create, edit, patch, delete, write_file, remove_file`,
      };
    }

    return this.#runSingle(action as SkillManageAction, name, input, callOpts, false);
  }

  async create(
    name: string,
    content: string,
    category?: string | null,
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute({ action: 'create', name, content, category: category ?? undefined }, callOpts);
  }

  async edit(
    name: string,
    content: string,
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute({ action: 'edit', name, content }, callOpts);
  }

  async patch(
    name: string,
    params:
      | { content: string }
      | { old_string: string; new_string: string; file_path?: string | null; replace_all?: boolean },
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute({ action: 'patch', name, ...params }, callOpts);
  }

  async writeFile(
    name: string,
    filePath: string,
    fileContent: string,
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute(
      { action: 'write_file', name, file_path: filePath, file_content: fileContent },
      callOpts,
    );
  }

  async removeFile(
    name: string,
    filePath: string,
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute({ action: 'remove_file', name, file_path: filePath }, callOpts);
  }

  async delete(
    name: string,
    options: { absorbed_into?: string | null } = {},
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    return this.execute(
      { action: 'delete', name, absorbed_into: options.absorbed_into ?? undefined },
      callOpts,
    );
  }

  /** Applies an ordered batch of skill operations atomically under sorted per-skill `flock` locks. */
  async applyBatch(
    operations: SkillManageOperation[],
    defaultName?: string,
    callOpts: SkillManageCallOptions = {},
  ): Promise<SkillManageResult> {
    if (!this.#allowWrites) {
      return { success: false, error: 'Skill changes are turned off for this turn.' };
    }
    if (!Array.isArray(operations) || operations.length === 0) {
      return { success: false, error: 'operations must be a non-empty array.' };
    }
    if (operations.length > MAX_SKILL_BATCH_OPS) {
      return { success: false, error: `operations is capped at ${MAX_SKILL_BATCH_OPS} ops per call.` };
    }

    // `delete` must be the sole op in a batch (does not compose with rollback).
    if (operations.some((op) => op && typeof op === 'object' && op.action === 'delete')) {
      if (operations.length !== 1) {
        return {
          success: false,
          error: "delete must be the SOLE op in its call — it doesn't compose with other ops' rollback.",
        };
      }
      const sole = operations[0] as SkillManageOperation;
      const nm = (typeof sole.name === 'string' ? sole.name.trim() : '') || (defaultName?.trim() ?? '');
      if (!nm) return { success: false, error: "operations[0] (delete) needs a 'name'." };
      return this.#runSingle('delete', nm, sole, callOpts, false);
    }

    const origin = callOpts.origin ?? this.#defaultOrigin;
    const names: string[] = [];

    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i];
      if (!op || typeof op !== 'object' || typeof op.action !== 'string' || !op.action.trim()) {
        return { success: false, error: `operations[${i}] needs an 'action'.` };
      }
      const act = op.action.trim();
      if (!BATCH_OP_ACTIONS.has(act)) {
        return {
          success: false,
          error: `operations[${i}]: unknown action '${act}'. Batchable: create, patch, remove_file, write_file; delete must be sole.`,
        };
      }
      const nm = (typeof op.name === 'string' ? op.name.trim() : '') || (defaultName?.trim() ?? '');
      if (!nm) {
        return { success: false, error: `operations[${i}] needs a 'name' (the skill it targets).` };
      }
      const shapeErr = opShapeError(act, op);
      if (shapeErr) {
        return { success: false, error: `operations[${i}] (${act} on '${nm}'): ${shapeErr}` };
      }
      if (act === 'create') {
        const catErr = validateSkillCategory(op.category);
        if (catErr) return { success: false, error: `operations[${i}] (${act} on '${nm}'): ${catErr}` };
      }
      if (act === 'create' && names.includes(nm)) {
        return {
          success: false,
          error: `operations[${i}]: create for '${nm}' must precede that skill's other ops.`,
        };
      }
      const preflight = await this.#preflightGuard(act as SkillManageAction, nm, origin);
      if (preflight) return preflight;
      const nameErr = validateTargetNameForLookup(nm, act);
      if (nameErr) return { success: false, error: `operations[${i}] (${act} on '${nm}'): ${nameErr}` };
      names.push(nm);
    }

    // Clobber guard: reject two destructive ops hitting the same file in one batch.
    const touchedFiles = new Set<string>();
    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i] as SkillManageOperation;
      const act = (op.action as string).trim();
      const nm = names[i] as string;
      const fullRewrite = act === 'patch' && Boolean(op.content);
      const fp = typeof op.file_path === 'string' ? op.file_path.trim() : '';
      const targetFile =
        act === 'create' || fullRewrite || !fp ? 'SKILL.md' : posix.normalize(fp.replace(/^\/+/, ''));
      const key = `${nm}\0${targetFile}`;
      if (
        (act === 'create' || act === 'write_file' || act === 'remove_file' || fullRewrite) &&
        touchedFiles.has(key)
      ) {
        return {
          success: false,
          error:
            `operations[${i}]: ${act} on '${targetFile}' of skill '${nm}' — an earlier op in this batch already ` +
            'touched that file, and this op would silently discard its work. One destructive op per file per batch.',
        };
      }
      touchedFiles.add(key);
    }

    return withSkillLocks(
      this.profileSkillsDir,
      names,
      async () => {
        const snapRoot = await mkdtemp(join(tmpdir(), 'digger-skill-batch-'));
        const snapshots = new Map<
          string,
          { preDir: string | null; snapDir: string | null; dirPreExisted: boolean; createdDir: string | null }
        >();
        const uniqueNames = [...new Set(names)];

        try {
          for (const nm of uniqueNames) {
            const found = await this.#findSkill(nm);
            const createOp = operations.find(
              (op, idx) => names[idx] === nm && (op.action ?? '').trim() === 'create',
            );
            const createTarget = createOp
              ? this.#resolveCreateDir(
                  nm,
                  typeof createOp.category === 'string' ? createOp.category : undefined,
                )
              : null;

            let snapDir: string | null = null;
            if (found && (await isRealDirectory(found.skillDir))) {
              snapDir = join(snapRoot, `${createHash('sha256').update(nm).digest('hex').slice(0, 16)}`);
              await cp(found.skillDir, snapDir, { recursive: true });
            }
            const dirPreExisted = !found && createTarget !== null && (await pathExists(createTarget));
            snapshots.set(nm, {
              preDir: found?.skillDir ?? null,
              snapDir,
              dirPreExisted,
              createdDir: createTarget,
            });
          }

          const applied: Array<{
            name: string;
            action: string;
            file_path?: string | null;
            success: boolean;
          }> = [];
          for (let i = 0; i < operations.length; i += 1) {
            const op = operations[i] as SkillManageOperation;
            const act = (op.action as string).trim() as SkillManageAction;
            const nm = names[i] as string;
            const res = await this.#runSingle(act, nm, op, callOpts, true);
            if (!res.success) {
              const rollbackNote = await this.#rollbackBatch(snapshots, applied);
              return {
                success: false,
                error: `operations[${i}] (${act} on '${nm}') failed: ${res.error ?? 'unknown error'} — batch aborted, ${rollbackNote}.`,
                failed_index: i,
                completed_before_failure: i,
                ...(res.file_preview ? { file_preview: res.file_preview } : {}),
                ...(res.available_files ? { available_files: res.available_files } : {}),
                ...(res._read_before_write_required ? { _read_before_write_required: true } : {}),
              };
            }
            applied.push({
              name: nm,
              action: act,
              ...(op.file_path !== undefined ? { file_path: op.file_path } : {}),
              success: true,
            });
          }

          return {
            success: true,
            operations_applied: applied.length,
            results: applied,
          };
        } finally {
          await rm(snapRoot, { recursive: true, force: true }).catch(() => {});
        }
      },
      this.#lockOptions,
    );
  }

  async #rollbackBatch(
    snapshots: ReadonlyMap<
      string,
      { preDir: string | null; snapDir: string | null; dirPreExisted: boolean; createdDir: string | null }
    >,
    applied: ReadonlyArray<{ name: string; action: string; file_path?: string | null }>,
  ): Promise<string> {
    const notes: string[] = [];
    for (const [nm, snap] of snapshots) {
      try {
        const post = await this.#findSkill(nm);
        const postDir = post?.skillDir ?? (snap.snapDir === null ? snap.createdDir : null);
        if (!snap.snapDir) {
          if (postDir && (await pathExists(postDir))) {
            if (!snap.dirPreExisted) {
              await rm(postDir, { recursive: true, force: true });
              await rmdirIfEmpty(dirname(postDir), this.profileSkillsDir);
            } else {
              const writtenFiles = [
                'SKILL.md',
                ...applied
                  .filter((a) => a.name === nm && a.action === 'write_file' && a.file_path)
                  .map((a) => posix.normalize((a.file_path as string).replace(/^\/+/, ''))),
              ];
              for (const rel of writtenFiles) {
                const target = join(postDir, rel);
                await unlink(target).catch(() => {});
                await rmdirIfEmpty(dirname(target), postDir);
              }
              await rmdir(postDir).catch(() => {});
            }
          }
          continue;
        }

        if (!snap.preDir) continue;
        if (postDir && (await pathExists(postDir))) {
          const aside = `${postDir}.rollback-${randomBytes(4).toString('hex')}`;
          await rename(postDir, aside);
          try {
            await cp(snap.snapDir, snap.preDir, { recursive: true });
          } catch (err) {
            await rm(snap.preDir, { recursive: true, force: true }).catch(() => {});
            await rename(aside, postDir).catch(() => {});
            throw err;
          }
          await rm(aside, { recursive: true, force: true }).catch(() => {});
        } else {
          await cp(snap.snapDir, snap.preDir, { recursive: true });
        }
      } catch (err) {
        notes.push(`ROLLBACK FAILED for '${nm}' (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    return notes.length > 0 ? notes.join('; ') : 'all touched skills rolled back';
  }

  async #disabledSet(): Promise<Set<string>> {
    const disabled = new Set(this.#explicitDisabled);
    if (this.#readProfileDisabled) {
      for (const name of await readDisabledSkills(this.profileSkillsDir)) disabled.add(name);
    }
    return disabled;
  }

  async #builtinNames(): Promise<Set<string>> {
    const names = await readBundledBuiltinNames(this.profileSkillsDir);
    for (const extra of this.#extraProtectedBuiltins) names.add(extra);
    return names;
  }

  async #findSkill(name: string): Promise<FoundSkill | null> {
    const skillDirs = await walkSkillDirs(this.profileSkillsDir);
    const normalized = name.replaceAll('\\', '/').replace(/\/+$/, '');
    const hasSlash = normalized.includes('/');

    const displayMatches: FoundSkill[] = [];
    for (const skillDir of skillDirs) {
      const skillMdPath = join(skillDir, 'SKILL.md');
      const relDir = toPosix(relative(this.profileSkillsDir, skillDir));
      const folderName = basename(skillDir);
      let declaredName = folderName;
      try {
        const raw = (await readFile(skillMdPath, 'utf8')).slice(0, 4000);
        const fm = parseSkillFrontmatter(raw).frontmatter;
        if (fm.name) declaredName = fm.name.slice(0, MAX_SKILL_NAME_LENGTH);
      } catch {
        // Keep folderName fallback.
      }
      const entry: FoundSkill = { skillDir, skillMdPath, folderName, declaredName, relativePath: relDir };

      if (!hasSlash && folderName === normalized) return entry;
      if (hasSlash && relDir === normalized) return entry;
      if (declaredName === normalized) displayMatches.push(entry);
    }

    if (displayMatches.length === 1) return displayMatches[0] as FoundSkill;
    return null;
  }

  #resolveCreateDir(name: string, category?: string): string {
    const cleanCategory = category?.trim();
    return cleanCategory
      ? join(this.profileSkillsDir, cleanCategory, name)
      : join(this.profileSkillsDir, name);
  }

  async #preflightGuard(
    action: SkillManageAction,
    name: string,
    origin: SkillWriteOrigin,
  ): Promise<SkillManageResult | null> {
    if (!name) return { success: false, error: 'Skill name is required.' };

    // 1. Whombat's own four plugin skills are always read-only.
    const leaf = posix.basename(name.replaceAll('\\', '/'));
    if (isWhombatOwnSkillName(name) || isWhombatOwnSkillName(leaf)) {
      return {
        success: false,
        error: `Skill '${name}' is one of Whombat's own built-in skills and cannot be modified or deleted.`,
      };
    }

    // 2. Built-in skills (`.bundled_manifest`, or configured ones) may be improved, as in Hermes: an update leaves a
    // changed one alone and Settings → Skills puts the original back. Deleting one, or taking the name of one the person
    // removed, stays theirs. The manual (`hermes-agent`) isn't offered at all.
    const builtins = await this.#builtinNames();
    const existing = await this.#findSkill(name);
    const isBuiltin =
      builtins.has(name) ||
      builtins.has(leaf) ||
      (existing !== null && (builtins.has(existing.folderName) || builtins.has(existing.declaredName)));
    if (isBuiltin && (action === 'delete' || !existing)) {
      return {
        success: false,
        error:
          action === 'delete'
            ? `Skill '${name}' is built in: it can be improved, not deleted. The person can switch it off in Settings → Skills.`
            : `'${name}' is the name of a built-in skill that isn't here. Choose another name.`,
      };
    }

    // 3. Honour the person's disabled switches (`disabledSkills` + `.whombat/skills.json`).
    const disabled = await this.#disabledSet();
    if (
      disabled.has(name) ||
      disabled.has(leaf) ||
      (existing &&
        (disabled.has(existing.declaredName) ||
          disabled.has(existing.folderName) ||
          disabled.has(existing.relativePath)))
    ) {
      return {
        success: false,
        error: `Skill '${name}' is switched off by the user and cannot be changed while disabled.`,
      };
    }

    // 4. User skill locks in `.usage.json` (fail-closed in background_review when corrupt).
    if (action !== 'create') {
      const usage = await readUsageSidecar(this.profileSkillsDir);
      if (usage.unreadableError) {
        if (origin === 'background_review') {
          return {
            success: false,
            error:
              `Refusing ${action} for skill '${name}': its lock state could not be verified because ` +
              `skills/.usage.json is unreadable (${usage.unreadableError}).`,
            _locked: true,
          };
        }
      } else {
        const candidates = new Set([name, leaf]);
        if (existing) {
          candidates.add(existing.folderName);
          candidates.add(existing.declaredName);
        }
        for (const c of candidates) {
          const rec = usage.records[c];
          if (rec?.locked === true) {
            return {
              success: false,
              error: `Refusing ${action}: skill '${c}' is locked by the user and cannot be changed by skill_manage.`,
              _locked: true,
            };
          }
          if (action === 'delete' && rec?.pinned === true) {
            return {
              success: false,
              error: `Skill '${c}' is pinned and cannot be deleted by skill_manage. Patches and edits are still allowed.`,
            };
          }
        }
      }
    }

    // 5. Background review never deletes skills (including hub-installed or user skills).
    if (action === 'delete' && origin === 'background_review') {
      return {
        success: false,
        error: `Refusing background review delete of skill '${name}': background reviews may not delete skills.`,
      };
    }

    // 6. Hub-installed skills cannot be deleted via background review (already caught above) or overwritten by create.
    if (action === 'create') {
      const hubNames = await readHubInstalledNames(this.profileSkillsDir);
      if (hubNames.has(name) || hubNames.has(leaf)) {
        return {
          success: false,
          error: `A hub-installed skill named '${name}' already exists.`,
        };
      }
    }

    return null;
  }

  async #runSingle(
    action: SkillManageAction,
    name: string,
    op: SkillManageOperation,
    callOpts: SkillManageCallOptions,
    alreadyLocked: boolean,
  ): Promise<SkillManageResult> {
    const origin = callOpts.origin ?? this.#defaultOrigin;
    const readTracker = callOpts.readTracker ?? this.#defaultReadTracker;

    const preflight = await this.#preflightGuard(action, name, origin);
    if (preflight) return preflight;

    const shapeErr = opShapeError(action, op);
    if (shapeErr) return { success: false, error: shapeErr };

    const nameErr = validateTargetNameForLookup(name, action);
    if (nameErr) return { success: false, error: nameErr };

    const exec = async (): Promise<SkillManageResult> => {
      // Re-run preflight under the lock in case another process updated locks/manifest/disabled state.
      const lockedPreflight = await this.#preflightGuard(action, name, origin);
      if (lockedPreflight) return lockedPreflight;

      let result: SkillManageResult;
      switch (action) {
        case 'create':
          result = await this.#doCreate(
            name,
            op.content as string,
            typeof op.category === 'string' ? op.category : undefined,
            origin,
            readTracker,
          );
          break;
        case 'edit':
          result = await this.#doEdit(name, op.content as string, origin, readTracker);
          break;
        case 'patch':
          if (op.content) {
            result = await this.#doEdit(name, op.content, origin, readTracker);
          } else {
            result = await this.#doPatch(
              name,
              op.old_string as string,
              op.new_string as string,
              typeof op.file_path === 'string' && op.file_path.trim() ? op.file_path.trim() : undefined,
              op.replace_all === true,
              origin,
              readTracker,
            );
          }
          break;
        case 'write_file':
          result = await this.#doWriteFile(
            name,
            op.file_path as string,
            op.file_content as string,
            origin,
            readTracker,
          );
          break;
        case 'remove_file':
          result = await this.#doRemoveFile(name, op.file_path as string, origin, readTracker);
          break;
        case 'delete':
          result = await this.#doDelete(
            name,
            typeof op.absorbed_into === 'string' ? op.absorbed_into : undefined,
          );
          break;
      }

      if (result.success && this.#updateUsageSidecar) {
        await this.#recordUsageSidecar(action, name, origin).catch(() => {});
      }
      return result;
    };

    if (alreadyLocked) return exec();
    return withSkillLocks(this.profileSkillsDir, [name], exec, this.#lockOptions);
  }

  #scanRequired(origin: SkillWriteOrigin): boolean {
    return this.#guardAgentCreated || origin === 'background_review';
  }

  async #guardedWrite(params: {
    name: string;
    skillDir: string;
    target: string;
    action: SkillManageAction;
    label: string;
    content: string;
    origin: SkillWriteOrigin;
    readTracker?: SkillReadTracker;
  }): Promise<SkillManageResult | null> {
    const { name, skillDir, target, action, label, content, origin, readTracker } = params;

    // Never allow a write to escape `profileSkillsDir` or land in `whombatSkillsDir`.
    if (!(await isTargetContained(target, this.profileSkillsDir))) {
      return {
        success: false,
        error: `Refusing to write '${label}': target resolves outside the skills directory.`,
      };
    }
    const realTargetParent = await safeRealpath(dirname(target));
    const realWhombatDir = await safeRealpath(this.whombatSkillsDir);
    if (realTargetParent === realWhombatDir || !relative(realWhombatDir, realTargetParent).startsWith('..')) {
      return {
        success: false,
        error: `Refusing to write '${label}': target resolves inside Whombat's own skills.`,
      };
    }

    let original: string | null = null;
    if (await pathExists(target)) {
      if (origin === 'background_review') {
        const wasRead = readTracker ? await readTracker.hasRead(target) : false;
        if (!wasRead) {
          return {
            success: false,
            error:
              `Refusing background review ${action} for skill '${name}': the current ${label} content has not been ` +
              'loaded in this review turn. Call skill_view(name) for SKILL.md, or skill_view(name, file_path=...) ' +
              'for a supporting file, then retry the write using the content just returned.',
            _read_before_write_required: true,
          };
        }
      }
      original = await readFile(target, 'utf8');
    }

    const isRootSkillMd = resolve(target) === resolve(join(skillDir, 'SKILL.md'));
    if (isRootSkillMd) {
      const budgetErr = descriptionBudgetError(content, this.#descriptionBudget, original);
      if (budgetErr) return { success: false, error: budgetErr };
    }

    const needScan = this.#scanRequired(origin);
    let baseline: Map<string, number> | null = null;
    let scanScope: string[] | undefined;

    // An edit is judged on what it brings in: a built-in skill may already hold a line the scan minds (a `sudo`, a
    // download), and refusing a fix elsewhere in it for that would keep it wrong.
    if (needScan && original !== null) {
      try {
        scanScope = [target];
        baseline = await captureSkillScanBaseline(skillDir, scanScope);
      } catch (err) {
        return {
          success: false,
          error: `Security scan could not complete, so this skill was blocked: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    await atomicWriteText(target, content);

    if (!needScan) return null;

    let scanErr: string | null = null;
    try {
      let result = await scanSkillDirectory(skillDir, {
        source: 'agent-created',
        ...(scanScope ? { files: scanScope } : {}),
      });
      if (baseline !== null) {
        result = await filterIntroducedFindings(skillDir, result, baseline);
      }
      const policy = evaluateSkillInstallPolicy(result);
      if (policy.allowed !== true) {
        scanErr = `Security scan blocked this skill (${policy.reason}):\n${formatSkillScanReport(result)}`;
      }
    } catch (err) {
      scanErr = `Security scan could not complete, so this skill was blocked: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (!scanErr) return null;

    // Atomic rollback on blocked scan.
    if (original !== null) {
      await atomicWriteText(target, original);
    } else {
      await unlink(target).catch(() => {});
      await rmdirIfEmpty(dirname(target), skillDir);
    }
    return { success: false, error: scanErr };
  }

  #withDescriptionPreview(result: SkillManageResult, content: string): SkillManageResult {
    const desc = descriptionOf(content);
    if (desc && desc.length > this.#descriptionBudget) {
      result.system_prompt_preview =
        `System prompt will show: "${clipSkillDescription(desc, this.#descriptionBudget)}" — ` +
        `shorten the description to ${this.#descriptionBudget} chars so the index shows all of it.`;
    }
    return result;
  }

  async #doCreate(
    name: string,
    content: string,
    category: string | undefined,
    origin: SkillWriteOrigin,
    readTracker?: SkillReadTracker,
  ): Promise<SkillManageResult> {
    const err =
      validateSkillName(name) ||
      validateSkillCategory(category) ||
      validateSkillFrontmatter(content).error ||
      validateContentSize(content, 'SKILL.md', MAX_SKILL_MD_BYTES);
    if (err) return { success: false, error: err };

    const existing = await this.#findSkill(name);
    if (existing) {
      return { success: false, error: `A skill named '${name}' already exists at ${existing.relativePath}.` };
    }

    const cleanCategory = category?.trim() || undefined;
    const skillDir = this.#resolveCreateDir(name, cleanCategory);
    if (!(await isTargetContained(skillDir, this.profileSkillsDir))) {
      return { success: false, error: `Refusing to create skill '${name}' outside the skills directory.` };
    }

    await mkdir(dirname(skillDir), { recursive: true, mode: 0o755 });
    let createdNewDir = false;
    try {
      await mkdir(skillDir, { mode: 0o755 });
      createdNewDir = true;
    } catch (mkdirErr) {
      const code = (mkdirErr as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw mkdirErr;
      let usable = false;
      try {
        if ((await isRealDirectory(skillDir)) && (await readdir(skillDir)).length === 0) {
          usable = true;
        }
      } catch {
        usable = false;
      }
      if (!usable) {
        return {
          success: false,
          error:
            `Cannot create skill '${name}': ${skillDir} already exists (not an empty directory, or unreadable). ` +
            'Choose another name, or move/remove that path and retry.',
        };
      }
    }

    const skillMd = join(skillDir, 'SKILL.md');
    const guard = await this.#guardedWrite({
      name,
      skillDir,
      target: skillMd,
      action: 'create',
      label: 'SKILL.md',
      content,
      origin,
      readTracker,
    });
    if (guard) {
      if (createdNewDir) {
        await rmdir(skillDir).catch(() => {});
        await rmdirIfEmpty(dirname(skillDir), this.profileSkillsDir);
      }
      return guard;
    }

    // Mark the newly created file read in the current review so a follow-up op in the same pass works cleanly.
    if (readTracker) await readTracker.markRead(skillMd);

    const displayPath = toPosix(relative(this.profileSkillsDir, skillDir));
    const descPreview = (descriptionOf(content) ?? '').slice(0, 120);
    return this.#withDescriptionPreview(
      {
        success: true,
        message: `Skill '${name}' created.`,
        path: displayPath,
        skill_md: skillMd,
        ...(cleanCategory ? { category: cleanCategory } : {}),
        _change: { description: descPreview },
        hint: `To add reference files, templates, or scripts, use skill_manage(action='write_file', name='${name}', file_path='references/example.md', file_content='...')`,
      },
      content,
    );
  }

  async #doEdit(
    name: string,
    content: string,
    origin: SkillWriteOrigin,
    readTracker?: SkillReadTracker,
  ): Promise<SkillManageResult> {
    const err =
      validateSkillFrontmatter(content).error || validateContentSize(content, 'SKILL.md', MAX_SKILL_MD_BYTES);
    if (err) return { success: false, error: err };

    const found = await this.#findSkill(name);
    if (!found) {
      return {
        success: false,
        error: `Skill '${name}' not found. Use skills_list() to see available skills.`,
      };
    }

    const guard = await this.#guardedWrite({
      name,
      skillDir: found.skillDir,
      target: found.skillMdPath,
      action: 'edit',
      label: 'SKILL.md',
      content,
      origin,
      readTracker,
    });
    if (guard) return guard;

    const descPreview = (descriptionOf(content) ?? '').slice(0, 120);
    return this.#withDescriptionPreview(
      {
        success: true,
        message: `Skill '${name}' updated (full rewrite).`,
        path: found.relativePath,
        _change: { description: descPreview },
      },
      content,
    );
  }

  async #doPatch(
    name: string,
    oldString: string,
    newString: string,
    filePath: string | undefined,
    replaceAll: boolean,
    origin: SkillWriteOrigin,
    readTracker?: SkillReadTracker,
  ): Promise<SkillManageResult> {
    const found = await this.#findSkill(name);
    if (!found) {
      return {
        success: false,
        error: `Skill '${name}' not found. Use skills_list() to see available skills.`,
      };
    }

    let target = found.skillMdPath;
    let targetLabel = 'SKILL.md';
    let isRootSkillMd = true;

    if (filePath) {
      const pathErr = validateSkillFilePath(filePath, { allowSkillMd: true });
      if (pathErr) return { success: false, error: pathErr };
      const cleanRel = filePath.replaceAll('\\', '/');
      if (cleanRel === 'SKILL.md' || cleanRel === `${found.folderName}/SKILL.md`) {
        target = found.skillMdPath;
        targetLabel = 'SKILL.md';
        isRootSkillMd = true;
      } else {
        target = join(found.skillDir, cleanRel);
        targetLabel = cleanRel;
        isRootSkillMd = false;
        if (!(await isTargetContained(target, found.skillDir))) {
          return { success: false, error: `File '${filePath}' resolves outside skill '${name}'.` };
        }
      }
    }

    if (!(await pathExists(target))) {
      return { success: false, error: `File not found: ${targetLabel}` };
    }

    if (origin === 'background_review') {
      const wasRead = readTracker ? await readTracker.hasRead(target) : false;
      if (!wasRead) {
        return {
          success: false,
          error:
            `Refusing background review patch for skill '${name}': the current ${targetLabel} content has not been ` +
            'loaded in this review turn. Call skill_view(name) for SKILL.md, or skill_view(name, file_path=...) ' +
            'for a supporting file, then retry the write using the content just returned.',
          _read_before_write_required: true,
        };
      }
    }

    const current = (await readFile(target, 'utf8')).replace(/^\uFEFF/, '');
    const patched = fuzzyFindAndReplace(current, oldString, newString, replaceAll);
    if (patched.error) {
      return {
        success: false,
        error: patched.error,
        file_preview: clipText(current, 500, '...'),
      };
    }

    const sizeLimit = isRootSkillMd ? MAX_SKILL_MD_BYTES : MAX_SKILL_FILE_BYTES;
    const sizeErr = validateContentSize(patched.content, targetLabel, sizeLimit);
    if (sizeErr) return { success: false, error: sizeErr };

    if (isRootSkillMd) {
      const fmErr = validateSkillFrontmatter(patched.content).error;
      if (fmErr) return { success: false, error: `Patch would break SKILL.md structure: ${fmErr}` };
    }

    const guard = await this.#guardedWrite({
      name,
      skillDir: found.skillDir,
      target,
      action: 'patch',
      label: targetLabel,
      content: patched.content,
      origin,
      readTracker,
    });
    if (guard) return guard;

    return {
      success: true,
      message: `Patched ${targetLabel} in skill '${name}' (${patched.matchCount} replacement${patched.matchCount > 1 ? 's' : ''}).`,
      _change: {
        old: clipText(oldString, 200, '…'),
        new: clipText(newString, 200, '…'),
      },
      ...(patched.correctionNotes.length > 0 ? { note: patched.correctionNotes.join('\n') } : {}),
    };
  }

  async #doWriteFile(
    name: string,
    filePath: string,
    fileContent: string,
    origin: SkillWriteOrigin,
    readTracker?: SkillReadTracker,
  ): Promise<SkillManageResult> {
    const pathErr = validateSkillFilePath(filePath, { allowSkillMd: true });
    if (pathErr) return { success: false, error: pathErr };

    const found = await this.#findSkill(name);
    if (!found) {
      return {
        success: false,
        error: `Skill '${name}' not found. Create it first with action='create'.`,
      };
    }

    const cleanRel = filePath.replaceAll('\\', '/').trim();
    const isRootSkillMd = cleanRel === 'SKILL.md' || cleanRel === `${found.folderName}/SKILL.md`;
    const target = isRootSkillMd ? found.skillMdPath : join(found.skillDir, cleanRel);
    const label = isRootSkillMd ? 'SKILL.md' : cleanRel;

    const maxBytes = isRootSkillMd ? MAX_SKILL_MD_BYTES : MAX_SKILL_FILE_BYTES;
    const sizeErr = validateContentSize(fileContent, label, maxBytes);
    if (sizeErr) return { success: false, error: sizeErr };

    if (isRootSkillMd) {
      const fmErr = validateSkillFrontmatter(fileContent).error;
      if (fmErr) return { success: false, error: fmErr };
    }

    if (!(await isTargetContained(target, found.skillDir))) {
      return { success: false, error: `File '${filePath}' resolves outside skill '${name}'.` };
    }

    const guard = await this.#guardedWrite({
      name,
      skillDir: found.skillDir,
      target,
      action: 'write_file',
      label,
      content: fileContent,
      origin,
      readTracker,
    });
    if (guard) return guard;

    if (readTracker) await readTracker.markRead(target);

    return {
      success: true,
      message: `File '${label}' written to skill '${name}'.`,
      path: toPosix(relative(this.profileSkillsDir, target)),
    };
  }

  async #doRemoveFile(
    name: string,
    filePath: string,
    origin: SkillWriteOrigin,
    readTracker?: SkillReadTracker,
  ): Promise<SkillManageResult> {
    const pathErr = validateSkillFilePath(filePath, { allowSkillMd: false });
    if (pathErr) return { success: false, error: pathErr };

    const found = await this.#findSkill(name);
    if (!found) {
      return {
        success: false,
        error: `Skill '${name}' not found. Use skills_list() to see available skills.`,
      };
    }

    const cleanRel = filePath.replaceAll('\\', '/').trim();
    const target = join(found.skillDir, cleanRel);
    if (!(await isTargetContained(target, found.skillDir))) {
      return { success: false, error: `File '${filePath}' resolves outside skill '${name}'.` };
    }

    if (!(await pathExists(target))) {
      const available = await listSupportFiles(found.skillDir);
      return {
        success: false,
        error: `File '${cleanRel}' not found in skill '${name}'.`,
        ...(available.length > 0 ? { available_files: available } : {}),
      };
    }

    if (origin === 'background_review') {
      const wasRead = readTracker ? await readTracker.hasRead(target) : false;
      if (!wasRead) {
        return {
          success: false,
          error:
            `Refusing background review remove_file for skill '${name}': the current ${cleanRel} content has not been ` +
            'loaded in this review turn. Call skill_view(name, file_path=...) first, then retry.',
          _read_before_write_required: true,
        };
      }
    }

    await unlink(target);
    await rmdirIfEmpty(dirname(target), found.skillDir);
    return {
      success: true,
      message: `File '${cleanRel}' removed from skill '${name}'.`,
    };
  }

  async #doDelete(name: string, absorbedInto?: string): Promise<SkillManageResult> {
    const found = await this.#findSkill(name);
    if (!found) {
      return {
        success: false,
        error: `Skill '${name}' not found. Use skills_list() to see available skills.`,
      };
    }

    const absorbedTarget = absorbedInto?.trim() ?? '';
    if (absorbedTarget) {
      if (absorbedTarget === name || absorbedTarget === found.folderName) {
        return {
          success: false,
          error: `absorbed_into='${absorbedTarget}' cannot equal the skill being deleted.`,
        };
      }
      if (!(await this.#findSkill(absorbedTarget))) {
        return {
          success: false,
          error: `absorbed_into='${absorbedTarget}' does not exist. Create or patch the umbrella skill first, then retry the delete.`,
        };
      }
    }

    // Defense-in-depth before recursive removal: never follow a symlink, never delete the root itself.
    if (await isSymlink(found.skillDir)) {
      return {
        success: false,
        error: `Refusing to delete '${found.relativePath}': the skill directory is a symlink.`,
      };
    }
    if (!(await isStrictlyWithinDir(found.skillDir, this.profileSkillsDir))) {
      return {
        success: false,
        error: `Refusing to delete '${found.relativePath}': resolves outside the skills directory.`,
      };
    }

    await rm(found.skillDir, { recursive: true, force: true });
    await rmdirIfEmpty(dirname(found.skillDir), this.profileSkillsDir);
    const absorbedNote = absorbedTarget ? ` Content absorbed into '${absorbedTarget}'.` : '';
    return {
      success: true,
      message: `Skill '${name}' deleted.${absorbedNote}`,
    };
  }

  async #recordUsageSidecar(
    action: SkillManageAction,
    rawName: string,
    origin: SkillWriteOrigin,
  ): Promise<void> {
    const key = posix.basename(rawName.replaceAll('\\', '/'));
    const usagePath = join(this.profileSkillsDir, '.usage.json');
    const lockPath = `${usagePath}.lock`;
    const nowIso = new Date().toISOString();

    await withFileLock(
      lockPath,
      async () => {
        const read = await readUsageSidecar(this.profileSkillsDir);
        // Never overwrite a damaged sidecar — doing so would wipe the user's locks.
        if (read.unreadableError) return;
        const data = { ...read.records };

        if (action === 'delete') {
          if (!(key in data)) return;
          delete data[key];
        } else if (action === 'create') {
          data[key] = {
            created_by: origin === 'background_review' ? 'agent' : null,
            use_count: 0,
            view_count: 0,
            last_used_at: null,
            last_viewed_at: null,
            patch_count: 0,
            patch_generation: 0,
            last_reused_patch_generation: 0,
            last_patched_at: null,
            created_at: nowIso,
            state: 'active',
            pinned: false,
            archived_at: null,
            first_seen_at: null,
          };
        } else {
          const existing = data[key] ?? {
            created_by: null,
            use_count: 0,
            view_count: 0,
            last_used_at: null,
            last_viewed_at: null,
            patch_count: 0,
            patch_generation: 0,
            last_reused_patch_generation: 0,
            last_patched_at: null,
            created_at: nowIso,
            state: 'active',
            pinned: false,
            archived_at: null,
            first_seen_at: null,
          };
          const prevPatches = typeof existing.patch_count === 'number' ? existing.patch_count : 0;
          const prevGen = typeof existing.patch_generation === 'number' ? existing.patch_generation : 0;
          data[key] = {
            ...existing,
            patch_count: prevPatches + 1,
            patch_generation: prevGen + 1,
            last_patched_at: nowIso,
          };
        }

        await atomicWriteText(usagePath, `${JSON.stringify(data, null, 2)}\n`);
      },
      this.#lockOptions,
    );
  }
}
