// The house service runs every integration in one process. A stray throw in one integration's socket handler or a
// promise it forgot to catch must not take the whole house down: it is logged and the program keeps running. Timers
// and events the host hands out are already caught per instance; this is the last net for what slips past them.
export type StrayErrorLog = (msg: string, fields: Record<string, unknown>) => void;

function describe(err: unknown): string {
  return (err instanceof Error ? (err.stack ?? err.message) : String(err)).slice(0, 2000);
}

export function keepRunningOnStrayErrors(proc: Pick<NodeJS.Process, 'on'>, log: StrayErrorLog): void {
  proc.on('uncaughtException', (err) => {
    log('house service caught a stray error and keeps running', { err: describe(err) });
  });
  proc.on('unhandledRejection', (reason) => {
    log('house service caught a stray rejection and keeps running', { err: describe(reason) });
  });
}
