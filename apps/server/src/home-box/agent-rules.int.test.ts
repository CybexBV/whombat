/**
 * End-to-end integration tests for Dusty reading and drafting Whombat Home rules & scenes against a locally paired
 * Home box (docs/decisions/home.md HOM-59, HOM-98, HOM-108).
 *
 * Needs Postgres: verifies real pairing over encrypted letters tunnel (`joinTestHomeBoxOverPipe` + `boxes.add`),
 * MCP tool serving (`mcpToolList` / `callTool`), `homebox_draft` card persistence and replacement via the commit
 * pipeline, saving on the Home box ONLY through the owner's own sealed app session (new rules saved switched OFF),
 * recording card decisions (`messages.decideHomeBoxDraft`), and proving the agent cannot save, switch on, delete,
 * apply or forge cards at any layer (MCP, HomeBoxService, raw Noise XX link, commit pipeline, member/outsider turns).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HomeBoxDraftCard, type Message, topics } from '@whombat/core';
import {
  HOME_API,
  homeTunnelTopic,
  type PeerIdString,
  type RuleDetail,
  type SceneRow,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import { RULE_IDS, SCENE_IDS } from '@whombat/home-api/v2/examples';
import { generateIdentity, type Identity } from '@whombat/secure-channel';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import { dispatches, principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { callTool, mcpToolList } from '../mcp/server';
import { loadMessageRow, loadMessages } from '../read/messages';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { agentTokenFor, type TestDispatchOptions } from '../test/tokens';
import { decideHomeBoxDraft } from './drafts';
import {
  type FakeHomeBoxV2Handle,
  joinTestHomeBoxOverPipe,
  openTestAppSessionOverPipe,
  startFakeHomeBoxV2,
  type TestSealedPipe,
} from './testing';
import { createFakeHomeRulesBackend, type FakeHomeRulesBackend } from './testing-rules';

const linksDir = mkdtempSync(join(tmpdir(), 'wb-home-rules-int-'));
let fakeBox: FakeHomeBoxV2Handle;
let backend: FakeHomeRulesBackend;

const m = useManagedRuntime({
  seed: true,
  homeBox: {
    linksDir,
    discover: async () => (fakeBox ? [fakeBox.discovered()] : []),
    link: {
      connectTimeoutMs: 1_000,
      handshakeTimeoutMs: 2_000,
      pingIntervalMs: 5_000,
      pongTimeoutMs: 2_000,
      reconnectBaseMs: 60,
      reconnectMaxMs: 150,
      addWaitMs: 3_000,
    },
  },
});

type Ok = { t: 'result'; output: Record<string, unknown> };

async function openTunnelPipe(
  client: TestSessionClient,
  to: { to: 'letters'; box: string } | { to: 'home_box'; box: PeerIdString },
): Promise<{ pipe: TestSealedPipe; tunnel: TunnelId }> {
  const res = (await client.request('homeBox.call', {
    api: HOME_API,
    lang: 'en',
    call: 'tunnel.open',
    input: to,
  })) as unknown as Ok;
  expect(res).toMatchObject({ t: 'result', output: { ok: true } });
  const tunnel = (res.output.output as { tunnel: TunnelId }).tunnel;
  const topic = homeTunnelTopic(tunnel);
  const subId = `tun_${tunnel.slice(3, 11)}`;

  let closed = false;
  let nextSendSeq = 0;
  const dataListeners = new Set<(b: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const early: Uint8Array[] = [];

  const offMessage = client.onMessage((raw) => {
    const msg = raw as {
      t?: string;
      topic?: string;
      event?: { type?: string; message?: { kind?: string; data?: string; why?: TunnelClosedWhy } };
    };
    if (msg.t !== 'event' || msg.topic !== topic || msg.event?.type !== 'homeBox.message') return;
    const body = msg.event.message;
    if (body?.kind === 'sealed' && typeof body.data === 'string') {
      const bytes = new Uint8Array(Buffer.from(body.data, 'base64'));
      if (dataListeners.size === 0) early.push(bytes);
      else for (const l of dataListeners) l(bytes);
    } else if (body?.kind === 'sealed_closed') {
      if (!closed) {
        closed = true;
        offMessage();
        for (const l of closeListeners) l(body.why ?? 'closed');
      }
    }
  });

  client.send({ t: 'subscribe', sub: subId, topics: [topic] });
  const ack = (await client.waitFor((x) => x.t === 'subscribed' && x.sub === subId)) as {
    t: 'subscribed';
    denied: Array<{ topic: string; reason: string }>;
  };
  expect(ack.denied).toEqual([]);

  const pipe: TestSealedPipe = {
    async send(bytes) {
      if (closed) throw new Error('Pipe closed');
      const seq = nextSendSeq++;
      const data = Buffer.from(bytes).toString('base64');
      const sent = (await client.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'tunnel.send',
        input: { tunnel, seq, data },
      })) as unknown as Ok;
      expect(sent).toMatchObject({ t: 'result', output: { ok: true, output: { sent: true } } });
    },
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of early.splice(0)) listener(chunk);
      return () => dataListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      offMessage();
      client.send({ t: 'unsubscribe', sub: subId });
      await client
        .request('homeBox.call', {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.close',
          input: { tunnel },
        })
        .catch(() => {});
    },
  };
  return { pipe, tunnel };
}

async function createTurn(
  options: TestDispatchOptions & { askedById?: string; capped?: boolean } = {},
): Promise<{ auth: AgentAuth; dispatchId: string }> {
  const { askedById, capped, ...rest } = options;
  const tok = await agentTokenFor(m.t.services, TEST_BURROW_ID, IDS.dusty, IDS.dmDusty, rest);
  if (askedById || capped) {
    await m.t.services.db
      .update(dispatches)
      .set({ ...(askedById ? { askedById } : {}), ...(capped ? { capped } : {}) })
      .where(eq(dispatches.id, tok.dispatchId));
  }
  return {
    dispatchId: tok.dispatchId,
    auth: { agentId: IDS.dusty, burrowId: TEST_BURROW_ID, dispatchId: tok.dispatchId },
  };
}

async function readCard(
  messageId: string,
  viewerId: string = IDS.mara,
): Promise<{ message: Message; card: HomeBoxDraftCard }> {
  const row = await loadMessageRow(m.t.services.db, messageId);
  if (!row) throw new Error(`Missing message ${messageId}`);
  const [loaded] = await loadMessages(m.t.services.db, [row], viewerId);
  if (loaded?.card?.kind !== 'homebox_draft') {
    throw new Error(`Expected homebox_draft card on ${messageId}, got ${loaded?.card?.kind ?? 'null'}`);
  }
  return { message: loaded, card: loaded.card };
}

describe('Dusty drafts Whombat Home rules & scenes end-to-end against a locally paired box', () => {
  let owner: TestSessionClient;
  let member: TestSessionClient;
  let memberPrincipalId: string;
  let maraAppId: Identity;
  let whombatKey: PeerIdString;

  beforeAll(async () => {
    backend = createFakeHomeRulesBackend();
    fakeBox = await startFakeHomeBoxV2({
      initialLetters: 'KXQMTR',
      onLinkAsk: (frame, link) => backend.onLinkAsk(frame, link),
      onAppCall: (frame, sess) => backend.onAppCall(frame, sess),
    });
    m.runtime.trust.ways = () => TEST_WAYS;

    const ownerId = await m.enroll(IDS.mara);
    owner = await m.client(ownerId);
    maraAppId = await generateIdentity();
    whombatKey = m.appliance.peerId as PeerIdString;

    // Also invite a member on Whombat to verify member isolation.
    const invite = (await owner.request('members.invite', { name: 'Teo', access: 'talk' })) as unknown as Ok;
    member = await m.client(testIdentity());
    const joined = (await member.request('enroll.invite.accept', {
      secret: (invite.output as { secret: string }).secret,
      name: 'Teo',
      endpoint: { label: 'Teo browser', platform: 'web' },
    })) as unknown as Ok;
    const [row] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, joined.output.accountId as string));
    memberPrincipalId = row?.id as string;
  });

  afterAll(async () => {
    await m.runtime.homeBox.close();
    await fakeBox?.close();
    rmSync(linksDir, { recursive: true, force: true });
  });

  it('hides Home tools before pairing, then pairs locally and exposes read + draft tools', async () => {
    const before = await createTurn();
    const toolsBefore = (await mcpToolList(m.t.services, IDS.dusty, before.dispatchId)).map((t) => t.name);
    expect(toolsBefore).not.toContain('homebox_read');
    expect(toolsBefore).not.toContain('homebox_draft_rule');
    expect(toolsBefore).not.toContain('homebox_draft_scene');

    // Pair/claim the local Home box through real letters tunnel + CPace + boxes.add.
    const found = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'join.find',
      input: {},
    })) as unknown as Ok;
    const waiting = (found.output.output as { waiting: Array<{ box: string }> }).waiting;
    expect(waiting).toHaveLength(1);
    const boxHandle = waiting[0]?.box as string;

    const { pipe: lettersPipe } = await openTunnelPipe(owner, { to: 'letters', box: boxHandle });
    const claim = await joinTestHomeBoxOverPipe({
      pipe: lettersPipe,
      appIdentity: maraAppId,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
      link: { key: whombatKey, device: 'Burrow HQ' },
    });
    expect(claim.ok).toBe(true);
    await lettersPipe.close();

    const added = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: boxHandle } },
    })) as unknown as Ok;
    expect(added).toMatchObject({ t: 'result', output: { ok: true, output: { state: 'linked' } } });
    expect(fakeBox.isLinkConnected(whombatKey)).toBe(true);

    // Now MCP serves ONLY the three Home read/draft tools — never save, switch, delete, apply or control.
    const after = await createTurn();
    const toolsAfter = (await mcpToolList(m.t.services, IDS.dusty, after.dispatchId)).map((t) => t.name);
    expect(toolsAfter).toEqual(
      expect.arrayContaining(['homebox_read', 'homebox_draft_rule', 'homebox_draft_scene']),
    );
    expect(toolsAfter.filter((n) => n.startsWith('homebox_'))).toEqual([
      'homebox_read',
      'homebox_draft_rule',
      'homebox_draft_scene',
    ]);
  });

  it('reads rules, rule detail, runs, scenes and devices from the paired Home box', async () => {
    const { auth } = await createTurn();

    const rulesRes = await callTool(m.t.services, auth, 'homebox_read', { what: 'rules' });
    expect(rulesRes.isError).not.toBe(true);
    const rulesOut = rulesRes.structuredContent as {
      box: string;
      boxName: string;
      data: { rules: Array<{ rule: string; name: string }> };
      guide?: string;
    };
    expect(rulesOut.box).toBe(fakeBox.peerId);
    expect(rulesOut.boxName).toBe('Linden Lane');
    expect(rulesOut.data.rules.map((r) => r.rule)).toContain(RULE_IDS.livingSun);
    expect(rulesOut.guide).toContain('only read and draft');

    const detailRes = await callTool(m.t.services, auth, 'homebox_read', {
      what: 'rule',
      rule: RULE_IDS.livingSun,
    });
    expect(detailRes.isError).not.toBe(true);
    expect((detailRes.structuredContent as { data: { name: string } }).data.name).toBe('Afternoon sun');

    const runsRes = await callTool(m.t.services, auth, 'homebox_read', {
      what: 'rule_runs',
      rule: RULE_IDS.livingSun,
    });
    expect(runsRes.isError).not.toBe(true);

    const scenesRes = await callTool(m.t.services, auth, 'homebox_read', { what: 'scenes' });
    expect(scenesRes.isError).not.toBe(true);
    expect(
      (scenesRes.structuredContent as { data: { scenes: Array<{ scene: string }> } }).data.scenes.map(
        (s) => s.scene,
      ),
    ).toContain(SCENE_IDS.kitchenDinner);

    const overviewRes = await callTool(m.t.services, auth, 'homebox_read', { what: 'overview' });
    expect(overviewRes.isError).not.toBe(true);
    const deviceRes = await callTool(m.t.services, auth, 'homebox_read', {
      what: 'device',
      device: 'living-room-blind-left',
    });
    expect(deviceRes.isError).not.toBe(true);
  });

  it('drafts a new rule as a card with the Home box sentence; nothing saves until the person saves it (switched off)', async () => {
    const rootRes = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.dmDusty, text: 'Turn the hall light on at sunset and off at 23:00.' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(rootRes.status).toBe('ok');
    const rootId = (rootRes as { status: 'ok'; result: { id: string } }).result.id;

    const { auth } = await createTurn({ threadRootId: rootId });
    const countBefore = backend.rules.size;

    const drafted = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      name: 'Hall light at sunset',
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 0 }],
        onlyIf: [],
        do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true }],
        until: {
          when: { on: 'time', at: '23:00' },
          do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: false }],
        },
      },
      takesOver: ['automation.hall_sunset_light'],
      message: 'Here’s the hall light automation.',
    });
    expect(drafted.isError).not.toBe(true);
    const out = drafted.structuredContent as {
      status: string;
      draftId: string;
      ruleId: string | null;
      messageId: string;
      says: string;
      willBe: string;
      problems: string[];
    };
    expect(out.status).toBe('ok');
    expect(out.problems).toEqual([]);
    expect(out.ruleId).toBeNull();
    expect(out.willBe).toBe('off');
    expect(out.says).toContain('Hall light at sunset');

    // Critical: drafting MUST NOT save the rule on the Home box.
    expect(backend.rules.size).toBe(countBefore);
    expect(backend.ruleDrafts.has(out.draftId)).toBe(true);

    // Card in the thread shows the Home box's plain sentence, waiting for the person's yes.
    const { message, card } = await readCard(out.messageId);
    expect(message.threadRootId).toBe(rootId);
    expect(message.text).toBe('Here’s the hall light automation.');
    expect(card).toMatchObject({
      kind: 'homebox_draft',
      draftKind: 'rule',
      box: fakeBox.peerId,
      boxName: 'Linden Lane',
      draftId: out.draftId,
      targetId: null,
      name: 'Hall light at sunset',
      says: out.says,
      before: null,
      willBe: 'off',
      rooms: ['hall'],
      sets: ['hall-ceiling.on'],
      takesOver: [{ entity: 'automation.hall_sunset_light', name: 'hall sunset light' }],
      state: 'waiting',
      savedId: null,
      savedOn: null,
    });

    // A member on Whombat cannot see the owner's Home draft card.
    const row = await loadMessageRow(m.t.services.db, out.messageId);
    if (!row) throw new Error('Expected saved draft message row');
    const [asMember] = await loadMessages(m.t.services.db, [row], memberPrincipalId);
    expect(asMember?.card).toBeNull();

    // Now the owner opens their own sealed app session to the Home box and saves the draft.
    const { pipe } = await openTunnelPipe(owner, { to: 'home_box', box: fakeBox.peerId });
    const appSess = await openTestAppSessionOverPipe({ box: fakeBox.peerId, pipe, identity: maraAppId });
    const savedRule = (await appSess.call('rules.save', { draft: card.draftId })) as RuleDetail;
    // New rule MUST be saved switched OFF!
    expect(savedRule.on).toBe(false);
    expect(savedRule.name).toBe('Hall light at sunset');
    expect(backend.rules.get(savedRule.rule)?.on).toBe(false);
    await appSess.close();
    await pipe.close();

    // Owner records the saved state on the Chat card through `messages.decideHomeBoxDraft`.
    const decided = (await owner.request('messages.decideHomeBoxDraft', {
      params: { burrow: 'burrow-hq', messageId: out.messageId },
      body: { decision: 'saved', savedId: savedRule.rule, on: savedRule.on },
    })) as unknown as Ok;
    expect(decided.t).toBe('result');
    const updatedCard = (decided.output.message as Message).card as HomeBoxDraftCard;
    expect(updatedCard.state).toBe('saved');
    expect(updatedCard.savedId).toBe(savedRule.rule);
    expect(updatedCard.savedOn).toBe(false);
    expect(updatedCard.decidedById).toBe(IDS.mara);
  });

  it('drafts a changed rule with Before sentence, replaces earlier waiting drafts, and supports Not now', async () => {
    const { auth } = await createTurn();

    const first = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      rule: RULE_IDS.livingSun,
      name: 'Afternoon sun',
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 210 } }],
        onlyIf: [],
        do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 70 }],
        until: null,
      },
      takesOver: ['automation.living_room_blinds_afternoon_sun'],
    });
    const firstOut = first.structuredContent as { messageId: string; draftId: string; willBe: string };
    const firstCard = (await readCard(firstOut.messageId)).card;
    expect(firstCard.targetId).toBe(RULE_IDS.livingSun);
    expect(firstCard.before).toEqual({
      name: 'Afternoon sun',
      says: backend.rules.get(RULE_IDS.livingSun)?.says,
    });
    // Existing rule is on, so a change keeps its switch.
    expect(firstCard.willBe).toBe('on');

    // Drafting a second revision for the same rule marks the first card as `replaced`.
    const second = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      rule: RULE_IDS.livingSun,
      name: 'Afternoon sun',
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 215 } }],
        onlyIf: [],
        do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 75 }],
        until: null,
      },
      takesOver: ['automation.living_room_blinds_afternoon_sun'],
    });
    const secondOut = second.structuredContent as { messageId: string; draftId: string };
    expect((await readCard(firstOut.messageId)).card.state).toBe('replaced');
    expect((await readCard(secondOut.messageId)).card.state).toBe('waiting');

    // Choosing Not now marks the second card declined and leaves the Home box rule unchanged.
    const declined = (await owner.request('messages.decideHomeBoxDraft', {
      params: { burrow: 'burrow-hq', messageId: secondOut.messageId },
      body: { decision: 'declined' },
    })) as unknown as Ok;
    expect(((declined.output.message as Message).card as HomeBoxDraftCard).state).toBe('declined');
    expect(backend.rules.get(RULE_IDS.livingSun)?.says).toBe(firstCard.before?.says);
  });

  it('drafts a scene and returns problems without posting a card on invalid/out-of-range drafts', async () => {
    const { auth } = await createTurn();

    // Out-of-range value returns a problem with no card posted.
    const badRange = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      name: 'Too far closed',
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '12:00' }],
        onlyIf: [],
        do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 150 }],
        until: null,
      },
    });
    expect(badRange.structuredContent).toMatchObject({
      status: 'ok',
      draftId: null,
      messageId: null,
    });
    expect((badRange.structuredContent as { problems: string[] }).problems[0]).toContain('out of range');

    // Read-only sensor value returns a problem with no card posted.
    const readOnly = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      name: 'Set temperature sensor',
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '12:00' }],
        onlyIf: [],
        do: [{ do: 'set', device: 'kitchen-thermostat', control: 'temperature', value: 21 }],
        until: null,
      },
    });
    expect((readOnly.structuredContent as { messageId: string | null }).messageId).toBeNull();
    expect((readOnly.structuredContent as { problems: string[] }).problems[0]).toContain('can’t be set');

    // Valid scene draft posts a card, then person saves it via sealed app session.
    const sceneDraft = await callTool(m.t.services, auth, 'homebox_draft_scene', {
      name: 'Evening',
      room: 'kitchen',
      sets: [
        { device: 'kitchen-ceiling', control: 'on', value: false },
        { device: 'kitchen-island', control: 'brightness', value: 35 },
      ],
    });
    const sceneOut = sceneDraft.structuredContent as { draftId: string; messageId: string; says: string };
    expect(sceneOut.draftId).toMatch(/^hd_/);
    const { card } = await readCard(sceneOut.messageId);
    expect(card).toMatchObject({
      draftKind: 'scene',
      name: 'Evening',
      willBe: null,
      rooms: ['kitchen'],
      sets: ['kitchen-ceiling.on', 'kitchen-island.brightness'],
    });

    const { pipe } = await openTunnelPipe(owner, { to: 'home_box', box: fakeBox.peerId });
    const appSess = await openTestAppSessionOverPipe({ box: fakeBox.peerId, pipe, identity: maraAppId });
    const savedScene = (await appSess.call('scenes.save', { draft: card.draftId })) as SceneRow;
    expect(backend.scenes.has(savedScene.scene)).toBe(true);
    await appSess.close();
    await pipe.close();
  });

  it('proves the agent cannot save, switch on, delete, apply, forge cards, or decide a draft at any layer', async () => {
    const { auth } = await createTurn();

    // Draft a rule first so there is a real waiting draft id on the Home box.
    const drafted = await callTool(m.t.services, auth, 'homebox_draft_rule', {
      name: 'Never auto-saved',
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '07:00' }],
        onlyIf: [],
        do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true }],
        until: null,
      },
    });
    const { draftId, messageId } = drafted.structuredContent as { draftId: string; messageId: string };
    const rulesCountBefore = backend.rules.size;

    // 1. No MCP tool exists to save or switch on a Home rule.
    for (const forbiddenTool of [
      'homebox_save_rule',
      'homebox_switch_rule',
      'homebox_delete_rule',
      'homebox_apply_scene',
    ]) {
      const res = await callTool(m.t.services, auth, forbiddenTool, { draft: draftId });
      expect(res.isError).toBe(true);
    }

    // 2. HomeBoxService.agentAsk refuses every mutating/applying call before sending a frame.
    const forbiddenCalls = [
      ['rules.save', { draft: draftId }],
      ['rules.switch', { rule: RULE_IDS.livingSun, on: false }],
      ['rules.delete', { rule: RULE_IDS.livingSun }],
      ['scenes.save', { draft: draftId }],
      ['scenes.delete', { scene: SCENE_IDS.kitchenDinner }],
      ['scenes.apply', { scene: SCENE_IDS.kitchenDinner, request: 'req_12345678' }],
      ['control', { device: 'hall-ceiling', control: 'on', value: true, request: 'req_12345678' }],
    ] as const;
    for (const [call, input] of forbiddenCalls) {
      const ans = await m.runtime.homeBox.agentAsk(call, input, 'en');
      expect(ans, call).toMatchObject({ ok: false, error: { code: 'not_allowed' } });
    }

    // 3. Even bypassing agentAsk and sending a raw `{ who: 'agent' }` frame over the live Noise XX link,
    //    the Home box itself refuses `rules.save` and `rules.switch` with `not_allowed`.
    const linksMap = (
      m.runtime.homeBox as unknown as {
        links: Map<PeerIdString, { link: { ask: (frame: unknown) => Promise<unknown> } }>;
      }
    ).links;
    const rawLink = linksMap.get(fakeBox.peerId)?.link;
    if (!rawLink) throw new Error('Expected live Home box link');
    const rawSave = await rawLink.ask({
      asker: { who: 'agent' },
      minor: HOME_API.minor,
      lang: 'en',
      call: 'rules.save',
      input: { draft: draftId },
    });
    expect(rawSave).toMatchObject({ ok: false, error: { code: 'not_allowed' } });
    const rawSwitch = await rawLink.ask({
      asker: { who: 'agent' },
      minor: HOME_API.minor,
      lang: 'en',
      call: 'rules.switch',
      input: { rule: RULE_IDS.livingSun, on: false },
    });
    expect(rawSwitch).toMatchObject({ ok: false, error: { code: 'not_allowed' } });

    // Confirm zero save/switch calls reached the Home box over the link, and the draft was never saved.
    expect(
      backend.calls.filter(
        (c) => c.channel === 'link' && (c.call === 'rules.save' || c.call === 'rules.switch'),
      ),
    ).toEqual([]);
    expect(backend.rules.size).toBe(rulesCountBefore);
    expect(backend.rules.get(RULE_IDS.livingSun)?.on).toBe(true);

    // 4. Agent cannot forge a `homebox_draft` card via `post_card`.
    const forged = await callTool(m.t.services, auth, 'post_card', {
      conversationId: IDS.dmDusty,
      text: 'Forged card',
      card: (await readCard(messageId)).card,
    });
    expect(forged.isError).toBe(true);

    // 5. Agent cannot call `decideHomeBoxDraft` to mark a card saved.
    await expect(
      m.t.services.pipeline.commit(
        decideHomeBoxDraft,
        { messageId, decision: 'saved', savedId: RULE_IDS.livingSun, on: true },
        { burrowId: TEST_BURROW_ID, actorId: IDS.dusty },
      ),
    ).rejects.toThrow(/Only a person/);

    // 6. Member on Whombat cannot decide a Home draft card (hidden from member session ops and rejected in pipeline).
    const memberDecide = (await member.request('messages.decideHomeBoxDraft', {
      params: { burrow: 'burrow-hq', messageId },
      body: { decision: 'declined' },
    })) as { t: string; code?: string };
    expect(memberDecide).toMatchObject({ t: 'error', code: 'unknown_op' });
    await expect(
      m.t.services.pipeline.commit(
        decideHomeBoxDraft,
        { messageId, decision: 'declined' },
        { burrowId: TEST_BURROW_ID, actorId: memberPrincipalId },
      ),
    ).rejects.toThrow(/owner/);

    // 7. Automation step, outsiders' turn, and member-asked turn are never served Home tools and cannot call them.
    const autoTurn = await createTurn({ trigger: 'automation' });
    expect(
      (await mcpToolList(m.t.services, IDS.dusty, autoTurn.dispatchId)).map((t) => t.name),
    ).not.toContain('homebox_draft_rule');
    expect((await callTool(m.t.services, autoTurn.auth, 'homebox_read', { what: 'rules' })).isError).toBe(
      true,
    );

    const outsideTurn = await createTurn({ onBehalfOfAccountId: null });
    expect((await callTool(m.t.services, outsideTurn.auth, 'homebox_read', { what: 'rules' })).isError).toBe(
      true,
    );

    const memberTurn = await createTurn({ askedById: memberPrincipalId });
    expect((await callTool(m.t.services, memberTurn.auth, 'homebox_read', { what: 'rules' })).isError).toBe(
      true,
    );

    // 8. Turning off the `agents` job on the Home box hides the tools immediately.
    const jobsUpdated = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error('timed out waiting for Home box link jobs update'));
      }, 5_000);
      const off = m.t.services.bus.onFrame((f) => {
        const ev = f.event as { type?: string; message?: { kind?: string } };
        if (
          f.topic === topics.me(IDS.mara) &&
          ev.type === 'homeBox.message' &&
          ev.message?.kind === 'links' &&
          !m.runtime.homeBox.hasAgentLink()
        ) {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });
    await fakeBox.setLinkJobs(whombatKey, ['screens']);
    await jobsUpdated;
    const afterJobOff = await createTurn();
    expect(
      (await mcpToolList(m.t.services, IDS.dusty, afterJobOff.dispatchId)).map((t) => t.name),
    ).not.toContain('homebox_read');
    expect((await callTool(m.t.services, afterJobOff.auth, 'homebox_read', { what: 'rules' })).isError).toBe(
      true,
    );
  });
});
