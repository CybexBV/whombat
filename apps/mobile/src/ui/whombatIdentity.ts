import { createWhombatIdentityStore } from '@whombat/client/unified';
import { documentTextFile } from '../managed/expoStores';

// One small file per customised box. Read it once per run and only change the in-memory
// choice after the file was saved, so a failed save can be retried from the editor.
const values = new Map<string, string | null>();
const file = (key: string) => documentTextFile(`${encodeURIComponent(key)}.json`);

export const whombatIdentities = createWhombatIdentityStore(() => ({
  getItem(key) {
    if (!values.has(key)) values.set(key, file(key).read());
    return values.get(key) ?? null;
  },
  setItem(key, value) {
    file(key).write(value);
    values.set(key, value);
  },
  removeItem(key) {
    file(key).remove();
    values.set(key, null);
  },
}));
