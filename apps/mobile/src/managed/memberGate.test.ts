/** A member's phone asks for nothing of the owner's (members-channels.md): the gate on the session's calls. */
import { type ApplianceSession, type ConnectionState, SessionClosedError } from '@whombat/client/session';
import { describe, expect, it, vi } from 'vitest';
import { memberMayAsk, withMemberGate } from './memberGate';

function fakeSession() {
  let state: ConnectionState = { status: 'open', info: {} as never };
  const listeners = new Set<(s: ConnectionState) => void>();
  const invoke = vi.fn(async (op: string) => ({ status: 200, body: { op }, requestId: 'r' }));
  const call = vi.fn(async (endpoint: { id: string }) => ({
    status: 200,
    body: { op: endpoint.id },
    requestId: 'r',
  }));
  const close = vi.fn(() => {
    setState({ status: 'closed', reason: 'closed' });
  });
  const setState = (next: ConnectionState) => {
    state = next;
    for (const l of [...listeners]) l(next);
  };
  const session = {
    invoke,
    call,
    close,
    state: () => state,
    onState: (l: (s: ConnectionState) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as unknown as ApplianceSession;
  return { session, invoke, call, close, setState, listeners };
}

describe('memberMayAsk', () => {
  it('opens exactly the ops a member’s session resolves', () => {
    expect(memberMayAsk('channels.list')).toBe(true);
    expect(memberMayAsk('me.get')).toBe(true);
    expect(memberMayAsk('enroll.invite.accept')).toBe(true);
    expect(memberMayAsk('enroll.link.create')).toBe(true);
    // Claiming and pairing are the owner's, though they share the enrollment channel's prefix.
    expect(memberMayAsk('enroll.claim.begin')).toBe(false);
    expect(memberMayAsk('conversations.bootstrap')).toBe(false);
    expect(memberMayAsk('members.list')).toBe(false);
    expect(memberMayAsk('approvals.decide')).toBe(false);
  });
});

describe('withMemberGate', () => {
  it('sends a member’s ops at once, and holds the owner’s until the role is known', async () => {
    const { session, invoke } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    await gated.invoke('me.get', {});
    expect(invoke).toHaveBeenCalledTimes(1);
    const held = gated.invoke('conversations.bootstrap', {});
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);
    gate.set('owner');
    await expect(held).resolves.toMatchObject({ status: 200 });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('answers the owner’s ops itself for a member, as the box would', async () => {
    const { session, invoke, call } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    const held = gated.invoke('appliance.status', {});
    gate.set('member');
    await expect(held).resolves.toMatchObject({ status: 404, body: { error: { code: 'unknown_op' } } });
    await expect(gated.call({ id: 'conversations.bootstrap' } as never, {} as never)).resolves.toMatchObject({
      status: 404,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    await gated.call({ id: 'channels.list' } as never, {} as never);
    expect(call).toHaveBeenCalledTimes(1);
    expect(gate.role()).toBe('member');
  });

  it('lets an admin’s own ops through, and still nothing else of the owner’s', async () => {
    const { session, invoke } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    gate.set('member', true);
    expect(gate.admin()).toBe(true);
    await expect(gated.invoke('members.invite', {})).resolves.toMatchObject({ status: 200 });
    await expect(gated.invoke('channels.create', {})).resolves.toMatchObject({ status: 200 });
    await expect(gated.invoke('members.setRole', {})).resolves.toMatchObject({ status: 404 });
    await expect(gated.invoke('members.remove', {})).resolves.toMatchObject({ status: 404 });
    expect(invoke).toHaveBeenCalledTimes(2);
    // Made a member again: the admin's ops close at once.
    gate.set('member', false);
    await expect(gated.invoke('members.invite', {})).resolves.toMatchObject({ status: 404 });
    expect(gate.role()).toBe('member');
  });

  it('rejects waiting callers when options.signal aborts without sending the op', async () => {
    const { session, invoke } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    const ac = new AbortController();
    const held = gated.invoke('conversations.bootstrap', {}, { signal: ac.signal });
    ac.abort(new Error('cancelled'));
    await expect(held).rejects.toThrow('cancelled');
    gate.set('owner');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects waiting callers with SessionClosedError when the session closes and cleans up state listener', async () => {
    const { session, invoke, setState, listeners } = fakeSession();
    const { session: gated } = withMemberGate(session);
    expect(listeners.size).toBe(1);
    const held = gated.invoke('conversations.bootstrap', {});
    setState({ status: 'closed', reason: 'revoked' });
    await expect(held).rejects.toBeInstanceOf(SessionClosedError);
    expect(listeners.size).toBe(0);
    await expect(gated.invoke('appliance.status', {})).rejects.toBeInstanceOf(SessionClosedError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('fails closed when me.get fails and recovers once a retry succeeds', async () => {
    const { session, invoke } = fakeSession();
    invoke.mockRejectedValueOnce(new Error('me failed'));
    const { session: gated, gate } = withMemberGate(session);

    const held = gated.invoke('conversations.bootstrap', {});
    await expect(gated.invoke('me.get', {})).rejects.toThrow('me failed');
    await expect(held).rejects.toThrow('me failed');
    // Subsequent owner ops fail closed until me.get is retried.
    await expect(gated.invoke('appliance.status', {})).rejects.toThrow('me failed');
    expect(invoke).toHaveBeenCalledTimes(1);

    // Retry of me.get clears the failure and lets role resolution complete.
    await expect(gated.invoke('me.get', {})).resolves.toMatchObject({ status: 200 });
    gate.set('owner');
    await expect(gated.invoke('appliance.status', {})).resolves.toMatchObject({ status: 200 });
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
