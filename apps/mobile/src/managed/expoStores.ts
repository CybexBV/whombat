/** The native side of `stores.ts`: the registry file in the app's documents directory (expo-file-system). */
import { File, Paths } from 'expo-file-system';
import type { TextFile } from './stores';

export function documentTextFile(name: string): TextFile {
  const file = () => new File(Paths.document, name);
  const temp = () => new File(Paths.document, `${name}.tmp`);
  return {
    read() {
      const f = file();
      return f.exists ? f.textSync() : null;
    },
    write(text) {
      // Write to a sibling temp file first and move it into place so a crash mid-write never truncates the registry.
      const tmp = temp();
      try {
        tmp.create({ overwrite: true });
        tmp.write(text);
        tmp.moveSync(file(), { overwrite: true });
      } catch (err) {
        if (tmp.exists) tmp.delete();
        throw err;
      }
    },
    remove() {
      const f = file();
      if (f.exists) f.delete();
      const tmp = temp();
      if (tmp.exists) tmp.delete();
    },
  };
}
