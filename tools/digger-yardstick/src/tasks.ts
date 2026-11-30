/**
 * Loads and validates yardstick task files from the built-in `tasks/` folder plus any external folders
 * (such as the five held-back tasks kept outside this repository).
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { YardstickTask } from './schema.js';

export const BUILTIN_TASKS_DIR = resolve(import.meta.dirname, '../tasks');

export interface LoadedTask {
  task: YardstickTask;
  filePath: string;
  sourceDir: string;
}

export interface TaskLoadError {
  filePath: string;
  message: string;
}

export interface LoadTasksResult {
  tasks: LoadedTask[];
  errors: TaskLoadError[];
}

export interface LoadTasksOptions {
  /** Built-in task directory (defaults to `tools/digger-yardstick/tasks`). Set to null to load only `extraDirs`. */
  builtinDir?: string | null;
  /** Additional external task folders loaded by path (marked `heldBack: true` unless the file sets it explicitly). */
  extraDirs?: readonly string[];
  /** Optional allowlist of task IDs to keep. */
  filterIds?: readonly string[];
}

async function listJsonFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && extname(entry.name) === '.json')
    .map((entry) => join(dir, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

async function loadFolder(
  dir: string,
  fromExtraDir: boolean,
): Promise<{ tasks: LoadedTask[]; errors: TaskLoadError[] }> {
  const absDir = resolve(dir);
  const errors: TaskLoadError[] = [];
  const tasks: LoadedTask[] = [];
  try {
    const info = await stat(absDir);
    if (!info.isDirectory()) {
      errors.push({ filePath: absDir, message: 'Task path is not a directory.' });
      return { tasks, errors };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'ERROR';
    errors.push({ filePath: absDir, message: `Cannot read task folder (${code}).` });
    return { tasks, errors };
  }

  const files = await listJsonFiles(absDir);
  if (files.length === 0) {
    errors.push({ filePath: absDir, message: 'Task folder contains no .json task files.' });
    return { tasks, errors };
  }

  for (const filePath of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(filePath, 'utf8'));
    } catch (err) {
      errors.push({
        filePath,
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    const parsed = YardstickTask.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => `${i.path.length ? i.path.join('.') : '<root>'}: ${i.message}`)
        .join('; ');
      errors.push({ filePath, message: issues });
      continue;
    }
    const task: YardstickTask =
      fromExtraDir && !(raw && typeof raw === 'object' && 'heldBack' in raw)
        ? { ...parsed.data, heldBack: true }
        : parsed.data;
    tasks.push({ task, filePath, sourceDir: absDir });
  }
  return { tasks, errors };
}

/** Loads built-in tasks and any external task folders, returning both valid tasks and validation errors. */
export async function loadTasks(options: LoadTasksOptions = {}): Promise<LoadTasksResult> {
  const folders: { dir: string; extra: boolean }[] = [];
  const builtin = options.builtinDir === undefined ? BUILTIN_TASKS_DIR : options.builtinDir;
  if (builtin !== null) folders.push({ dir: builtin, extra: false });
  for (const extraDir of options.extraDirs ?? []) folders.push({ dir: extraDir, extra: true });

  const allTasks: LoadedTask[] = [];
  const errors: TaskLoadError[] = [];
  const seenIds = new Map<string, string>();

  for (const folder of folders) {
    const res = await loadFolder(folder.dir, folder.extra);
    errors.push(...res.errors);
    for (const item of res.tasks) {
      const existing = seenIds.get(item.task.id);
      if (existing) {
        errors.push({
          filePath: item.filePath,
          message: `Duplicate task id "${item.task.id}" (already defined in ${existing}).`,
        });
        continue;
      }
      seenIds.set(item.task.id, item.filePath);
      allTasks.push(item);
    }
  }

  if (options.filterIds?.length) {
    const wanted = new Set(options.filterIds);
    const filtered = allTasks.filter((t) => wanted.has(t.task.id));
    for (const id of wanted) {
      if (!seenIds.has(id)) {
        errors.push({ filePath: '<filter>', message: `Requested task id "${id}" was not found.` });
      }
    }
    return { tasks: filtered, errors };
  }

  return { tasks: allTasks, errors };
}

/** Loads tasks and throws a readable error if any task file or folder is invalid. */
export async function loadTasksStrict(options: LoadTasksOptions = {}): Promise<LoadedTask[]> {
  const { tasks, errors } = await loadTasks(options);
  if (errors.length > 0) {
    const details = errors.map((e) => `  - ${e.filePath}: ${e.message}`).join('\n');
    throw new Error(`Invalid yardstick tasks:\n${details}`);
  }
  return tasks;
}
