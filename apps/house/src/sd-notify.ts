// systemd readiness and watchdog notifications (`sd_notify`) without a native module.
// Node cannot send the AF_UNIX SOCK_DGRAM datagram `NOTIFY_SOCKET` expects directly, so notifications
// invoke `systemd-notify` (overridable via `WHOMBAT_SYSTEMD_NOTIFY` or an injected sender in tests).
// Outside systemd (`NOTIFY_SOCKET` unset), returns null.
import { execFile } from 'node:child_process';

export interface SdNotifier {
  ready(status?: string): Promise<void>;
  stopping(): Promise<void>;
  watchdog(alive?: () => boolean | Promise<boolean>): () => void;
  readonly intervalMs: number | null;
}

export type NotifySend = (vars: string[]) => Promise<void>;

export function sdNotifier(
  env: NodeJS.ProcessEnv = process.env,
  options: { send?: NotifySend; pid?: number; log?: (msg: string) => void } = {},
): SdNotifier | null {
  const notifySocket = env.NOTIFY_SOCKET?.trim();
  if (!notifySocket) return null;
  const exe = env.WHOMBAT_SYSTEMD_NOTIFY?.trim() || 'systemd-notify';
  let warned = false;
  const send: NotifySend =
    options.send ??
    ((vars) =>
      new Promise<void>((resolve) => {
        execFile(
          exe,
          vars,
          { env: { NOTIFY_SOCKET: notifySocket, PATH: env.PATH ?? '' }, timeout: 5_000 },
          (err) => {
            if (err && !warned) {
              warned = true;
              options.log?.(`systemd notification failed (${exe}): ${err.message}`);
            }
            resolve();
          },
        );
      }));

  const pid = options.pid ?? process.pid;
  const usec = Number(env.WATCHDOG_USEC);
  const forUs = !env.WATCHDOG_PID || Number(env.WATCHDOG_PID) === pid;
  const intervalMs =
    Number.isFinite(usec) && usec > 0 && forUs ? Math.max(1, Math.floor(usec / 2_000)) : null;

  return {
    intervalMs,
    ready: (status) => send(['READY=1', ...(status ? [`STATUS=${status.slice(0, 200)}`] : [])]),
    stopping: () => send(['STOPPING=1']),
    watchdog(alive) {
      if (intervalMs === null) return () => {};
      let busy = false;
      const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void (async () => {
          try {
            if (!alive || (await alive())) await send(['WATCHDOG=1']);
          } catch {
            // Unhealthy process misses its ping.
          } finally {
            busy = false;
          }
        })();
      }, intervalMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
