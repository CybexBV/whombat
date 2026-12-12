/** The hub changes a folder and its lock under the skills lock. The atomic lock write is the commit.
 * Keep enough information beside the old folder to undo an interrupted operation at startup. */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { HermesHomeError } from './context';
import { installedEntry, readLock } from './skill-hub-lock';
import { contentDigest, normalizeLockInstallPath } from './skill-hub-models';
import { makeWritable } from './skills-folder';
import { stagingDir } from './skills-state';

async function info(path: string) {
  return lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
}

export async function resolveInstallPath(
  shared: string,
  installPath: unknown,
  name: string,
): Promise<string> {
  const normalized = normalizeLockInstallPath(installPath, name);
  const root = await realpath(shared);
  let target = root;
  for (const part of normalized.split('/')) {
    target = join(target, part);
    if ((await info(target))?.isSymbolicLink()) throw new Error('A link occupies the skill folder.');
  }
  if (target === root || !target.startsWith(`${root}${sep}`)) throw new Error('Invalid skill folder.');
  return target;
}

const signature = (entry: unknown) => createHash('sha256').update(JSON.stringify(entry)).digest('hex');

export async function beginHubChange(
  shared: string,
  work: string,
  target: string,
  name: string,
  incoming: string | null,
  update = false,
) {
  const entry = installedEntry(await readLock(shared), name);
  const path = relative(await realpath(shared), target)
    .split(sep)
    .join('/');
  if (entry ? !update || entry.install_path !== path : update || (await info(target)))
    throw new HermesHomeError('conflict', 'Another skill occupies this folder.');
  const next = incoming === null ? null : await contentDigest(incoming);
  await writeFile(join(work, 'change.json'), JSON.stringify({ name, path, before: signature(entry), next }), {
    flag: 'wx',
  });
}

/** Never discard the backup if a different copy appeared or the lock cannot be read. */
export async function recoverHubChange(shared: string, work: string) {
  const marker = join(work, 'change.json');
  const previous = join(work, 'previous');
  const saved = await info(previous);
  if (saved && !saved.isDirectory()) throw new Error('Unexpected skill backup.');
  if (await info(marker)) {
    const { name, path, before, next } = JSON.parse(await readFile(marker, 'utf8'));
    const target = await resolveInstallPath(shared, path, name);
    const entry = installedEntry(await readLock(shared), name);
    const present = await info(target);
    if (signature(entry) === before) {
      // If the previous version is still in place, the first rename never happened.
      if ((saved || !entry) && present) {
        if (!present.isDirectory() || !next || (await contentDigest(target)) !== next)
          throw new HermesHomeError('conflict', 'A skill changed during an interrupted update.');
        await rename(target, join(work, 'uncommitted'));
      }
      if (saved) {
        await mkdir(dirname(target), { recursive: true });
        await rename(previous, target);
      }
    } else if (
      next === null
        ? entry !== null
        : !present ||
          !entry ||
          entry.install_path !== path ||
          entry.content_hash !== 'sha256:' + next.slice(0, 16)
    ) {
      throw new HermesHomeError('conflict', 'The skill records changed during an interrupted update.');
    }
  } else if (saved || (await info(join(work, 'removed')))) {
    throw new HermesHomeError('conflict', 'An unfinished skill update needs its original record.');
  }
  await makeWritable(work);
  await rm(work, { recursive: true, force: true });
}

export async function recoverHubChanges(shared: string) {
  const stage = stagingDir(shared);
  const folder = await info(stage);
  if (!folder) return;
  if (!folder.isDirectory()) throw new Error('Unexpected skill staging folder.');
  for (const child of await readdir(stage, { withFileTypes: true })) {
    if (child.isDirectory() && /^hub-[0-9a-f]{12}$/.test(child.name))
      await recoverHubChange(shared, join(stage, child.name));
  }
}
