/**
 * The local copy of a file picked for a setup step. The document picker copies the file into the app's cache, and a
 * setup file can hold a secret (a Zigbee backup carries the network's key), so no copy outlives its use: a new pick
 * deletes the one before, a send deletes its copy when it ends however it ends, and Cancel or leaving the setup
 * deletes what is still held.
 */
export interface PickedFileKeeper {
  /** Holds `uri`, deleting the copy held before it. */
  pick(uri: string): void;
  /** Hands `uri` to `sending`, which reads it; the copy is deleted once the send ends. */
  send<T>(uri: string, sending: () => Promise<T>): Promise<T>;
  /** Deletes the copy still held. */
  drop(): void;
}

export function pickedFileKeeper(remove: (uri: string) => void): PickedFileKeeper {
  let held: string | null = null;
  const gone = (uri: string) => {
    try {
      remove(uri);
    } catch {
      // Already gone, or the cache was cleared: nothing left to delete.
    }
  };
  return {
    pick(uri) {
      if (held && held !== uri) gone(held);
      held = uri;
    },
    async send(uri, sending) {
      // The send owns the copy now: leaving mid-send must not delete what the upload is still reading.
      if (held === uri) held = null;
      try {
        return await sending();
      } finally {
        gone(uri);
      }
    },
    drop() {
      if (held) gone(held);
      held = null;
    },
  };
}
