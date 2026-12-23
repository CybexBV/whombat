/** Whether the engine can save what it learns: the profile's memory and skills folders, looked at when it starts. */
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

/** One log line per folder of the profile that is there but can't be written. A folder not made yet is fine. */
export async function unwritableFolders(profileDir: string): Promise<string[]> {
  const lines: string[] = [];
  for (const name of ['skills', 'memories']) {
    const dir = join(profileDir, name);
    try {
      await access(dir, constants.W_OK);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT')
        lines.push(`can't save to ${name} (${code ?? 'unknown'}): nothing learned will be kept`);
    }
  }
  return lines;
}
