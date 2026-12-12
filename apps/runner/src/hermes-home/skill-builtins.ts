/** The catalog is immutable release data. Keep the profile layout and sync hashes readable by older releases. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { SkillCatalog, skillFolders, skillNameOf, skillShouldShow } from '@whombat/agent-runtime';
import { HermesSkillPath } from '@whombat/core';
import { HermesHomeError } from './context';
import { makeWritable, skillHeader } from './skills-folder';
import { readBundledManifest, readHubLock, stagingDir } from './skills-state';

const caches = new Set(['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache']);
const tools = [
  'Bash',
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'web_search',
  'vision_analyze',
  'skills_list',
  'skill_view',
  'skill_manage',
  'todo_list',
  'memory',
  'session_search',
  'execute_code',
  'delegate_task',
  'browser_navigate',
];

async function info(path: string) {
  return lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined;
  });
}

async function directory(path: string) {
  const stat = await info(path);
  if (stat && !stat.isDirectory())
    throw new HermesHomeError('conflict', 'The skill folder is not a directory.');
  return Boolean(stat);
}

async function files(dir: string, prefix = '', includeCaches = false): Promise<string[]> {
  const result: string[] = [];
  const names = await readdir(join(dir, prefix));
  // Python's Path orders by path component, not by the full string.
  for (const name of names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const path = join(prefix, name);
    const stat = await lstat(join(dir, path));
    if (stat.isDirectory()) {
      if (includeCaches || !caches.has(name)) result.push(...(await files(dir, path, includeCaches)));
    } else if (stat.isFile()) {
      if (includeCaches || !/\.py[co]$/.test(name) || !names.includes(name.slice(0, -1))) result.push(path);
    } else throw new HermesHomeError('conflict', 'A skill contains a link or special file.');
  }
  return result;
}

/** This is the legacy origin marker, never a download or trust check. */
export async function originHash(dir: string, includeCaches = false) {
  const hash = createHash('md5');
  for (const path of await files(dir, '', includeCaches))
    hash.update(path).update(await readFile(join(dir, path)));
  return hash.digest('hex');
}

// Treat an unreadable local copy as edited. One bad folder must not stop updates to other skills.
async function localHash(dir: string, includeCaches = false) {
  return originHash(dir, includeCaches).catch(() => null);
}

async function unchanged(dir: string, origin: string) {
  return (await localHash(dir)) === origin || (await localHash(dir, true)) === origin;
}

async function diff(src: string, dest: string) {
  const from = new Set(await files(src));
  const to = new Set((await directory(dest)) ? await files(dest) : []);
  const diffs = [];
  for (const path of new Set([...from, ...to])) {
    if (!from.has(path) || !to.has(path)) diffs.push({ path, status: from.has(path) ? 'removed' : 'added' });
    else {
      const a = await readFile(join(src, path));
      const b = await readFile(join(dest, path));
      if (!a.equals(b)) diffs.push({ path, status: a.includes(0) || b.includes(0) ? 'binary' : 'modified' });
    }
  }
  return { diffs, skill_md: await readFile(join(src, 'SKILL.md'), 'utf8'), present: to.has('SKILL.md') };
}

async function save(shared: string, manifest: Map<string, string>) {
  const text = [...manifest]
    .sort()
    .map(([n, h]) => `${n}:${h}\n`)
    .join('');
  const tmp = join(shared, `.manifest-${randomUUID()}`);
  await writeFile(tmp, text, { flag: 'wx' });
  await rename(tmp, join(shared, '.bundled_manifest'));
}

async function put(
  shared: string,
  src: string,
  dest: string,
  manifest: Map<string, string>,
  name: string,
  hash: string,
) {
  const stage = stagingDir(shared);
  await directory(stage);
  await mkdir(stage, { recursive: true, mode: 0o700 });
  const next = join(stage, randomUUID());
  const previous = join(stage, `${name}.previous`);
  await mkdir(dirname(dest), { recursive: true });
  await makeWritable(dirname(dest), false);
  await cp(src, next, { recursive: true });
  await makeWritable(next);
  const replaced = await directory(dest);
  if (replaced) await rename(dest, previous);
  try {
    await rename(next, dest);
    manifest.set(name, hash);
    await save(shared, manifest);
  } catch (err) {
    if (await directory(dest)) await rename(dest, next);
    if (replaced) await rename(previous, dest);
    throw err;
  }
  if (replaced) {
    await makeWritable(previous);
    await rm(previous, { recursive: true });
  }
}

