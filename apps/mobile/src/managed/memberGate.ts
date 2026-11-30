/**
 * A member's phone asks for nothing of the owner's (Whombat members-channels.md): the session the app uses
 * answers an op a member's session doesn't resolve (`MEMBER_SESSION_OPS`) itself, as the box would (`unknown_op`),
 * without sending it. Until `me.get` has said who the viewer is, such an op waits for the answer: the owner's goes out
 * then, a member's is refused. `me.get` and the other ops a member may ask for go out at once; the enrollment channel's
 * others (claiming, pairing) are the owner's and wait like the rest. An admin's session also resolves the admin's few
 * (making channels, inviting members, a member's channels), and the gate lets those through for an admin.
 */
import type { ApplianceSession, OperationResponse } from '@whombat/client/session';
import { adminSessionOp, memberSessionOp } from '@whombat/protocol/session';

export type GateRole = 'owner' | 'member';

export interface RoleGate {
  /** Who the viewer is, once `me.get` said so, and whether the owner made this member an admin. */
  set(role: GateRole, admin?: boolean): void;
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

/** The session with its calls gated by the viewer's role; everything else is the session's own. */
export function withMemberGate<S extends ApplianceSession>(session: S): { session: S; gate: RoleGate } {
  let role: GateRole | null = null;
  let admin = false;
  let known: () => void = () => {};
  let ready = new Promise<void>((ok) => {
    known = ok;
  });
  const gate: RoleGate = {
    set(next, nextAdmin = false) {
      admin = next === 'member' && nextAdmin;
      if (role === next) return;
      role = next;
      known();
      ready = Promise.resolve();
    },
    role: () => role,
    admin: () => admin,
  };
  const pass = async <T>(op: string, send: () => Promise<T>, refused: () => T): Promise<T> => {
    if (memberMayAsk(op)) return send();
    if (role === null) await ready;
    if (role !== 'member') return send();
    return admin && adminSessionOp(op) ? send() : refused();
  };
  const gated = new Proxy(session, {
    get(target, prop) {
      if (prop === 'call')
        return (endpoint: Parameters<S['call']>[0], input: unknown, options?: unknown) =>
          pass(
            endpoint.id,
            () => target.call(endpoint, input as never, options as never),
            () => refusedForMember(endpoint.id),
          );
      if (prop === 'invoke')
        return (op: string, input: unknown, options?: unknown) =>
          pass(
            op,
            () => target.invoke(op, input, options as never),
            () => refusedForMember(op),
          );
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { session: gated, gate };
}
