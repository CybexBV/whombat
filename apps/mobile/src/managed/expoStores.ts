/** The native side of `stores.ts`: the registry file in the app's documents directory (expo-file-system). */
import { File, Paths } from 'expo-file-system';
import type { TextFile } from './stores';

/** Sign-out includes choices never opened in this run and interrupted writes beside them. */
export function removeIdentityFiles(): void {
  try {
    for (const entry of Paths.document.list()) {
      if (!(entry instanceof File)) continue;
      try {
        const name = decodeURIComponent(entry.name);
        if (/^whombat:identity:[a-f0-9]{64}\.json(?:\.(?:tmp|commit))?$/.test(name)) entry.delete();
      } catch {
        // A bad name or a locked file shouldn't keep the remaining choices.
      }
    }
  } catch {
    // The documents directory may be unavailable while the phone is locked.
  }
}

export function documentTextFile(name: string): TextFile {
  const file = () => new File(Paths.document, name);
  const temp = () => new File(Paths.document, `${name}.tmp`);
  const commit = () => new File(Paths.document, `${name}.commit`);
  return {
    read() {
      const f = file();
      if (f.exists) return f.textSync();
      // Recover if a previous overwrite was interrupted after deleting the destination and before moving .commit into place.
      const c = commit();
      if (!c.exists) return null;
      try {
        c.moveSync(f, { overwrite: true });
        return f.exists ? f.textSync() : c.textSync();
      } catch {
        return c.exists ? c.textSync() : null;
      }
    },
    write(text) {
      // Two-step journal: write to .tmp, promote complete contents to .commit, then move .commit into place.
      // Because Expo's overwrite deletes the destination before moving, keeping .commit whenever the destination is
      // absent guarantees a crash or move failure never loses both copies.
      const tmp = temp();
      const c = commit();
      const f = file();
      try {
        tmp.create({ overwrite: true });
        tmp.write(text);
        tmp.moveSync(c, { overwrite: true });
        c.moveSync(f, { overwrite: true });
      } catch (err) {
        if (tmp.exists) tmp.delete();
        if (c.exists && f.exists) c.delete();
        throw err;
      }
    },
    remove() {
      const f = file();
      if (f.exists) f.delete();
      const c = commit();
      if (c.exists) c.delete();
      const tmp = temp();
      if (tmp.exists) tmp.delete();
    },
  };
}
