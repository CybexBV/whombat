/**
 * What the engine does with an error nothing caught. Carrying on after one isn't safe, and dying on the spot leaves
 * its Claude Code processes running, since the pod doesn't end the engine's process group when the engine exits by
 * itself. So it says what happened, shuts down as it would on a stop (which ends those processes and frees the
 * socket) and exits with a failure, which the pod answers by starting a fresh engine. Should shutting down hang, a
 * timer ends the process anyway.
 */

export interface LastResortTarget {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (err: unknown) => void): unknown;
}

export interface LastResortOptions {
  log: (message: string) => void;
  /** The engine's own graceful shutdown, ending with the exit code it's given. */
  shutdown: (code: number) => void;
  exit: (code: number) => void;
  /** How long shutting down may take before the process is ended anyway (default 8 s). */
  graceMs?: number;
  setTimer?: (fn: () => void, ms: number) => void;
}

// Longer than a stopped command (4 s) or delegate run (5 s) gets to clean up, so the shutdown can end them itself.
const DEFAULT_GRACE_MS = 8_000;

function describeError(err: unknown): string {
  if (err instanceof Error) return err.stack || `${err.name}: ${err.message}`;
  return String(err);
}

export function installLastResort(target: LastResortTarget, options: LastResortOptions): void {
  const setTimer =
    options.setTimer ??
    ((fn: () => void, ms: number) => {
      setTimeout(fn, ms).unref();
    });
  let ending = false;
  const onFatal = (kind: string) => (err: unknown) => {
    options.log(`${kind}: ${describeError(err)}`);
    if (ending) return;
    ending = true;
    setTimer(() => options.exit(1), options.graceMs ?? DEFAULT_GRACE_MS);
    options.shutdown(1);
  };
  target.on('uncaughtException', onFatal('error nothing caught'));
  target.on('unhandledRejection', onFatal('promise rejection nothing handled'));
}
