/** The phone's enrollment-channel sessions: how a sign-in reaches a Whombat before this phone is let in there. */
import { PasskeyError } from '@whombat/client/managed';
import { type ApplianceSession, ConnectError, createSecureSession } from '@whombat/client/session';
import { APP_BUILD } from './config';
import { type ConnectTarget, type EndpointKey, type ManagedEnvironment, phoneClient } from './env';

/** An enrollment-channel session, resolved once its handshake is done (the pinned identity answered). */
export function openEnrollSession(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  target: Omit<ConnectTarget, 'channel' | 'key'>,
  /** Given up after this long (a Whombat that never answers mustn't hold anything up); none by default. */
  deadlineMs?: number,
): Promise<ApplianceSession> {
  return openPhoneSession(env, { ...target, channel: 'enroll', key: keyPair }, deadlineMs);
}

/** Wait for the pinned handshake on either channel. The caller owns the returned session. */
export function openPhoneSession(
  env: ManagedEnvironment,
  target: ConnectTarget,
  deadlineMs?: number,
  signal?: AbortSignal,
): Promise<ApplianceSession> {
  const session = createSecureSession({
    connector: env.connector(target),
    client: phoneClient(APP_BUILD),
    expect: target.channel === 'app' ? 'app' : 'any',
    backoff: { initialMs: 500, maxMs: 5000 },
  });
  return new Promise<ApplianceSession>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      off();
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      stop();
      session.close();
      reject(new PasskeyError('unreachable'));
    };
    const off = session.onState((s) => {
      if (s.status === 'open') {
        stop();
        resolve(session);
      } else if (s.status === 'closed' || (s.status === 'reconnecting' && s.attempt >= 2)) {
        stop();
        session.close();
        reject(new ConnectError(s.reason));
      }
    });
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort);
    if (deadlineMs) timer = setTimeout(abort, deadlineMs);
    session.connect();
  });
}
