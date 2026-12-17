/**
 * ADB can lose the connection before Android acknowledges an open. Stop waiting on cancellation,
 * and close even a handle that arrives later, without ever handing it to the caller. The library's
 * own spawn signal closes a lost socket without observing the rejection, so we own cleanup here.
 */
export async function withAdbHandle<H, R>(
  signal: AbortSignal,
  open: () => Promise<H>,
  close: (handle: H) => PromiseLike<void> | void,
  use: (handle: H) => Promise<R>,
): Promise<R> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  let release: (() => void) | undefined;
  try {
    const work = open().then((handle) => {
      const dispose = async () => {
        try {
          await close(handle);
        } catch {
          // A revoked transport can no longer acknowledge the close.
        }
      };
      if (signal.aborted) {
        void dispose();
        throw signal.reason;
      }
      release = dispose;
      return use(handle);
    });
    const result = await Promise.race([work, stopped]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', onAbort);
    release?.();
  }
}

export function closeProcess(process: { exited: Promise<unknown>; kill(): PromiseLike<void> | void }) {
  // A late process never had a reader. Its exit can reject independently of the close.
  void process.exited.catch(() => {});
  return process.kill();
}
