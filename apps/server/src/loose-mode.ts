import { statSync } from 'node:fs';

/** A file holding a secret must not be readable by group or others (production refuses it). */
export function looseModeIssue(path: string): string | null {
  try {
    const mode = statSync(path).mode & 0o777;
    return mode & 0o077
      ? `${path} is readable by group or others (mode ${mode.toString(8)}); run chmod 600 ${path}`
      : null;
  } catch {
    return null;
  }
}
