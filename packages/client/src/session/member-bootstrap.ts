/**
 * A member's bootstrap on the session (session minor 24; Whombat members-channels.md MC-30, MC-32). A member's session
 * doesn't resolve `conversations.bootstrap` (it holds the owner's rooms, roster and settings), yet every screen reads the
 * viewer, the people and the burrow from it. `withMemberBootstrap` answers that one op for a member from what their
 * session may read — `me.get` and `channels.people` (`memberBootstrap`) — so the app's screens work for them unchanged.
 * For the owner, and on a Whombat from before members, the box's own answer goes through as it is: the first ask goes
 * to the box, and only its `unknown_op` for someone `me.get` says is a member is answered here; after that, this
 * burrow's bootstrap is made here at once.
 */
import { api } from '@whombat/core/contracts';
import { memberBootstrap, myRoleIn } from '../members';
import type { ApplianceSession, CallOptions, OperationInput, OperationResponse } from './types';

/** Whether an answer is the box's “there is no such op for you”. */
function unknownOp(res: OperationResponse): boolean {
  const body = res.body as { error?: { code?: unknown } } | undefined;
  return res.status === 404 && body?.error?.code === 'unknown_op';
}

export interface MemberBootstrapOptions {
  /** The zone times show in when the member chose none (default: the device's). */
  timeZone?: () => string;
  /** The burrows this device knows its viewer is a member of, remembered across loads (so the first ask is the right one). */
  remembered?: { has(burrow: string): boolean; set(burrow: string, member: boolean): void };
}

const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/**
 * The session with `conversations.bootstrap` answered for a member (see the module's comment); everything else as it
 * is. It changes the session in place and returns it.
 */
export function withMemberBootstrap(
  session: ApplianceSession,
  options: MemberBootstrapOptions = {},
): ApplianceSession {
  const members = new Set<string>();
  // The session's own `call`, taken once, before it is replaced below.
  const inner: ApplianceSession['call'] = session.call.bind(session);
  const timeZone = options.timeZone ?? deviceZone;
  const isMember = (burrow: string) => members.has(burrow) || options.remembered?.has(burrow) === true;

  async function made(burrow: string, call: CallOptions | undefined): Promise<OperationResponse | null> {
    const me = await inner(api.me.get, { params: {}, query: {}, body: undefined }, call);
    if (me.status !== 200) return null;
    const role = myRoleIn(me.body as never, burrow);
    if (role.role !== 'member') {
      members.delete(burrow);
      options.remembered?.set(burrow, false);
      return null;
    }
    members.add(burrow);
    options.remembered?.set(burrow, true);
    const people = await inner(api.channels.people, { params: { burrow }, query: {}, body: undefined }, call);
    if (people.status !== 200) return people;
    const boot = memberBootstrap({
      me: me.body as never,
      people: (people.body as { people: never[] }).people,
      burrow,
      timeZone: timeZone(),
    });
    return boot ? { status: 200, body: boot, requestId: people.requestId } : null;
  }

  const call = async (
    endpoint: Parameters<ApplianceSession['call']>[0],
    input: OperationInput,
    opts?: CallOptions,
  ): Promise<OperationResponse> => {
    if (endpoint.id !== api.conversations.bootstrap.id) return inner(endpoint, input, opts);
    const burrow = String((input.params as { burrow?: unknown }).burrow ?? '');
    if (isMember(burrow)) {
      const here = await made(burrow, opts);
      if (here) return here;
    }
    const res = await inner(endpoint, input, opts);
    if (!unknownOp(res)) return res;
    return (await made(burrow, opts)) ?? res;
  };

  // The session itself answers it from now on (its `call` replaced in place): whoever holds the session, and a test's
  // spy set on it later, sees the same `call`.
  session.call = call;
  return session;
}
