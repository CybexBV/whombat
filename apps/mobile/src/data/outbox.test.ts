/** Messages written offline (AP-717): kept sealed, sent in order on reconnect, Retry and Delete when refused. */
import { defaultCrypto } from '@libp2p/noise/crypto';
import { SessionClosedError } from '@whombat/client/session';
import { DM_DUSTY_MESSAGES } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import {
  createOutbox,
  MAX_ATTEMPTS,
  nextToSend,
  type OutboxMessage,
  outboxFor,
  outboxLabel,
  type SendOutcome,
  sendOutcome,
} from './outbox';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from './secureBox';

const box = () => createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
const msg = (
  id: string,
  conversationId: string,
  state: OutboxMessage['state'] = 'waiting',
): OutboxMessage => ({
  id,
  burrow: 'burrow-hq',
  conversationId,
  threadRootId: null,
  text: id,
  createdAt: 0,
  state,
  attempts: 0,
});

describe('the outbox (AP-717)', () => {
  it('reads a send’s answer: taken, not now, or refused', () => {
    expect(sendOutcome({ result: { status: 'ok' } })).toEqual({ kind: 'sent' });
    expect(sendOutcome({ result: { status: 'pending_approval' } })).toEqual({ kind: 'sent' });
    expect(sendOutcome({ result: { status: 'blocked', message: 'Needs “Post”.' } })).toEqual({
      kind: 'failed',
      error: 'Needs “Post”.',
    });
    for (const name of ['NetworkError', 'NotDeliveredError', 'SessionClosedError', 'OutcomeUnknownError'])
      expect(sendOutcome({ error: Object.assign(new Error('x'), { name }) })).toEqual({ kind: 'later' });
    expect(sendOutcome({ error: { name: 'OutcomeRedactedError', state: 'completed' } })).toEqual({
      kind: 'sent',
    });
    expect(sendOutcome({ error: { name: 'ApiError', status: 503, message: 'busy' } })).toEqual({
      kind: 'later',
    });
    expect(sendOutcome({ error: { name: 'ApiError', status: 403, message: 'Not a member.' } })).toEqual({
      kind: 'failed',
      error: 'Not a member.',
    });
  });

  it('sends the oldest first, and nothing in a conversation behind one that wasn’t sent', () => {
    expect(nextToSend([msg('a', 'cv_1', 'failed'), msg('b', 'cv_1'), msg('c', 'cv_2')])?.id).toBe('c');
    expect(nextToSend([msg('a', 'cv_1', 'sending'), msg('b', 'cv_1')])).toBeNull();
    expect(nextToSend([msg('a', 'cv_1'), msg('b', 'cv_2')])?.id).toBe('a');
    // A thread is its own line.
    expect(nextToSend([msg('a', 'cv_1', 'failed'), { ...msg('b', 'cv_1'), threadRootId: 'msg_9' }])?.id).toBe(
      'b',
    );
  });

  it('labels each message and lists one conversation’s', () => {
    expect(outboxLabel({ state: 'waiting' })).toBe('Waiting to send');
    expect(outboxLabel({ state: 'failed', error: 'Not a member.' })).toBe('Not sent · Not a member.');
    expect(outboxFor([msg('a', 'cv_1'), msg('b', 'cv_2')], 'cv_2', null).map((m) => m.id)).toEqual(['b']);
  });

  it('keeps restored replies addressed by a link in the same queue as replies to the root', async () => {
    const b = box();
    const scope = 'managed:test/reply-link';
    const earlier = { ...msg('earlier', 'cv_1', 'failed'), threadRootId: 'msg_reply' };
    const later = { ...msg('later', 'cv_1'), threadRootId: 'msg_root', resolvedThreadRootId: 'msg_root' };
    const independent = {
      ...msg('independent', 'cv_1'),
      threadRootId: 'msg_other',
      resolvedThreadRootId: 'msg_other',
    };
    await b.save(scope, 'outbox', [earlier, later, independent]);
    const sent: OutboxMessage[] = [];
    const options = {
      box: b,
      scope,
      canSend: () => true,
      resolveThreadRoot: async (item: OutboxMessage) =>
        item.threadRootId === earlier.threadRootId ? 'msg_root' : item.threadRootId,
      send: async (item: OutboxMessage) => {
        sent.push(item);
        return { kind: 'sent' } as const;
      },
    };
    const outbox = createOutbox(options);
    try {
      await outbox.flush();
      expect(sent.map((item) => item.id)).toEqual([independent.id]);
      expect(outboxFor(outbox.items(), 'cv_1', 'msg_root').map((item) => item.id)).toEqual([
        earlier.id,
        later.id,
      ]);
      expect(outbox.items()[0]?.threadRootId).toBe(earlier.threadRootId);
      outbox.retry(earlier.id);
      await outbox.flush();
      expect(sent.map(({ id, threadRootId }) => [id, threadRootId])).toEqual([
        [independent.id, independent.threadRootId],
        [earlier.id, earlier.threadRootId],
        [later.id, later.threadRootId],
      ]);
    } finally {
      outbox.dispose();
    }
  });

  it.each(['unavailable', 'missing'] as const)(
    'sends an old saved reply when its root lookup is %s',
    async (failure) => {
      const b = box();
      const scope = 'managed:test/old-reply';
      const earlier = { ...msg('old', 'cv_1'), threadRootId: 'msg_reply' };
      const later = { ...msg('later', 'cv_1'), threadRootId: 'msg_root', resolvedThreadRootId: 'msg_root' };
      await b.save(scope, 'outbox', [earlier, later]);
      const resolveThreadRoot = vi.fn(async () => {
        if (failure === 'unavailable') throw new Error('Try again');
        return null;
      });
      const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
      const outbox = createOutbox({ box: b, scope, canSend: () => true, resolveThreadRoot, send });
      try {
        await outbox.flush();
        expect(resolveThreadRoot).toHaveBeenCalledOnce();
        expect(send.mock.calls.map(([item]) => [item.id, item.threadRootId])).toEqual([
          [earlier.id, earlier.threadRootId],
          [later.id, later.threadRootId],
        ]);
        expect(outbox.items()).toEqual([]);
      } finally {
        outbox.dispose();
      }
    },
  );

  it('holds a reply behind an older possible match when its root lookup fails', async () => {
    const b = box();
    const scope = 'managed:test/old-reply-behind-failure';
    const earlier = {
      ...msg('failed', 'cv_1', 'failed'),
      threadRootId: 'msg_root',
      resolvedThreadRootId: 'msg_root',
    };
    const waiting = { ...msg('unresolved', 'cv_1'), threadRootId: 'msg_reply' };
    const unrelated = {
      ...msg('other-room', 'cv_2'),
      threadRootId: 'msg_other',
      resolvedThreadRootId: 'msg_other',
    };
    await b.save(scope, 'outbox', [earlier, waiting, unrelated]);
    const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
    const outbox = createOutbox({
      box: b,
      scope,
      canSend: () => true,
      send,
      resolveThreadRoot: async () => null,
    });
    try {
      await outbox.flush();
      expect(send.mock.calls.map(([item]) => item.id)).toEqual([unrelated.id]);
      expect(outbox.items().map((item) => item.id)).toEqual([earlier.id, waiting.id]);
      outbox.remove(earlier.id);
      await outbox.flush();
      expect(send.mock.calls.map(([item]) => [item.id, item.threadRootId])).toEqual([
        [unrelated.id, unrelated.threadRootId],
        [waiting.id, waiting.threadRootId],
      ]);
      expect(outbox.items()).toEqual([]);
    } finally {
      outbox.dispose();
    }
  });

  it('keeps messages while offline, across a restart, and sends them in order on reconnect', async () => {
    const b = box();
    let online = false;
    const sent: string[] = [];
    const make = () =>
      createOutbox({
        box: b,
        scope: 'managed:org/dev',
        canSend: () => online,
        send: async (item) => {
          sent.push(item.text);
          return { kind: 'sent' };
        },
      });
    const first = make();
    first.add({ burrow: 'burrow-hq', conversationId: 'cv_1', threadRootId: null, text: 'one' });
    first.add({ burrow: 'burrow-hq', conversationId: 'cv_1', threadRootId: null, text: 'two' });
    await first.flush();
    expect(sent).toEqual([]);
    // The outbox saves in the background: wait for the sealed copy rather than a fixed pause.
    await vi.waitFor(async () => expect(await b.load('managed:org/dev', 'outbox')).toHaveLength(2), {
      interval: 1,
    });

    const second = make();
    await second.load();
    expect(second.items().map((i) => [i.text, i.state])).toEqual([
      ['one', 'waiting'],
      ['two', 'waiting'],
    ]);
    online = true;
    await second.flush();
    expect(sent).toEqual(['one', 'two']);
    expect(second.items()).toEqual([]);
    await vi.waitFor(async () => expect(await b.load('managed:org/dev', 'outbox')).toBeNull(), {
      interval: 1,
    });
  });

  it('keeps a refused message with its reason; Retry sends it again, Delete drops it', async () => {
    let answer: SendOutcome = { kind: 'failed', error: 'Not a member.' };
    const ids: string[] = [];
    const outbox = createOutbox({
      box: box(),
      scope: 's',
      canSend: () => true,
      send: async (item) => {
        ids.push(item.id);
        return answer;
      },
    });
    const a = outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'b' });
    await outbox.flush();
    expect(outbox.items().map((i) => outboxLabel(i))).toEqual([
      'Not sent · Not a member.',
      'Waiting to send',
    ]);
    answer = { kind: 'sent' };
    outbox.retry(a.id);
    await outbox.flush();
    expect(outbox.items()).toEqual([]);
    // The same client id every time: the server's idempotency key.
    expect(ids[0]).toBe(a.id);
    expect(ids[1]).toBe(a.id);

    answer = { kind: 'failed', error: 'No.' };
    const c = outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'c' });
    await outbox.flush();
    outbox.remove(c.id);
    expect(outbox.items()).toEqual([]);
  });

  it('does not recreate encrypted storage when a send resolves after the outbox was left and wiped', async () => {
    const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
    const secure = createSecureBox(deps);
    const started = deferred();
    const pending = deferred<never>();
    const outbox = createOutbox({
      box: secure,
      scope: 's',
      canSend: () => true,
      send: () => {
        started.resolve();
        return pending.promise;
      },
    });
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
    const flushing = outbox.flush();
    await started.promise;
    expect(await secure.load('s', 'outbox')).toHaveLength(1);
    outbox.dispose();
    await secure.wipe();

    pending.reject(new SessionClosedError('closed'));
    await flushing;

    expect(await secure.load('s', 'outbox')).toBeNull();
    expect(deps.stored.size).toBe(0);
    expect(deps.keyValue()).toBeNull();
  });

  it('clears a mounted outbox when permissions change and a pending send ends after the wipe', async () => {
    const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
    const secure = createSecureBox(deps);
    const started = deferred();
    const pending = deferred<never>();
    const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
    send.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const outbox = createOutbox({ box: secure, scope: 's', canSend: () => true, send });
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'Before the change' });
    const flushing = outbox.flush();
    await started.promise;
    await secure.wipe();
    pending.reject(new SessionClosedError('closed'));
    await flushing;

    expect(await secure.load('s', 'outbox')).toBeNull();
    expect(deps.keyValue()).toBeNull();
    expect(outbox.items()).toEqual([]);
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'After the change' });
    await outbox.flush();
    expect(send.mock.calls.map(([item]) => item.text)).toEqual(['Before the change', 'After the change']);
    outbox.dispose();
  });

  it('does not recreate encrypted storage when a restore resolves after the outbox was left and wiped', async () => {
    const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
    const secure = createSecureBox(deps);
    await secure.save('s', 'outbox', [msg('a', 'cv_1')]);
    const started = deferred();
    const pending = deferred();
    const delayed: typeof secure = {
      ...secure,
      async load<T>(scope: string, name: string) {
        const kept = await secure.load<T>(scope, name);
        started.resolve();
        await pending.promise;
        return kept;
      },
    };
    const outbox = createOutbox({
      box: delayed,
      scope: 's',
      canSend: () => true,
      send: async () => ({ kind: 'sent' }),
    });
    const loading = outbox.load();
    await started.promise;
    outbox.dispose();
    await secure.wipe();

    pending.resolve();
    await loading;

    expect(await secure.load('s', 'outbox')).toBeNull();
    expect(deps.stored.size).toBe(0);
    expect(deps.keyValue()).toBeNull();
  });

  it('passes the confirmed message to the callback before releasing the answer lock', async () => {
    const secure = box();
    const save = vi.spyOn(secure, 'save');
    const remove = vi.spyOn(secure, 'remove');
    const [message] = DM_DUSTY_MESSAGES;
    if (!message) throw new Error('Missing fixture message');
    let rowsWhenSent: readonly OutboxMessage[] = [];
    let wipe: Promise<void> | undefined;
    const confirm = vi.fn();
    const onSent = vi.fn(() => {
      rowsWhenSent = outbox.items();
      wipe = secure.wipe();
      save.mockClear();
      remove.mockClear();
    });
    const outbox = createOutbox({
      box: secure,
      scope: 's',
      canSend: () => true,
      send: async () => sendOutcome({ result: { status: 'ok', data: { message } } }),
      onSent,
    });
    const first = outbox.add(
      { burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'first', quickReplyTo: 'msg_asked' },
      confirm,
    );
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'second' });
    await outbox.flush();
    await wipe;
    expect(onSent).toHaveBeenCalledExactlyOnceWith(first, { kind: 'sent', messageId: message.id, message });
    expect(rowsWhenSent[0]).toMatchObject({ id: first.id, quickReplyTo: 'msg_asked', state: 'sending' });
    expect(confirm).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(outbox.items()).toEqual([]);
    expect(await secure.load('s', 'outbox')).toBeNull();
    outbox.dispose();
  });

  it('keeps new messages across a restart while the original restore is still waiting', async () => {
    const secure = box();
    const old = msg('old', 'cv_1');
    await secure.save('s', 'outbox', [old]);
    const read = deferred();
    const captured = deferred();
    const release = deferred();
    const delayed: typeof secure = {
      ...secure,
      async load<T>(scope: string, name: string) {
        await read.promise;
        const kept = await secure.load<T>(scope, name);
        captured.resolve();
        await release.promise;
        return kept;
      },
    };
    const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
    let online = true;
    const first = createOutbox({ box: delayed, scope: 's', canSend: () => online, send });
    const loading = first.load();
    const removed = first.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'removed' });
    read.resolve();
    await captured.promise;
    const added = first.add({
      burrow: 'b',
      conversationId: 'cv_1',
      threadRootId: null,
      text: 'kept',
      quickReplyTo: 'msg_asked',
    });
    first.remove(removed.id);
    const flushing = first.flush();

    try {
      const second = createOutbox({ box: secure, scope: 's', canSend: () => false, send });
      await second.load();
      expect(second.items()).toEqual([old, added]);
      expect(send).not.toHaveBeenCalled();
      second.dispose();

      // The first restore already read the deleted message. It must not bring it back.
      online = false;
      release.resolve();
      await Promise.all([loading, flushing]);
      expect(first.items()).toEqual([old, added]);
    } finally {
      first.dispose();
      release.resolve();
      await Promise.all([loading, flushing]);
    }
  });

  it('stops at a send without an answer, and says so after several while online', async () => {
    const outbox = createOutbox({
      box: box(),
      scope: 's',
      canSend: () => true,
      send: async () => {
        throw Object.assign(new Error('gone'), { name: 'NotDeliveredError' });
      },
    });
    outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
    outbox.add({ burrow: 'b', conversationId: 'cv_2', threadRootId: null, text: 'b' });
    await outbox.flush();
    expect(outbox.items().map((i) => [i.state, i.attempts])).toEqual([
      ['waiting', 1],
      ['waiting', 0],
    ]);
    for (let i = 1; i < MAX_ATTEMPTS; i++) await outbox.flush();
    expect(outbox.items()[0]).toMatchObject({ state: 'failed', error: 'Couldn’t reach your Whombat.' });
    outbox.dispose();
  });

  describe('trying again by itself while connected', () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const notDelivered = () => Object.assign(new Error('gone'), { name: 'NotDeliveredError' });

    it.each([false, true])(
      'waits for a successful restore after a storage read error (append also fails: %s)',
      async (appendFails) => {
        vi.useFakeTimers();
        const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
        const secure = createSecureBox(deps);
        const old = msg('old', 'cv_1', 'failed');
        await secure.save('s', 'outbox', [old]);
        const blocked = deferred<never>();
        const reading = deferred();
        const reads = vi.spyOn(deps.files, 'read').mockImplementationOnce(() => {
          reading.resolve();
          return blocked.promise;
        });
        if (appendFails) reads.mockRejectedValueOnce(new Error('Storage still unavailable'));
        const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
        const outbox = createOutbox({ box: secure, scope: 's', canSend: () => true, send });
        const loading = outbox.load();
        await reading.promise;
        const added = outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'second' });
        const flushing = outbox.flush();
        blocked.reject(new Error('Storage temporarily unavailable'));

        try {
          await vi.advanceTimersByTimeAsync(0);
          expect(outbox.ready()).toBe(false);
          expect(send).not.toHaveBeenCalled();
          expect(await secure.load('s', 'outbox')).toEqual(appendFails ? [old] : [old, added]);
          await vi.advanceTimersByTimeAsync(1_000);
          await Promise.all([loading, flushing]);
          expect(outbox.ready()).toBe(true);
          expect(outbox.items()).toEqual([old, added]);
          expect(send).not.toHaveBeenCalled();
          expect(await secure.load('s', 'outbox')).toEqual([old, added]);

          outbox.retry(old.id);
          await outbox.flush();
          expect(send.mock.calls.map(([item]) => item.id)).toEqual([old.id, added.id]);
        } finally {
          outbox.dispose();
        }
      },
    );

    it('saves and sends replies in order when one startup append fails', async () => {
      vi.useFakeTimers();
      const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
      const secure = createSecureBox(deps);
      const first = msg('first', 'cv_1', 'failed');
      await secure.save('s', 'outbox', [first]);
      const blocked = deferred<never>();
      const reading = deferred();
      vi.spyOn(deps.files, 'read')
        .mockImplementationOnce(() => {
          reading.resolve();
          return blocked.promise;
        })
        .mockRejectedValueOnce(new Error('The first append cannot read storage'));
      const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
      const outbox = createOutbox({ box: secure, scope: 's', canSend: () => true, send });
      const loading = outbox.load();
      await reading.promise;
      const added = ['second', 'third'].map((text) =>
        outbox.add({ burrow: 'b', conversationId: first.conversationId, threadRootId: null, text }),
      );
      const ordered = [first, ...added];
      blocked.reject(new Error('The initial restore cannot read storage'));
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect.soft(await createSecureBox(deps).load('s', 'outbox')).toEqual(ordered);
        await vi.advanceTimersByTimeAsync(1_000);
        await loading;
        expect.soft(outbox.items()).toEqual(ordered);
        expect.soft(await secure.load('s', 'outbox')).toEqual(ordered);
        outbox.retry(first.id);
        await outbox.flush();
        expect(send.mock.calls.map(([item]) => item.id)).toEqual(ordered.map(({ id }) => id));
      } finally {
        outbox.dispose();
      }
    });

    it('keeps a startup deletion when its first write fails and the restore captured an older queue', async () => {
      vi.useFakeTimers();
      const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
      const secure = createSecureBox(deps);
      const first = msg('first', 'cv_1');
      await secure.save('s', 'outbox', [first]);
      const release = deferred();
      const captured = deferred();
      const read = deps.files.read.bind(deps.files);
      vi.spyOn(deps.files, 'read').mockImplementationOnce(async (file) => {
        const bytes = await read(file);
        captured.resolve();
        await release.promise;
        return bytes;
      });
      const send = vi.fn(async (_item: OutboxMessage): Promise<SendOutcome> => ({ kind: 'sent' }));
      const outbox = createOutbox({ box: secure, scope: 's', canSend: () => false, send });
      const loading = outbox.load();
      const reopened = createOutbox({ box: createSecureBox(deps), scope: 's', canSend: () => true, send });
      try {
        await captured.promise;
        const removed = outbox.add({
          burrow: 'b',
          conversationId: 'cv_1',
          threadRootId: null,
          text: 'deleted',
        });
        expect(await secure.load('s', 'outbox')).toEqual([first, removed]);
        vi.spyOn(deps.files, 'write').mockRejectedValueOnce(new Error('The remove cannot write storage'));
        outbox.remove(removed.id);
        expect(await secure.load('s', 'outbox')).toEqual([first, removed]);
        release.resolve();
        await loading;
        expect(outbox.items()).toEqual([first]);
        expect.soft(await secure.load('s', 'outbox')).toEqual([first]);
        await reopened.flush();
        expect(send.mock.calls.map(([item]) => item.id)).toEqual([first.id]);
      } finally {
        release.resolve();
        outbox.dispose();
        reopened.dispose();
        await loading;
      }
    });

    it.each(['dispose', 'wipe'])('cancels a pending restore retry on %s', async (action) => {
      vi.useFakeTimers();
      const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
      const secure = createSecureBox(deps);
      await secure.save('s', 'outbox', [msg('old', 'cv_1')]);
      const reads = vi.spyOn(deps.files, 'read').mockRejectedValueOnce(new Error('Storage unavailable'));
      const send = vi.fn(async (): Promise<SendOutcome> => ({ kind: 'sent' }));
      const outbox = createOutbox({ box: secure, scope: 's', canSend: () => true, send });
      const loading = outbox.load();
      const flushing = outbox.flush();
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(1);
        if (action === 'wipe') await secure.wipe();
        else outbox.dispose();
        await vi.advanceTimersByTimeAsync(60_000);
        await Promise.all([loading, flushing]);
        expect(reads).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        expect(deps.stored.size).toBe(action === 'wipe' ? 0 : 1);
      } finally {
        outbox.dispose();
      }
    });

    it('saves a deletion after startup even if the first disk write fails', async () => {
      vi.useFakeTimers();
      const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
      const secure = createSecureBox(deps);
      const failed = msg('failed', 'cv_1', 'failed');
      await secure.save('s', 'outbox', [failed]);
      const send = vi.fn(async (): Promise<SendOutcome> => ({ kind: 'sent' }));
      const outbox = createOutbox({ box: secure, scope: 's', canSend: () => false, send });
      await outbox.load();
      const remove = vi.spyOn(deps.files, 'remove').mockRejectedValueOnce(new Error('Storage unavailable'));
      try {
        outbox.remove(failed.id);
        expect(outbox.items()).toEqual([]);
        await vi.advanceTimersByTimeAsync(0);
        expect(remove).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await createSecureBox(deps).load('s', 'outbox')).toBeNull();
      } finally {
        outbox.dispose();
      }
    });

    it('sends the next waiting message after deleting a refused message', async () => {
      vi.useFakeTimers();
      const sent: string[] = [];
      const outbox = createOutbox({
        box: box(),
        scope: 's',
        canSend: () => true,
        send: async (item) => (item.text === 'one' ? { kind: 'failed', error: 'Refused' } : { kind: 'sent' }),
        onSent: (item) => sent.push(item.text),
      });
      const first = outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'one' });
      outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'two' });
      await outbox.flush();
      expect(outbox.items().map((item) => item.state)).toEqual(['failed', 'waiting']);

      outbox.remove(first.id);
      await vi.advanceTimersByTimeAsync(0);

      expect(sent).toEqual(['two']);
      expect(outbox.items()).toEqual([]);
    });

    it('sends a message again after a pause when a send got no answer', async () => {
      vi.useFakeTimers();
      const ids: string[] = [];
      const sent: string[] = [];
      let calls = 0;
      const outbox = createOutbox({
        box: box(),
        scope: 's',
        canSend: () => true,
        send: async (item) => {
          ids.push(item.id);
          if (++calls === 1) throw notDelivered();
          return { kind: 'sent' };
        },
        onSent: (item) => sent.push(item.id),
      });
      const a = outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
      await outbox.flush();
      expect(outbox.items().map((i) => [i.state, i.attempts])).toEqual([['waiting', 1]]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(outbox.items()).toEqual([]);
      expect(sent).toEqual([a.id]);
      // The same client id both times: the server keeps one copy.
      expect(ids).toEqual([a.id, a.id]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('says it couldn’t reach the Whombat after the last try, without anyone flushing again', async () => {
      vi.useFakeTimers();
      let calls = 0;
      const outbox = createOutbox({
        box: box(),
        scope: 's',
        canSend: () => true,
        send: async () => {
          calls++;
          throw notDelivered();
        },
      });
      outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
      await outbox.flush();
      for (let i = 0; i < MAX_ATTEMPTS; i++) await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(MAX_ATTEMPTS);
      expect(outbox.items()[0]).toMatchObject({
        state: 'failed',
        attempts: MAX_ATTEMPTS,
        error: 'Couldn’t reach your Whombat.',
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps one try-again at a time, and none once paused or left', async () => {
      vi.useFakeTimers();
      let calls = 0;
      const outbox = createOutbox({
        box: box(),
        scope: 's',
        canSend: () => true,
        send: async () => {
          calls++;
          throw notDelivered();
        },
      });
      outbox.add({ burrow: 'b', conversationId: 'cv_1', threadRootId: null, text: 'a' });
      await outbox.flush();
      await outbox.flush();
      expect(vi.getTimerCount()).toBe(1);
      outbox.pause();
      expect(vi.getTimerCount()).toBe(0);
      await outbox.flush();
      outbox.dispose();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(3);
      expect(outbox.items()[0]).toMatchObject({ state: 'waiting', attempts: 3 });
    });
  });
});
