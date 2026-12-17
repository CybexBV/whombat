import type { ByteStream } from '@whombat/secure-channel';
import type { HomeSealedPipe } from '../homeBox/v2/session';

/**
 * Sealed bytes both ways over one end of an in-memory stream, as the apps' join and session read a route: what a
 * made-up person's own phone uses to reach the Home box, and the tests.
 */
export function fakeWorldStreamPipe(stream: ByteStream): HomeSealedPipe {
  const dataListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(why: 'closed') => void>();
  const early: Uint8Array[] = [];
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    for (const l of [...closeListeners]) l('closed');
    closeListeners.clear();
  };
  void (async () => {
    try {
      for (;;) {
        const chunk = await stream.read();
        if (chunk === null) break;
        if (dataListeners.size === 0) early.push(chunk);
        else for (const l of [...dataListeners]) l(chunk);
      }
    } catch {
      // The other end went away.
    } finally {
      finish();
    }
  })();
  return {
    route: 'whombat',
    async send(bytes) {
      stream.write(bytes);
      await stream.drained();
    },
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of early.splice(0)) listener(chunk);
      return () => {
        dataListeners.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) listener('closed');
      else closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    async close() {
      await stream.close().catch(() => {});
      finish();
    },
  };
}
