/**
 * Session protocol wire-efficiency, compression, conditional ETag, 5.102 backwards compatibility,
 * and live event-ring GDPR erasure checks. Needs Postgres: exercises real `ManagedRuntime`,
 * `SessionConnection`, `ReadMemoCache`, `SessionEventLog`, `home.shell`, and paginated inbox queries.
 */
import { topics } from '@whombat/core';
import {
  encodeFrame,
  FrameDecoder,
  inflateRawLimited,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
} from '@whombat/protocol';
import {
  type ApplianceMessage,
  CAPABILITIES,
  createOperationAllowlist,
  decodeApplianceMessage,
  encodeSessionMessage,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import { catalogConnections, conversations, notifications } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { clearPhraseMemo, localizePhrase, phraseMemoHolds } from '../i18n/phrases';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { ETAG_ONLY_READ_OPS, MEMOIZED_READ_OPS } from './read-cache';
import { SessionConnection } from './session/connection';
import { memoryChannelPair, TEST_WAYS, TestSessionClient, testIdentity } from './testing';
import { COMPRESSIBLE_EVENT_TYPES, COMPRESSIBLE_READ_OPS } from './wire-compression';

const m = useManagedRuntime({ seed: true });

/** Minimal raw frame spy to assert exact wire frame types (`control` vs `controlDeflate`). */
async function openSpySession(options: {
  minor: number;
  capabilities: string[];
  identity: Awaited<ReturnType<typeof m.enroll>>;
}) {
  const pair = memoryChannelPair(options.identity);
  const connection = new SessionConnection(
    m.runtime,
    pair.server,
    { encode: encodeFrame, decoder: () => new FrameDecoder() },
    {},
  );
  const closed = connection.run();
  const frames: { type: string; wireBytes: number; message: ApplianceMessage }[] = [];
  const waiters: {
    pred: (entry: { type: string; wireBytes: number; message: ApplianceMessage }) => boolean;
    resolve: (entry: { type: string; wireBytes: number; message: ApplianceMessage }) => void;
  }[] = [];

  void (async () => {
    const decoder = new FrameDecoder();
    for (;;) {
      const chunk = await pair.client.receive();
      if (chunk === null) return;
      for (const frame of decoder.push(chunk)) {
        if (frame.type !== 'control' && frame.type !== 'controlDeflate') continue;
        const payload =
          frame.type === 'controlDeflate'
            ? inflateRawLimited(frame.payload, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES)
            : frame.payload;
        const decoded = decodeApplianceMessage(
          payload,
          frame.type === 'controlDeflate' ? SESSION_MAX_DECOMPRESSED_CONTROL_BYTES : undefined,
        );
        if (!decoded.ok) continue;
        const entry = { type: frame.type, wireBytes: frame.payload.length, message: decoded.message };
        frames.push(entry);
        for (const w of [...waiters]) {
          if (w.pred(entry)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(entry);
          }
        }
      }
    }
  })();

  const send = (msg: Parameters<typeof encodeSessionMessage>[0]) => {
    pair.client.send(encodeFrame({ type: 'control', streamId: 0, payload: encodeSessionMessage(msg) }));
  };
  const wait = (pred: (entry: { type: string; wireBytes: number; message: ApplianceMessage }) => boolean) => {
    const hit = frames.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise<{ type: string; wireBytes: number; message: ApplianceMessage }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for session frame')), 5000);
      waiters.push({
        pred,
        resolve: (entry) => {
          clearTimeout(timer);
          resolve(entry);
        },
      });
    });
  };

  send({
    t: 'hello',
    versions: [{ major: SESSION_PROTOCOL.major, minor: options.minor }],
    capabilities: options.capabilities,
    client: { build: 'test', platform: 'web' },
  });
  const welcome = await wait((e) => e.message.t === 'welcome');
  expect(welcome.message.t).toBe('welcome');

  let seq = 0;
  return {
    welcome: welcome.message as Extract<ApplianceMessage, { t: 'welcome' }>,
    async request(op: string, input: Record<string, unknown>, etag?: string) {
      const id = `req_we_${String(++seq).padStart(10, '0')}`;
      send({ t: 'request', id, op, input: input as never, deadlineMs: 10_000, ...(etag ? { etag } : {}) });
      return wait((e) => e.message.t === 'result' && e.message.id === id);
    },
    close: async () => {
      pair.client.close();
      await closed;
    },
  };
}