async function offered(dir: string) {
  const catalog = new SkillCatalog({ profileSkillsDir: dir, whombatSkillsDir: join(dir, '.none') });
  return new Set(
    (await catalog.list({ includeDisabled: true }))
      .filter((s) => skillShouldShow(s.conditions, tools))
      .map((s) => relative(dir, s.skillDir)),
  );
}

export async function builtinStep(shared: string, root: string, step: string, requested: unknown) {
  const bundled = join(root, 'skills');
  const paths = await skillFolders(bundled);
  if (!paths.length) throw new HermesHomeError('unavailable', 'The built-in skills are missing.');
  await directory(shared);
  const manifest = await readBundledManifest(shared);
  const hub = await readHubLock(shared);
  const added: string[] = [],
    updated: string[] = [],
    kept: string[] = [],
    notPlaced: string[] = [];
  const rows = [];
  const categories: Record<string, { description: string | null }> = Object.create(null);
  const available = step === 'builtins' ? await offered(bundled) : new Set();
  const local = step === 'builtins' ? await offered(shared) : new Set();
  const suppressed = new Set(
    (
      await readFile(join(shared, '.curator_suppressed'), 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
        return '';
      })
    )
      .split(/\r?\n/)
      .map((s) => s.trim()),
  );
  if (step === 'sync' && !manifest.has('hermes-agent')) {
    manifest.set('hermes-agent', '');
    await save(shared, manifest);
  }
  const bundledNames = new Set(['hermes-agent']);
  const hubPaths = new Set([...hub.values()].map((e) => e.installPath));
  const occupied = new Map<string, string>();
  const duplicates = new Map<string, string[]>();
  const installed = await skillFolders(shared);
  if (step === 'builtins') {
    const roots = new Set(
      [...paths, ...installed]
        .filter((path) => path.includes('/'))
        .map((path) => path.slice(0, path.indexOf('/'))),
    );
    for (const category of roots) {
      for (const base of [shared, bundled, join(root, 'optional-skills')]) {
        const dir = join(base, category);
        const file = join(dir, 'DESCRIPTION.md');
        if (
          !(await info(dir).catch(() => undefined))?.isDirectory() ||
          !(await info(file).catch(() => undefined))?.isFile()
        )
          continue;
        const text = await readFile(file, 'utf8').catch(() => null);
        if (!text) continue;
        categories[category] = { description: skillHeader(text).description || null };
        break;
      }
    }
  }
  for (const path of installed) {
    const text = await readFile(join(shared, path, 'SKILL.md'), 'utf8').catch(() => null);
    if (text === null) continue;
    const name = skillNameOf(text, basename(path));
    const first = occupied.get(name);
    if (first) duplicates.set(name, [...(duplicates.get(name) ?? [first]), path]);
    else occupied.set(name, path);
  }
  for (const path of paths) {
    const src = join(bundled, path);
    const name = skillNameOf(await readFile(join(src, 'SKILL.md'), 'utf8'), basename(path));
    bundledNames.add(name);
    if (
      name === 'hermes-agent' ||
      !HermesSkillPath.safeParse(path).success ||
      name.includes('/') ||
      name.includes(':')
    )
      continue;
    if ((step === 'diff' || step === 'reset') && requested !== name) continue;
    const dest = join(shared, path);
    // Inspect each component before touching the destination. A misplaced file or link belongs to the owner.
    let parent = shared;
    try {
      for (const part of path.split('/')) {
        parent = join(parent, part);
        await directory(parent);
      }
    } catch (err) {
      if (step === 'reset' || step === 'diff') throw err;
      notPlaced.push(name);
      continue;
    }
    const origin = manifest.get(name);
    if (step === 'sync') {
      await directory(stagingDir(shared));
      const previous = join(stagingDir(shared), `${name}.previous`);
      if (await directory(previous)) {
        if (!(await info(dest))) {
          await mkdir(dirname(dest), { recursive: true });
          await makeWritable(dirname(dest), false);
          await rename(previous, dest);
        } else {
          const actual = await localHash(dest);
          if (!actual || (actual !== origin && actual !== (await originHash(src)))) {
            // Neither copy is known to be safe to discard. Preserve both, and keep syncing the other skills.
            notPlaced.push(name);
            continue;
          }
          if (actual !== origin) {
            manifest.set(name, actual);
            await save(shared, manifest);
          }
          await makeWritable(previous);
          await rm(previous, { recursive: true });
          if (actual !== origin) continue;
          // The manifest commit landed. A newer release may already have another update for this skill.
        }
      }
    }
    const elsewhere = occupied.get(name);
    const reserved = duplicates.has(name) || hub.has(name) || hubPaths.has(path);
    // A catalog can move a skill between categories. Only move our own unchanged copy.
    if (
      step === 'sync' &&
      origin &&
      elsewhere &&
      elsewhere !== path &&
      !reserved &&
      !suppressed.has(name) &&
      !hubPaths.has(elsewhere) &&
      !(await info(dest)) &&
      (await unchanged(join(shared, elsewhere), origin))
    ) {
      await mkdir(dirname(dest), { recursive: true });
      await makeWritable(dirname(dest), false);
      await makeWritable(dirname(join(shared, elsewhere)), false);
      await rename(join(shared, elsewhere), dest);
      occupied.set(name, path);
    }
    const exists = await directory(dest);
    const present = exists && (await info(join(dest, 'SKILL.md')))?.isFile() === true;
    const conflict = reserved || (occupied.has(name) && occupied.get(name) !== path);
    if (step === 'diff') return diff(src, dest);
    if (step === 'reset') {
      if (origin === undefined || conflict || (exists && (!present || occupied.get(name) !== path)))
        throw new HermesHomeError('conflict', 'Another skill occupies this folder.');
      await put(shared, src, dest, manifest, name, await originHash(src));
      return { path };
    }
    if (step === 'builtins') {
      const changed = Boolean(present && origin && !(await unchanged(dest, origin)));
      rows.push({
        name,
        path,
        present,
        tracked: origin !== undefined && !conflict,
        removed: origin !== undefined && !exists && !conflict,
        changed,
        original_changed: changed && (await originHash(src)) !== origin,
        offered: (present ? local : available).has(path),
      });

      continue;
    }
    if (conflict || suppressed.has(name)) {
      notPlaced.push(name);
      continue;
    }
    if (origin !== undefined && !exists) continue;
    const hash = await originHash(src);
    if (exists) {
      if (hash === origin) continue;
      const actual = await localHash(dest);
      if (actual === hash) {
        manifest.set(name, hash);
        await save(shared, manifest);
        continue;
      }
      if (origin === undefined) {
        notPlaced.push(name);
        continue;
      }
      if (!origin || (actual !== origin && (await localHash(dest, true)) !== origin)) {
        kept.push(name);
        continue;
      }
    }
    await put(shared, src, dest, manifest, name, hash);
    (exists ? updated : added).push(name);
    const description = join(dirname(src), 'DESCRIPTION.md');
    if ((await info(description))?.isFile())
      await copyFile(description, join(dirname(dest), 'DESCRIPTION.md'), constants.COPYFILE_EXCL).catch(
        (err: NodeJS.ErrnoException) => {
          if (err.code !== 'EEXIST') throw err;
        },
      );
  }
  if (step === 'builtins') return { builtins: rows, categories };
  if (step === 'sync') {
    // Drop obsolete markers only. Keep both active and archived copies and their origin records.
    const removed = [];
    for (const name of manifest.keys()) {
      if (bundledNames.has(name) || occupied.has(name) || !HermesSkillPath.safeParse(name).success) continue;
      if (await info(join(shared, '.archive', name))) continue;
      manifest.delete(name);
      removed.push(name);
    }
    if (removed.length) await save(shared, manifest);
    return {
      added,
      updated,
      kept,
      removed,
      not_placed: notPlaced,
      duplicates: [...duplicates].map(([name, paths]) => ({ name, paths })),
    };
  }
  throw new HermesHomeError('not_found', 'This skill isn’t in the catalog.');
}
