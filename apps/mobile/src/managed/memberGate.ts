/**
 * A member's phone asks for nothing of the owner's (Whombat members-channels.md): the session the app uses
 * answers an op a member's session doesn't resolve (`MEMBER_SESSION_OPS`) itself, as the box would (`unknown_op`),
 * without sending it. Until `me.get` has said who the viewer is, such an op waits for the answer: the owner's goes out
 * then, a member's is refused. `me.get` and the other ops a member may ask for go out at once; the enrollment channel's
 * others (claiming, pairing) are the owner's and wait like the rest. An admin's session also resolves the admin's few
 * (making channels, inviting members, a member's channels), and the gate lets those through for an admin.
 */
import {
  type ApplianceSession,
  type DisconnectReason,
  NotDeliveredError,
  type OperationResponse,
  SessionClosedError,
} from '@whombat/client/session';
import { adminSessionOp, memberSessionOp } from '@whombat/protocol/session';

export type GateRole = 'owner' | 'member';

export interface RoleGate {
  /** Who the viewer is, once `me.get` said so, and whether the owner made this member an admin. */
  set(role: GateRole, admin?: boolean): void;
  /** Unblocks callers waiting on the role when `me.get` fails so they fail closed instead of hanging. */
  fail(error?: unknown): void;
  role(): GateRole | null;
  /** Whether the viewer is an admin (a member with the admin's ops). */
  admin(): boolean;
}

/** Whether a member's session may ask for this op: exactly the box's own list, so the phone never asks for more. */
export function memberMayAsk(op: string): boolean {
  return memberSessionOp(op);
}

/** The box's own answer to an op it doesn't resolve for a member. */
export function refusedForMember(op: string): OperationResponse {
  return {
    status: 404,
    body: { error: { code: 'unknown_op', message: `${op} isn’t open to a member.` } },
    requestId: '',
  };
}

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function signalOf(options: unknown): AbortSignal | undefined {
  if (!options || typeof options !== 'object') return undefined;
  const s = (options as { signal?: unknown }).signal;
  return s && typeof s === 'object' && 'aborted' in s ? (s as AbortSignal) : undefined;
}

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** The session with its calls gated by the viewer's role; everything else is the session's own. */
export function withMemberGate<S extends ApplianceSession>(session: S): { session: S; gate: RoleGate } {
  let role: GateRole | null = null;
  let admin = false;
  let closedReason: DisconnectReason | null = null;
  let roleError: unknown = null;
  const waiters = new Set<Waiter>();

  const rejectWaiters = (makeError: () => unknown) => {
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
      waiter.reject(makeError());
    }
  };

  let offState: (() => void) | null = null;
  const stopWatchingState = () => {
    offState?.();
    offState = null;
  };
  const markClosed = (reason: DisconnectReason) => {
    if (closedReason !== null) return;
    closedReason = reason;
    stopWatchingState();
    rejectWaiters(() => new SessionClosedError(reason));
  };
  if (typeof session.state === 'function') {
    const initial = session.state();
    if (initial.status === 'closed') closedReason = initial.reason;
  }
  if (closedReason === null && typeof session.onState === 'function') {
    offState = session.onState((next) => {
      if (next.status === 'closed') markClosed(next.reason);
    });
  }

  const failRole = (error?: unknown) => {
    if (role !== null) return;
    roleError = error ?? new Error('Unable to determine viewer role.');
    rejectWaiters(() => roleError);
  };

  const gate: RoleGate = {
    set(next, nextAdmin = false) {
      admin = next === 'member' && nextAdmin;
      roleError = null;
      if (role === next) return;
      role = next;
      stopWatchingState();
      for (const waiter of [...waiters]) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    },
    fail: failRole,
    role: () => role,
    admin: () => admin,
  };

  const waitForRole = (op: string, signal?: AbortSignal): Promise<void> => {
    if (role !== null) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (closedReason !== null) return Promise.reject(new SessionClosedError(closedReason));
    if (typeof session.state === 'function') {
      const current = session.state();
      if (current.status === 'closed') {
        markClosed(current.reason);
        return Promise.reject(new SessionClosedError(current.reason));
      }
    }
    if (roleError !== null) {
      return Promise.reject(roleError instanceof Error ? roleError : new NotDeliveredError(op, ''));
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        waiters.delete(waiter);
        reject(signal ? abortError(signal) : new Error('The operation was aborted.'));
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      const waiter: Waiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      };
      waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  const pass = async <T extends OperationResponse>(
    op: string,
    options: unknown,
    send: () => Promise<T>,
    refused: () => T,
  ): Promise<T> => {
    if (memberMayAsk(op)) {
      if (op === 'me.get' && role === null) {
        // A new `me.get` attempt clears a prior failure so waiting calls can await its result.
        roleError = null;
        try {
          const res = await send();
          if (res.status >= 400) failRole(new NotDeliveredError(op, res.requestId));
          return res;
        } catch (error) {
          failRole(error);
          throw error;
        }
      }
      return send();
    }
    if (role === null) await waitForRole(op, signalOf(options));
    if (role !== 'member') return send();
    return admin && adminSessionOp(op) ? send() : refused();
  };

  const gated = new Proxy(session, {
    get(target, prop) {
      if (prop === 'call')
        return (endpoint: Parameters<S['call']>[0], input: unknown, options?: unknown) =>
          pass(
            endpoint.id,
            options,
            () => target.call(endpoint, input as never, options as never),
            () => refusedForMember(endpoint.id),
          );
      if (prop === 'invoke')
        return (op: string, input: unknown, options?: unknown) =>
          pass(
            op,
            options,
            () => target.invoke(op, input, options as never),
            () => refusedForMember(op),
          );
      if (prop === 'close')
        return () => {
          markClosed('closed');
          return target.close();
        };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { session: gated, gate };
}
