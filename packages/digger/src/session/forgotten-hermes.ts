/**
 * Hermes conversations Digger leaves out of the person's past conversations: the ones deleted while no Hermes here
 * could take them out of Hermes's store, listed in the profile (`FORGOTTEN_HERMES_SESSIONS_FILE`). The runner adds to
 * the list; Digger's `session_search` reads it. A list that is there but can't be read counts as hiding every Hermes
 * conversation, so a damaged list never brings a deleted one back.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  FORGOTTEN_HERMES_SESSIONS_BYTES_MAX,
  FORGOTTEN_HERMES_SESSIONS_FILE,
  FORGOTTEN_HERMES_SESSIONS_MAX,
  ForgottenHermesId,
  ForgottenHermesSessions,
} from '@whombat/core';

/** The ids on the list, or `unreadable` when a list is there that can't be trusted (a link, too big, not its form). */
export type ForgottenHermesList = ReadonlySet<string> | 'unreadable';

/** Reads the profile's list without following a link; no list is an empty one. */
export async function readForgottenHermesSessions(profileDir: string): Promise<ForgottenHermesList> {
  let fh: FileHandle;
  try {
    fh = await open(
      join(profileDir, FORGOTTEN_HERMES_SESSIONS_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? new Set() : 'unreadable';
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > FORGOTTEN_HERMES_SESSIONS_BYTES_MAX) return 'unreadable';
    const parsed = ForgottenHermesSessions.safeParse(JSON.parse(await fh.readFile('utf8')));
    return parsed.success ? new Set(parsed.data.ids) : 'unreadable';
  } catch {
    return 'unreadable';
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Adds Hermes conversation ids to the profile's list (written whole, then renamed into place); how many were new. It
 * refuses while the list there can't be read or would pass its limit: dropping ids would show deleted conversations.
 */
export async function addForgottenHermesSessions(
  profileDir: string,
  ids: readonly string[],
): Promise<number> {
  const known = await readForgottenHermesSessions(profileDir);
  if (known === 'unreadable') throw new Error('The list of deleted Hermes conversations can’t be read.');
  const fresh = [...new Set(ids)].filter((id) => !known.has(id) && ForgottenHermesId.safeParse(id).success);
  if (fresh.length === 0) return 0;
  if (known.size + fresh.length > FORGOTTEN_HERMES_SESSIONS_MAX)
    throw new Error('The list of deleted Hermes conversations is full.');
  const path = join(profileDir, FORGOTTEN_HERMES_SESSIONS_FILE);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const body: ForgottenHermesSessions = { version: 1, ids: [...known, ...fresh] };
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(body), { mode: 0o600, flag: 'wx' });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return fresh.length;
}
