import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const androidHome = process.env.ANDROID_HOME || join(homedir(), 'Android/Sdk');

export function androidTool(name) {
  const buildTools = join(androidHome, 'build-tools');
  const newest = readdirSync(buildTools)
    .filter((v) => existsSync(join(buildTools, v, name)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1);
  if (!newest) throw new Error(`no ${name} in ${buildTools}`);
  return join(buildTools, newest, name);
}