describe('wire efficiency and 5.102 compatibility', () => {
  it('compresses allowlisted reads with controlDeflate for 5.103 clients, never secret ops, and never 5.102 clients', async () => {
    const mara = await m.enroll(IDS.mara);
    const modern = await openSpySession({
      minor: SESSION_PROTOCOL.minor,
      capabilities: [
        CAPABILITIES.events,
        CAPABILITIES.export,
        CAPABILITIES.wireDeflateRaw,
        CAPABILITIES.rpcEtag,
      ],
      identity: mara,
    });
    const legacy = await openSpySession({
      minor: 102,
      // Even if a minor-102 client advertises the new capabilities, the box must refuse them by negotiated minor.
      capabilities: [
        CAPABILITIES.events,
        CAPABILITIES.export,
        CAPABILITIES.wireDeflateRaw,
        CAPABILITIES.rpcEtag,
      ],
      identity: mara,
    });
    try {
      expect(modern.welcome.capabilities).toContain(CAPABILITIES.wireDeflateRaw);
      expect(modern.welcome.capabilities).toContain(CAPABILITIES.rpcEtag);
      expect(legacy.welcome.capabilities).not.toContain(CAPABILITIES.wireDeflateRaw);
      expect(legacy.welcome.capabilities).not.toContain(CAPABILITIES.rpcEtag);

      // Large allowlisted read (`conversations.bootstrap`) is compressed for 5.103, plain control for 5.102.
      const bootModern = await modern.request('conversations.bootstrap', { params: { burrow: 'burrow-hq' } });
      const bootLegacy = await legacy.request('conversations.bootstrap', { params: { burrow: 'burrow-hq' } });
      expect(bootModern.type).toBe('controlDeflate');
      expect(bootLegacy.type).toBe('control');
      expect(bootModern.wireBytes).toBeLessThan(bootLegacy.wireBytes);

      // Non-allowlisted / sensitive read (`vault.list`, `me.get`) is NEVER compressed even on 5.103.
      const meModern = await modern.request('me.get', {});
      const vaultModern = await modern.request('vault.list', { params: { burrow: 'burrow-hq' } });
      expect(meModern.type).toBe('control');
      expect(vaultModern.type).toBe('control');
    } finally {
      await modern.close();
      await legacy.close();
    }
  });

  it('serves conditional ETag 304 notModified on unchanged reads and invalidates immediately after a commit', async () => {
    const mara = await m.enroll(IDS.mara);
    const modern = await openSpySession({
      minor: SESSION_PROTOCOL.minor,
      capabilities: [CAPABILITIES.events, CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
      identity: mara,
    });
    const legacy = await openSpySession({
      minor: 102,
      capabilities: [CAPABILITIES.events],
      identity: mara,
    });
    try {
      const first = await modern.request('home.shell', { params: { burrow: 'burrow-hq' } });
      const firstMsg = first.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(firstMsg.etag).toBeTruthy();
      expect(firstMsg.notModified).toBeUndefined();
      expect((firstMsg.output as { summary?: unknown }).summary).toBeDefined();

      // Re-requesting with the matching ETag returns a tiny notModified reply.
      const second = await modern.request('home.shell', { params: { burrow: 'burrow-hq' } }, firstMsg.etag);
      const secondMsg = second.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(secondMsg.notModified).toBe(true);
      expect(secondMsg.etag).toBe(firstMsg.etag);
      expect(secondMsg.output).toBeNull();
      expect(second.wireBytes).toBeLessThan(120);

      // After a commit changes conversation state, the old ETag no longer returns 304 for bootstrap.
      const boot1 = await modern.request('conversations.bootstrap', { params: { burrow: 'burrow-hq' } });
      const boot1Msg = boot1.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(boot1Msg.etag).toBeTruthy();

      await m.t.services.pipeline.commit(
        sendMessage,
        { conversationId: IDS.dmDusty, text: 'advancing bus revision for etag test' },
        { burrowId: m.t.burrowId, actorId: IDS.mara },
      );

      const boot2 = await modern.request(
        'conversations.bootstrap',
        { params: { burrow: 'burrow-hq' } },
        boot1Msg.etag,
      );
      const boot2Msg = boot2.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(boot2Msg.notModified).toBeUndefined();
      expect(boot2Msg.output).not.toBeNull();

      // Legacy 5.102 clients never receive ETag or notModified fields.
      const legacyBoot = await legacy.request('conversations.bootstrap', { params: { burrow: 'burrow-hq' } });
      const legacyMsg = legacyBoot.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(legacyMsg.etag).toBeUndefined();
      expect(legacyMsg.notModified).toBeUndefined();
    } finally {
      await modern.close();
      await legacy.close();
    }
  });

  it('compresses JSON export streams only when the client opts in via acceptEncoding', async () => {
    const mara = await m.enroll(IDS.mara);
    const client = new TestSessionClient(m.runtime, mara);
    try {
      await client.hello({
        capabilities: [
          CAPABILITIES.events,
          CAPABILITIES.export,
          CAPABILITIES.wireDeflateRaw,
          CAPABILITIES.rpcEtag,
        ],
      });
      const raw = await client.open({
        kind: 'export',
        op: 'conversations.bootstrap',
        input: { params: { burrow: 'burrow-hq' } },
      });
      expect(raw.answer.t).toBe('opened');
      const rawMeta = raw.answer.t === 'opened' && raw.answer.meta.kind === 'export' ? raw.answer.meta : null;
      expect(rawMeta?.encoding).toBeUndefined();
      const { bytes: rawBytes } = await client.readStream(raw.stream);

      const compressed = await client.open({
        kind: 'export',
        op: 'conversations.bootstrap',
        input: { params: { burrow: 'burrow-hq' } },
        acceptEncoding: 'deflate-raw',
      });
      expect(compressed.answer.t).toBe('opened');
      const compMeta =
        compressed.answer.t === 'opened' && compressed.answer.meta.kind === 'export'
          ? compressed.answer.meta
          : null;
      expect(compMeta?.encoding).toBe('deflate-raw');
      expect(compMeta?.rawSize).toBe(rawBytes.length);
      const { bytes: compBytes } = await client.readStream(compressed.stream);
      expect(compBytes.length).toBeLessThan(rawBytes.length);
      const inflated = inflateRawLimited(compBytes, 4 * 1024 * 1024);
      const rawObj = JSON.parse(Buffer.from(rawBytes).toString('utf8')) as Record<string, unknown>;
      const compObj = JSON.parse(Buffer.from(inflated).toString('utf8')) as Record<string, unknown>;
      delete rawObj.serverTime;
      delete compObj.serverTime;
      expect(compObj).toEqual(rawObj);
    } finally {
      client.close();
      await client.closed;
    }
  });

  it('synchronously erases matching events from the in-memory session event ring so resuming clients never see them', async () => {
    const mara = await m.enroll(IDS.mara);
    const c1 = new TestSessionClient(m.runtime, mara);
    try {
      await c1.hello();
      c1.send({ t: 'subscribe', sub: 's1', topics: [topics.conversation(IDS.dmDusty)] });
      const sub1 = await c1.waitFor((x) => x.t === 'subscribed' && x.sub === 's1');
      expect(sub1.t).toBe('subscribed');
      const cursorBefore = sub1.t === 'subscribed' ? sub1.cursor : '';
      c1.close();
      await c1.closed;

      // Publish a conversation message carrying sensitive words, then erase it synchronously via the bus.
      m.t.services.bus.publish({
        topic: topics.conversation(IDS.dmDusty),
        event: {
          type: 'message.created',
          message: {
            id: 'msg_gdpr_test_1',
            burrowId: m.t.burrowId,
            conversationId: IDS.dmDusty,
            authorId: IDS.mara,
            text: 'GDPR_SECRET_TOKEN_XYZ_987',
            createdAt: new Date().toISOString(),
            editedAt: null,
            deletedAt: null,
            threadRootId: null,
            replyCount: 0,
            lastReplyAt: null,
            threadParticipantIds: [],
            reactions: [],
            attachments: [],
            mentions: [],
            pinned: false,
            card: null,
          },
        } as never,
        eventId: 'evt_gdpr_test_1',
        at: new Date().toISOString(),
      });

      m.t.services.bus.erase({
        burrowId: m.t.burrowId,
        rooms: [IDS.dmDusty],
        messageIds: ['msg_gdpr_test_1'],
      });

      // A reconnecting client resuming from `cursorBefore` must never see the erased event.
      const c2 = new TestSessionClient(m.runtime, mara);
      try {
        await c2.hello();
        c2.send({
          t: 'subscribe',
          sub: 's2',
          topics: [topics.conversation(IDS.dmDusty)],
          after: cursorBefore,
        });
        const sub2 = await c2.waitFor((x) => x.t === 'subscribed' && x.sub === 's2');
        expect(sub2.t).toBe('subscribed');
        const leaked = c2.received.some((msg) => JSON.stringify(msg).includes('GDPR_SECRET_TOKEN_XYZ_987'));
        expect(leaked).toBe(false);
      } finally {
        c2.close();
        await c2.closed;
      }
    } finally {
      c1.close();
    }
  });

  it('paginates notifications.inbox with limit and before while keeping total counts accurate', async () => {
    const now = Date.now();
    await m.t.services.db.insert(notifications).values(
      Array.from({ length: 5 }, (_, i) => ({
        id: `ntf_page_test_${i}`,
        burrowId: m.t.burrowId,
        principalId: IDS.mara,
        kind: 'mention' as const,
        actorId: IDS.dusty,
        where: 'Chat',
        text: `Paginated inbox item ${i}`,
        link: { type: 'chat' as const, id: IDS.dmDusty },
        createdAt: new Date(now - i * 60_000),
        readAt: null,
      })),
    );
    const mara = await m.enroll(IDS.mara);
    const client = new TestSessionClient(m.runtime, mara);
    try {
      await client.hello({
        capabilities: [
          CAPABILITIES.events,
          CAPABILITIES.export,
          CAPABILITIES.wireDeflateRaw,
          CAPABILITIES.rpcEtag,
        ],
      });
      const page1Res = await client.request('notifications.inbox', {
        params: { burrow: 'burrow-hq' },
        query: { filter: 'all', limit: 2 },
      });
      expect(page1Res.t).toBe('result');
      const p1 = (page1Res as Extract<ApplianceMessage, { t: 'result' }>).output as {
        sections: { items: { id: string }[] }[];
        counts: { all: number };
        next: string | null;
      };
      const ids1 = p1.sections.flatMap((s) => s.items.map((x) => x.id));
      expect(ids1).toHaveLength(2);
      expect(p1.counts.all).toBeGreaterThanOrEqual(5);
      expect(p1.next).toBeTruthy();

      const page2Res = await client.request('notifications.inbox', {
        params: { burrow: 'burrow-hq' },
        query: { filter: 'all', limit: 2, before: p1.next },
      });
      const p2 = (page2Res as Extract<ApplianceMessage, { t: 'result' }>).output as {
        sections: { items: { id: string }[] }[];
      };
      const ids2 = p2.sections.flatMap((s) => s.items.map((x) => x.id));
      expect(ids2).toHaveLength(2);
      expect(ids2.some((id) => ids1.includes(id))).toBe(false);

      // Filtered pagination must filter in SQL (not after LIMIT) so older matching rows are still returned.
      await m.t.services.db.insert(notifications).values([
        {
          id: 'ntf_filter_old_needs_you',
          burrowId: m.t.burrowId,
          principalId: IDS.mara,
          kind: 'needs_you',
          actorId: IDS.dusty,
          where: 'Chat',
          text: 'Older needs_you item behind newer agent updates',
          link: { type: 'chat' as const, id: IDS.dmDusty },
          createdAt: new Date(now - 60 * 60_000),
          readAt: null,
        },
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `ntf_filter_new_agent_${i}`,
          burrowId: m.t.burrowId,
          principalId: IDS.mara,
          kind: 'agent_update' as const,
          actorId: IDS.dusty,
          where: 'Chat',
          text: `Newer agent update ${i}`,
          link: { type: 'chat' as const, id: IDS.dmDusty },
          createdAt: new Date(now + (i + 1) * 60_000),
          readAt: null,
        })),
      ]);
      const filteredRes = await client.request('notifications.inbox', {
        params: { burrow: 'burrow-hq' },
        query: { filter: 'needs_you', limit: 2 },
      });
      const filtered = (filteredRes as Extract<ApplianceMessage, { t: 'result' }>).output as {
        sections: { kind: string; items: { id: string }[] }[];
        counts: { all: number; needs_you: number; agents: number };
      };
      const needsIds = filtered.sections.flatMap((s) => s.items.map((x) => x.id));
      expect(needsIds).toContain('ntf_filter_old_needs_you');
      expect(filtered.counts.agents).toBeGreaterThanOrEqual(4);
      expect(filtered.counts.needs_you).toBeGreaterThanOrEqual(1);
    } finally {
      client.close();
      await client.closed;
    }
  });

  it('keeps compression, memoization, and ETag allowlists strictly limited to real non-secret read ops', () => {
    const allowlist = createOperationAllowlist();
    for (const [label, set] of [
      ['COMPRESSIBLE_READ_OPS', COMPRESSIBLE_READ_OPS],
      ['MEMOIZED_READ_OPS', MEMOIZED_READ_OPS],
      ['ETAG_ONLY_READ_OPS', ETAG_ONLY_READ_OPS],
    ] as const) {
      for (const op of set) {
        const spec = allowlist.get(op);
        expect(spec, `${label} contains unknown op ${op}`).toBeDefined();
        expect(spec?.secret, `${label} must never include secret op ${op}`).toBe(false);
        expect(spec?.mutating, `${label} must never include mutating op ${op}`).toBe(false);
      }
    }
    for (const op of COMPRESSIBLE_READ_OPS) {
      expect(op.startsWith('finance.'), `Finance op ${op} must not be compressed`).toBe(false);
    }
    // Enriched private views (Vault audit details and decrypted approval connection args) are never compressed.
    for (const excluded of [
      'audit.list',
      'approvals.list',
      'approvals.get',
      'work.needsYou',
      'notifications.inbox',
    ]) {
      expect(COMPRESSIBLE_READ_OPS.has(excluded), `${excluded} must not be compressed`).toBe(false);
    }
    for (const excludedEvent of [
      'audit.appended',
      'approval.updated',
      'message.created',
      'message.updated',
    ]) {
      expect(COMPRESSIBLE_EVENT_TYPES.has(excludedEvent), `${excludedEvent} must not be compressed`).toBe(
        false,
      );
    }
  });

  it('omits next on unpaginated notifications.inbox and bumps bus revision on zero-frame commits', async () => {
    const mara = await m.enroll(IDS.mara);
    const client = new TestSessionClient(m.runtime, mara);
    try {
      await client.hello({
        capabilities: [CAPABILITIES.events, CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
      });
      const unpaginated = await client.request('notifications.inbox', {
        params: { burrow: 'burrow-hq' },
        query: {},
      });
      expect(unpaginated.t).toBe('result');
      const body = (unpaginated as Extract<ApplianceMessage, { t: 'result' }>).output as {
        next?: string | null;
      };
      expect('next' in body).toBe(false);

      // A committed transaction that emits zero synchronous bus frames must still advance bus.globalRevision()
      // so ReadMemoCache never serves stale responses.
      const revBefore = m.t.services.bus.globalRevision();
      await m.t.services.pipeline.transactAccount(async () => 'noop');
      expect(m.t.services.bus.globalRevision()).toBeGreaterThan(revBefore);
    } finally {
      client.close();
      await client.closed;
    }
  });

  it('clears stale home.changed summary when a newer coalesced frame omits summary', async () => {
    const mara = await m.enroll(IDS.mara);
    const client = new TestSessionClient(m.runtime, mara);
    try {
      await client.hello({
        capabilities: [CAPABILITIES.events, CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
      });
      client.send({
        t: 'subscribe',
        sub: 's_summary',
        topics: [topics.me(IDS.mara), topics.conversation(IDS.dmDusty)],
      });
      await client.waitFor((x) => x.t === 'subscribed' && x.sub === 's_summary');

      // Leading frame sends immediately.
      m.t.services.bus.publish({
        topic: topics.me(IDS.mara),
        event: { type: 'home.changed', parts: ['working'] },
        eventId: null,
        at: new Date().toISOString(),
      });
      // First coalesced frame carries a summary; second coalesced frame omits summary (must supersede it).
      m.t.services.bus.publish({
        topic: topics.me(IDS.mara),
        event: {
          type: 'home.changed',
          parts: ['needsYou'],
          summary: { needsYou: 1, working: 0, problems: 0 },
        },
        eventId: null,
        at: new Date().toISOString(),
      });
      m.t.services.bus.publish({
        topic: topics.me(IDS.mara),
        event: { type: 'home.changed', parts: ['things'] },
        eventId: null,
        at: new Date().toISOString(),
      });
      // Flush via a lasting event on another topic.
      m.t.services.bus.publish({
        topic: topics.conversation(IDS.dmDusty),
        event: { type: 'conversation.unread', conversationId: IDS.dmDusty, unread: 1, mentions: 0 },
        eventId: null,
        at: new Date().toISOString(),
      });
      await client.waitFor((x) => x.t === 'event' && !x.ephemeral && x.event.type === 'conversation.unread');
      const homeEvents = client.received.filter(
        (x): x is Extract<ApplianceMessage, { t: 'event'; ephemeral: false }> =>
          x.t === 'event' && !x.ephemeral && x.event.type === 'home.changed',
      );
      expect(homeEvents).toHaveLength(2);
      const coalesced = homeEvents[1]?.event as unknown as { parts: string[]; summary?: unknown };
      expect(coalesced.parts).toEqual(expect.arrayContaining(['needsYou', 'things']));
      expect(coalesced.summary).toBeUndefined();
    } finally {
      client.close();
      await client.closed;
    }
  });

  it('erases an in-flight event even if global traffic already evicted it from the ring', async () => {
    const mara = await m.enroll(IDS.mara);
    const { SessionEventLog } = await import('./events');
    const tinyLog = new SessionEventLog(m.t.services, { maxAgeMs: 60_000, maxCount: 2 });
    await tinyLog.start();
    const received: unknown[] = [];
    const sub = await tinyLog.subscribe(
      {
        accountId: mara.accountId,
        generation: 1,
        protocolMinor: SESSION_PROTOCOL.minor,
        send: (e) => received.push(e.event),
        overflow: () => {},
      },
      { id: 's_evict_erase', topics: [topics.conversation(IDS.dmDusty)], after: null },
    );
    try {
      // Publish target message, immediately evict it from the 2-slot ring with noise on another topic,
      // and synchronously erase before queued microtask delivery finishes.
      m.t.services.bus.publish({
        topic: topics.conversation(IDS.dmDusty),
        event: {
          type: 'message.created',
          message: {
            id: 'msg_evicted_before_erase',
            burrowId: m.t.burrowId,
            conversationId: IDS.dmDusty,
            authorId: IDS.mara,
            text: 'sensitive erased text',
            createdAt: new Date().toISOString(),
            editedAt: null,
            deletedAt: null,
            threadRootId: null,
            replyCount: 0,
            lastReplyAt: null,
            threadParticipantIds: [],
            reactions: [],
            attachments: [],
            mentions: [],
            pinned: false,
            card: null,
          },
        } as never,
        eventId: 'evt_evict_1',
        at: new Date().toISOString(),
      });
      for (let i = 0; i < 4; i++) {
        m.t.services.bus.publish({
          topic: topics.burrow(m.t.burrowId),
          event: { type: 'home.changed', parts: ['working'] },
          eventId: null,
          at: new Date().toISOString(),
        });
      }
      m.t.services.bus.erase({
        burrowId: m.t.burrowId,
        rooms: [IDS.dmDusty],
        messageIds: ['msg_evicted_before_erase'],
      });
      await tinyLog.flushed();
      expect(
        received.some(
          (e) =>
            (e as { type?: string; message?: { id?: string } }).message?.id === 'msg_evicted_before_erase',
        ),
      ).toBe(false);
    } finally {
      sub.close();
      tinyLog.close();
    }
  });

  it('flushes queued coalesced home.changed frames before any later lasting event so cursors never regress', async () => {
    const mara = await m.enroll(IDS.mara);
    const client = new TestSessionClient(m.runtime, mara);
    try {
      await client.hello({
        capabilities: [CAPABILITIES.events, CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
      });
      client.send({
        t: 'subscribe',
        sub: 's_order',
        topics: [topics.me(IDS.mara), topics.conversation(IDS.dmDusty)],
      });
      const sub = await client.waitFor((x) => x.t === 'subscribed' && x.sub === 's_order');
      expect(sub.t).toBe('subscribed');

      // Leading home.changed sends immediately; second enters the 2 s coalesce buffer; a lasting message follows.
      m.t.services.bus.publish({
        topic: topics.me(IDS.mara),
        event: { type: 'home.changed', parts: ['working'] },
        eventId: null,
        at: new Date().toISOString(),
      });
      m.t.services.bus.publish({
        topic: topics.me(IDS.mara),
        event: { type: 'home.changed', parts: ['needsYou'] },
        eventId: null,
        at: new Date().toISOString(),
      });
      m.t.services.bus.publish({
        topic: topics.conversation(IDS.dmDusty),
        event: {
          type: 'message.created',
          message: {
            id: 'msg_order_check',
            burrowId: m.t.burrowId,
            conversationId: IDS.dmDusty,
            authorId: IDS.mara,
            text: 'order check',
            createdAt: new Date().toISOString(),
            editedAt: null,
            deletedAt: null,
            threadRootId: null,
            replyCount: 0,
            lastReplyAt: null,
            threadParticipantIds: [],
            reactions: [],
            attachments: [],
            mentions: [],
            pinned: false,
            card: null,
          },
        } as never,
        eventId: 'evt_order_check',
        at: new Date().toISOString(),
      });
      await client.waitFor((x) => x.t === 'event' && !x.ephemeral && x.event.type === 'message.created');
      const lastingEvents = client.received.filter(
        (x): x is Extract<ApplianceMessage, { t: 'event'; ephemeral: false }> =>
          x.t === 'event' && !x.ephemeral,
      );
      expect(lastingEvents.length).toBeGreaterThanOrEqual(3);
      const seqs = lastingEvents.map((e) => Number(e.cursor.split('.').at(-1)));
      for (let i = 1; i < seqs.length; i++) {
        expect(seqs[i]).toBeGreaterThan(seqs[i - 1] as number);
      }
      expect(lastingEvents.at(-1)?.event.type).toBe('message.created');
    } finally {
      client.close();
      await client.closed;
    }
  });

  it('switches home.overview cleanly between English and Dutch on cold and warm loads, coalesces concurrent reads, enforces member permissions, and clears caches on erasure', async () => {
    m.runtime.trust.ways = () => TEST_WAYS;
    const mara = await m.enroll(IDS.mara);
    // Ensure a connection needing re-auth exists so English vs Dutch Home overview copy visibly differs.
    const now = m.t.services.clock();
    await m.t.services.db
      .insert(catalogConnections)
      .values({
        id: 'ccn_wire_locale_test',
        catalogId: 'plex',
        burrowId: m.t.burrowId,
        connectedById: IDS.mara,
        label: 'Plex Wire Test',
        handle: 'plex-wire-test',
        transport: 'http',
        signIn: 'token',
        baseUrl: 'https://plex-wire.example.com',
        status: 'needs_reauth',
        glance: { status: 'bad', line: 'Update waiting', reason: 'Update waiting', facts: [] },
        glanceAt: now,
        checkedAt: now,
      } as never)
      .onConflictDoNothing();

    const ownerA = await openSpySession({
      minor: SESSION_PROTOCOL.minor,
      capabilities: [
        CAPABILITIES.events,
        CAPABILITIES.export,
        CAPABILITIES.wireDeflateRaw,
        CAPABILITIES.rpcEtag,
      ],
      identity: mara,
    });
    const ownerB = await openSpySession({
      minor: SESSION_PROTOCOL.minor,
      capabilities: [
        CAPABILITIES.events,
        CAPABILITIES.export,
        CAPABILITIES.wireDeflateRaw,
        CAPABILITIES.rpcEtag,
      ],
      identity: mara,
    });
    const ownerClient = await m.client(mara);
    let memberClient: TestSessionClient | null = null;
    try {
      // 1. Cold & warm English home.overview
      await ownerClient.request('me.updatePreferences', { body: { locale: null } });
      m.runtime.dispatcher.readMemo.clear();
      const dutchSignIn = tServer('nl-NL', 'home.action.signInAgain');
      const enCold = await ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } });
      const enColdMsg = enCold.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(JSON.stringify(enColdMsg.output)).not.toContain(dutchSignIn);
      expect(enColdMsg.etag).toBeTruthy();

      const hitsBeforeEnWarm = m.runtime.dispatcher.readMemo.stats().hits;
      const enWarm = await ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } });
      const enWarmMsg = enWarm.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(m.runtime.dispatcher.readMemo.stats().hits).toBeGreaterThan(hitsBeforeEnWarm);
      expect(enWarmMsg.etag).toBe(enColdMsg.etag);
      expect(enWarmMsg.output).toEqual(enColdMsg.output);

      // 2. Switch owner locale to Dutch: cache invalidates immediately and returns Dutch on cold & warm loads.
      await ownerClient.request('me.updatePreferences', { body: { locale: 'nl-NL' } });
      clearPhraseMemo();
      const nlCold = await ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } });
      const nlColdMsg = nlCold.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(JSON.stringify(nlColdMsg.output)).toContain(dutchSignIn);
      expect(nlColdMsg.etag).not.toBe(enColdMsg.etag);

      const hitsBeforeNlWarm = m.runtime.dispatcher.readMemo.stats().hits;
      const nlWarm = await ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } });
      const nlWarmMsg = nlWarm.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(m.runtime.dispatcher.readMemo.stats().hits).toBeGreaterThan(hitsBeforeNlWarm);
      expect(nlWarmMsg.etag).toBe(nlColdMsg.etag);
      expect(nlWarmMsg.output).toEqual(nlColdMsg.output);

      // Conditional 304 notModified on warm Dutch cache uses spliced notModified response.
      const nl304 = await ownerA.request(
        'home.overview',
        { params: { burrow: 'burrow-hq' } },
        nlWarmMsg.etag,
      );
      const nl304Msg = nl304.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(nl304Msg.notModified).toBe(true);
      expect(nl304Msg.output).toBeNull();
      expect(nl304Msg.etag).toBe(nlWarmMsg.etag);

      // 3. Concurrent identical cache-miss requests coalesce via single-flight with distinct request ids.
      m.runtime.dispatcher.readMemo.clear();
      const before = m.runtime.dispatcher.readMemo.stats();
      const burst = await Promise.all([
        ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } }),
        ownerB.request('home.overview', { params: { burrow: 'burrow-hq' } }),
        ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } }),
        ownerB.request('home.overview', { params: { burrow: 'burrow-hq' } }),
      ]);
      const after = m.runtime.dispatcher.readMemo.stats();
      expect(after.computes - before.computes).toBe(1);
      expect(after.joins - before.joins + (after.hits - before.hits)).toBe(3);
      const ids = new Set(burst.map((f) => (f.message as Extract<ApplianceMessage, { t: 'result' }>).id));
      expect(ids.size).toBe(4);
      const etags = new Set(burst.map((f) => (f.message as Extract<ApplianceMessage, { t: 'result' }>).etag));
      expect(etags.size).toBe(1);

      // 4. Member identity isolation and permissions: member cannot read owner's cached home.overview.
      const invite = (await ownerClient.request('members.invite', { name: 'Sam', access: 'ask' })) as Extract<
        ApplianceMessage,
        { t: 'result' }
      >;
      memberClient = await m.client(testIdentity());
      await memberClient.request('enroll.invite.accept', {
        secret: (invite.output as { secret: string }).secret,
        name: 'Sam',
        endpoint: { label: 'Sam phone', platform: 'web' },
      });
      const memberHome = await memberClient.request('home.overview', { params: { burrow: 'burrow-hq' } });
      expect(memberHome.t).toBe('error');
      if (memberHome.t === 'error') {
        expect(memberHome.code).toBe('unknown_op');
      }

      // On an op both owner and member may call (`channels.list`), responses are strictly identity-isolated
      // and never share cache entries or single-flight computations across principals.
      await m.t.services.db
        .insert(conversations)
        .values({
          id: 'cnv_wire_picked_owner_only',
          burrowId: m.t.burrowId,
          kind: 'channel',
          slug: 'wire-owner-only',
          title: 'Owner Only',
          channelVisibility: 'picked',
        } as never)
        .onConflictDoNothing();
      m.runtime.dispatcher.readMemo.clear();
      const [ownerChannels, memberChannels] = await Promise.all([
        ownerClient.request('channels.list', { params: { burrow: 'burrow-hq' }, query: {} }),
        memberClient.request('channels.list', { params: { burrow: 'burrow-hq' }, query: {} }),
      ]);
      expect(ownerChannels.t).toBe('result');
      expect(memberChannels.t).toBe('result');
      expect(m.runtime.dispatcher.readMemo.stats().computes).toBeGreaterThanOrEqual(2);
      const ownerChanList =
        ownerChannels.t === 'result'
          ? ((ownerChannels.output as { channels?: { id: string }[] }).channels ?? []).map((c) => c.id)
          : [];
      const memberChanList =
        memberChannels.t === 'result'
          ? ((memberChannels.output as { channels?: { id: string }[] }).channels ?? []).map((c) => c.id)
          : [];
      expect(ownerChanList).toContain('cnv_wire_picked_owner_only');
      expect(memberChanList).not.toContain('cnv_wire_picked_owner_only');

      // 5. Erasure synchronously purges both the phrase memo and ReadMemoCache.
      localizePhrase('Restart Erase-Wire-992', 'nl-NL');
      expect(phraseMemoHolds('Erase-Wire-992')).toBe(true);
      expect(m.runtime.dispatcher.readMemo.stats().entries).toBeGreaterThan(0);

      m.t.services.bus.erase({ burrowId: m.t.burrowId, messageIds: ['msg_erase_wire_992'] });
      expect(phraseMemoHolds('Erase-Wire-992')).toBe(false);
      expect(m.runtime.dispatcher.readMemo.stats()).toMatchObject({ entries: 0, bytes: 0 });

      // Switch back to English and confirm English returns cleanly.
      await ownerClient.request('me.updatePreferences', { body: { locale: null } });
      const enAgain = await ownerA.request('home.overview', { params: { burrow: 'burrow-hq' } });
      const enAgainMsg = enAgain.message as Extract<ApplianceMessage, { t: 'result' }>;
      expect(JSON.stringify(enAgainMsg.output)).not.toContain(dutchSignIn);
    } finally {
      memberClient?.close();
      ownerClient.close();
      await ownerA.close();
      await ownerB.close();
    }
  });
});
