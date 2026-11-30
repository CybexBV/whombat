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
  const session = createSecureSession({
    connector: env.connector({ ...target, channel: 'enroll', key: keyPair }),
    client: phoneClient(APP_BUILD),
    expect: 'any',
    backoff: { initialMs: 500, maxMs: 5000 },
  });
  return new Promise<ApplianceSession>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = session.onState((s) => {
      if (s.status === 'open') {
        off();
        clearTimeout(timer);
        resolve(session);
      } else if (s.status === 'closed' || (s.status === 'reconnecting' && s.attempt >= 2)) {
        off();
        clearTimeout(timer);
        session.close();
        reject(new ConnectError(s.reason));
      }
    });
    if (deadlineMs)
      timer = setTimeout(() => {
        off();
        session.close();
        reject(new PasskeyError('unreachable'));
      }, deadlineMs);
    session.connect();
  });
}
