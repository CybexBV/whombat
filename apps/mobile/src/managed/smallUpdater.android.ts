/**
 * Android's updater for small updates (`expo-updates`), as `smallUpdate.ts` uses it. The build says where it asks, for
 * which native part and whose signature it takes (app.config.cjs); it never asks by itself. A build without those
 * settings (development, the demo world) has none.
 */
import { File, Paths } from 'expo-file-system';
import * as Updates from 'expo-updates';
import type { FoundUpdate, SmallUpdater, TryStore } from './smallUpdate';

/** The updater reports its download as events; the newest listener hears them. */
function listen(onProgress: (done: number) => void): () => void {
  const sub = Updates.addUpdatesStateChangeListener(({ context }) => {
    if (context.isDownloading && typeof context.downloadProgress === 'number')
      onProgress(Math.min(1, Math.max(0, context.downloadProgress)));
  });
  return () => sub.remove();
}

export const smallUpdater: SmallUpdater | null = Updates.isEnabled
  ? {
      async check({ channel, build }) {
        await Updates.setExtraParamAsync('channel', channel);
        await Updates.setExtraParamAsync('build', String(build));
        const found = await Updates.checkForUpdateAsync();
        return found.isAvailable ? (found.manifest as unknown as FoundUpdate) : null;
      },
      async fetch(onProgress) {
        const stop = listen(onProgress);
        try {
          const fetched = await Updates.fetchUpdateAsync();
          if (!fetched.isNew) throw new Error('The update is no longer there.');
        } finally {
          stop();
        }
      },
      restart: () => Updates.reloadAsync(),
    }
  : null;

const FILE = 'whombat-small-update.txt';

export const tryStore: TryStore = {
  read() {
    const file = new File(Paths.document, FILE);
    return file.exists ? file.textSync() : null;
  },
  write(text) {
    new File(Paths.document, FILE).write(text);
  },
};
