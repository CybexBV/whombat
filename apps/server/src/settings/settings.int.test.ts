/**
 * The assistant's settings tools end to end (docs/decisions/assistant-settings.md) on a managed runtime: find and read
 * through the session dispatcher as the person, a check that looks again without a card, a change at Ask me first that
 * a card asks and the person's yes runs once, as them; Go ahead at once, a change that always asks, one that stays the person's,
 * a change to what the assistant may do, a key the person types on a card, and Just watch. Postgres
 * because a change is a keyed command, a signed event and an approval through the commit pipeline.
 */
import { type AutomationKey, KEY_IDS, keyLabel } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAutomation, setAutomationKeys } from '../automations/commands';
import { decideApproval } from '../commands/approvals';
import { accounts, approvals, automations, burrows, events, grants, messages } from '../db/schema/index';
import { sessionDispatcherOf } from '../managed/dispatcher-ref';
import { useUpdateChannel } from '../managed/update-channel';
import type { DispatchRow } from '../runtime/context';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { waitFor } from '../test/runner';
import { accountOf } from '../test/tokens';
import { useWebSearchNetForTests } from '../web-search/check';
import { webSearchKeyOf } from '../web-search/store';
import { changeSetting } from './command';
import { settingsChangeTool, settingsFindTool, settingsOpenTool, settingsReadTool } from './tools';

const m = useManagedRuntime({ seed: true });
let mine: PersonalSetup;
let accountId: string;

beforeAll(async () => {
  mine = await addPersonalAgent(m.t.services, TEST_BURROW_ID, IDS.mara, { services: null });
  accountId = (await accountOf(m.t.services, IDS.mara)) as string;
});

/** A turn of Mara's assistant in her Chat. */
const ctx = () => ({
  services: m.t.services,
  agentId: mine.agentId,
  burrowId: TEST_BURROW_ID,
  dispatch: {
    id: 'dsp_settings',
    burrowId: TEST_BURROW_ID,
    agentId: mine.agentId,
    onBehalfOfAccountId: accountId,
    conversationId: mine.dmId,
    threadRootId: null,
  } as DispatchRow,
  onBehalfOf: {},
});

async function setTier(tier: 'can' | 'ask' | 'cannot') {
  await m.t.services.db
    .update(grants)
    .set({ tier })
    .where(and(eq(grants.agentId, mine.agentId), eq(grants.keyId, 'settings.change')));
}

async function title(): Promise<string | null> {
  const [row] = await m.t.services.db.select().from(accounts).where(eq(accounts.id, accountId));
  return row?.title ?? null;
}

describe('the assistant’s settings tools', () => {
  it('finds where Wi-Fi only is, and that it always asks; an empty query lists the pages', async () => {
    const out = await settingsFindTool(ctx(), { query: 'wifi only' });
    expect(out.status).toBe('ok');
    const hit = out.status === 'ok' ? out.settings.find((s) => s.op === 'host.cable.set') : null;
    expect(hit).toMatchObject({ access: 'ask', page: 'appliance.network' });
    expect(hit?.where).toContain('Network and access');
    expect(hit?.input).toBeTruthy();
    const all = await settingsFindTool(ctx(), { query: '' });
    expect(all.status === 'ok' && all.pages?.map((p) => p.page)).toContain('appliance.backups');
  });

  it('reads a setting as the person, the Whombat filled in', async () => {
    const out = await settingsReadTool(ctx(), { op: 'burrows.get', input: {} });
    expect(out).toMatchObject({ status: 'ok', op: 'burrows.get', truncated: false });
  });

  it('asks on a card at Ask me first, and the yes runs it once as the person', async () => {
    const out = await settingsChangeTool(ctx(), {
      op: 'me.updateProfile',
      input: { body: { title: 'Head gardener' } },
    });
    expect(out.status).toBe('pending_approval');
    // Nothing changed before the yes.
    expect(await title()).not.toBe('Head gardener');
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, out.status === 'pending_approval' ? out.approvalId : ''));
    expect(approval?.state).toBe('pending');
    expect(approval?.title).toBe('Change your name and title');
    const res = await m.t.services.pipeline.commit(
      decideApproval,
      { number: approval?.number as number, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(res.status).toBe('ok');
    await waitFor(async () => ((await title()) === 'Head gardener' ? true : null), 15_000, 'the change');
  });

  it('checks again at once at Ask me first, with no card', async () => {
    const before = await m.t.services.db.select({ id: approvals.id }).from(approvals);
    const read = await settingsReadTool(ctx(), { op: 'host.recheckAgents', input: {} });
    expect(read).toMatchObject({ status: 'ok', op: 'host.recheckAgents' });
    // Asked for as a change, as an older skill says, it runs all the same.
    const changed = await settingsChangeTool(ctx(), { op: 'host.recheckAgents', input: {} });
    expect(changed).toMatchObject({ status: 'done', op: 'host.recheckAgents' });
    expect(await m.t.services.db.select({ id: approvals.id }).from(approvals)).toHaveLength(before.length);
  });

  it('runs a check said yes to on a card from before checks stopped asking', async () => {
    const [burrow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const asked = await m.t.services.pipeline.commit(
      changeSetting,
      {
        op: 'host.recheckAgents',
        input: { params: { burrow: burrow?.slug } },
        conversationId: mine.dmId,
      },
      { burrowId: TEST_BURROW_ID, actorId: mine.agentId },
    );
    expect(asked.status).toBe('pending_approval');
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, asked.status === 'pending_approval' ? asked.approvalId : ''));
    const res = await m.t.services.pipeline.commit(
      decideApproval,
      { number: approval?.number as number, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(res.status).toBe('ok');
    // The yes ran it once, as for any change it asked about, instead of ending in “isn’t a setting to change”.
    await waitFor(
      async () => {
        const ran = await m.t.services.db
          .select({ payload: events.payload })
          .from(events)
          .where(and(eq(events.type, 'setting.changed'), eq(events.actorId, mine.agentId)));
        return ran.some((e) => JSON.stringify(e.payload).includes('host.recheckAgents')) ? true : null;
      },
      15_000,
      'the check',
    );
  });

  it('goes ahead at once at Go ahead, signing that it did', async () => {
    await setTier('can');
    const out = await settingsChangeTool(ctx(), {
      op: 'me.updateProfile',
      input: { body: { title: 'Gardener' } },
    });
    expect(out).toMatchObject({ status: 'done', op: 'me.updateProfile' });
    expect(await title()).toBe('Gardener');
    const signed = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'setting.changed'), eq(events.actorId, mine.agentId)));
    expect(signed.length).toBeGreaterThanOrEqual(2);
  });

  it('still asks first for a change that always asks', async () => {
    const out = await settingsChangeTool(ctx(), { op: 'host.cable.set', input: { use: 'wifi' } });
    expect(out.status).toBe('pending_approval');
  });

  it('refuses an input the op doesn’t take before asking anyone', async () => {
    const out = await settingsChangeTool(ctx(), { op: 'host.cable.set', input: { use: 'carrier pigeon' } });
    expect(out).toMatchObject({ status: 'failed', reason: 'invalid' });
  });

  it('leaves the person’s own settings to them, and opens the page', async () => {
    const out = await settingsChangeTool(ctx(), { op: 'passkey.remove', input: {} });
    expect(out).toMatchObject({ status: 'failed', reason: 'never' });
    const read = await settingsReadTool(ctx(), { op: 'me.updateProfile', input: {} });
    expect(read).toMatchObject({ status: 'failed', reason: 'wrong_tool' });
    const opened = await settingsOpenTool(ctx(), { page: 'agent.may', text: 'Switch it here.' });
    expect(opened.status).toBe('ok');
    const [card] = await m.t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, opened.status === 'ok' ? opened.messageId : ''));
    expect(JSON.stringify(card?.card)).toContain('settings?tab=agent&part=may');
  });

  it('leaves a connection’s address and access to the person, even at Go ahead', async () => {
    const id = 'con_settings_guard';
    const moved = await settingsChangeTool(ctx(), {
      op: 'connections.update',
      input: { params: { connectionId: id }, body: { fields: { url: 'https://example.com' } } },
    });
    expect(moved).toMatchObject({ status: 'failed', reason: 'never' });
    const lifted = await settingsChangeTool(ctx(), {
      op: 'connections.update',
      input: { params: { connectionId: id }, body: { label: 'Plex', access: 'manage' } },
    });
    expect(lifted).toMatchObject({ status: 'failed', reason: 'never' });
    // Not even a run the tools didn't decide: the dispatcher checks the input too.
    const [account] = await m.t.services.db.select().from(accounts).where(eq(accounts.id, accountId));
    const [burrow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const answer = await sessionDispatcherOf(m.t.services)?.runForAssistant(
      account as NonNullable<typeof account>,
      mine.agentId,
      'connections.update',
      { params: { burrow: burrow?.slug, connectionId: id }, body: { access: 'manage' } },
    );
    expect(answer).toMatchObject({ type: 'error', code: 'forbidden' });
  });

  it('asks before switching a check off, even at Go ahead', async () => {
    const out = await settingsChangeTool(ctx(), {
      op: 'hosts.updateCheck',
      input: { params: { checkId: 'chk_settings_guard' }, body: { enabled: false } },
    });
    expect(out.status).toBe('pending_approval');
  });

  it('finds, reads and switches each Digger switch on and off at Go ahead', async () => {
    for (const [op, field] of [
      ['burrows.setDiggerNewChats', 'diggerNewChats'],
      ['burrows.setDiggerAllTurns', 'diggerAllTurns'],
    ] as const) {
      const found = await settingsFindTool(ctx(), { query: 'digger' });
      const hit = found.status === 'ok' ? found.settings.find((s) => s.op === op) : null;
      expect(hit, op).toMatchObject({ access: 'change', page: 'advanced.ai' });
      expect(hit?.input).toBeTruthy();

      const before = await settingsReadTool(ctx(), { op: 'burrows.get', input: {} });
      expect(before).toMatchObject({ status: 'ok', value: { burrow: { [field]: false } } });

      for (const value of [true, false]) {
        const changed = await settingsChangeTool(ctx(), { op, input: { body: { [field]: value } } });
        expect(changed).toMatchObject({ status: 'done', op, value: { burrow: { [field]: value } } });
      }
    }
  });

  it('keeps Digger off on a Whombat that follows Production, and still lets it be switched off', async () => {
    const follow = (channel: 'development' | 'production') =>
      useUpdateChannel(m.t.services, { updateChannel: async () => ({ v: 1, channel }) });
    follow('production');
    try {
      for (const [op, body] of [
        ['burrows.setDiggerAllTurns', { diggerAllTurns: true }],
        ['burrows.setDiggerNewChats', { diggerNewChats: true }],
      ] as const) {
        const on = await settingsChangeTool(ctx(), { op, input: { body } });
        expect(on.status).toBe('failed');
      }
      const [row] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
      expect(row).toMatchObject({ diggerAllTurns: false, diggerNewChats: false });
      const off = await settingsChangeTool(ctx(), {
        op: 'burrows.setDiggerAllTurns',
        input: { body: { diggerAllTurns: false } },
      });
      expect(off.status).toBe('done');
    } finally {
      follow('development');
    }
  });

  it('asks to change what it may do, naming only the key that moves, and keeps every other key', async () => {
    const held = async () =>
      new Map(
        (
          await m.t.services.db
            .select({ keyId: grants.keyId, tier: grants.tier })
            .from(grants)
            .where(eq(grants.agentId, mine.agentId))
        ).map((g) => [g.keyId, g.tier] as const),
      );
    const before = await held();
    const now = before.get('web.browse') === 'can' ? 'ask' : 'can';
    const out = await settingsChangeTool(ctx(), {
      op: 'agent.setKeys',
      input: { body: { grants: [{ keyId: 'web.browse', tier: now }] } },
    });
    // Asked on a card even at Go ahead: it widens or narrows what the assistant may do.
    expect(out.status).toBe('pending_approval');
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, out.status === 'pending_approval' ? out.approvalId : ''));
    // In the person's words: one line for the one key, from its tier to the new one.
    expect(approval?.whatHappens).toHaveLength(2);
    expect(approval?.whatHappens[1]).toContain(keyLabel('web.browse'));
    expect(approval?.whatHappens[1]).toContain('→');
    const res = await m.t.services.pipeline.commit(
      decideApproval,
      { number: approval?.number as number, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(res.status).toBe('ok');
    await waitFor(async () => ((await held()).get('web.browse') === now ? true : null), 15_000, 'the key');
    expect(await held()).toEqual(new Map([...before, ['web.browse', now]]));
    // No card for a change that changes nothing, nor for more keys than one card shows.
    const same = await settingsChangeTool(ctx(), {
      op: 'agent.setKeys',
      input: { body: { grants: [{ keyId: 'web.browse', tier: now }] } },
    });
    expect(same).toMatchObject({ status: 'failed', reason: 'invalid' });
    const current = await held();
    const seven = KEY_IDS.slice(0, 7).map((keyId) => ({
      keyId,
      tier: current.get(keyId) === 'can' ? 'ask' : 'can',
    }));
    const many = await settingsChangeTool(ctx(), { op: 'agent.setKeys', input: { body: { grants: seven } } });
    expect(many).toMatchObject({ status: 'failed', reason: 'invalid' });
    // Nor for a key named twice: the card would show one of them.
    const twice = await settingsChangeTool(ctx(), {
      op: 'agent.setKeys',
      input: { body: { grants: [seven[0], { ...seven[0], tier: 'cannot' }] } },
    });
    expect(twice).toMatchObject({ status: 'failed', reason: 'invalid' });
  });

  it('asks to change what an automation may do, and keeps a key the person changed while the card waited', async () => {
    const as = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
    const made = await m.t.services.pipeline.commit(
      createAutomation,
      {
        source: {
          kind: 'recipe',
          recipe: {
            when: { kind: 'manual' },
            job: 'custom',
            instructions: 'Say hello.',
            conversationId: IDS.incidents,
          },
        },
        publish: false,
      },
      as,
    );
    const automationId = made.status === 'ok' ? made.result.automationId : '';
    const [row] = await m.t.services.db.select().from(automations).where(eq(automations.id, automationId));
    const keysOf = async () =>
      new Map(
        (
          await m.t.services.db
            .select({ keyId: grants.keyId, tier: grants.tier })
            .from(grants)
            .where(eq(grants.agentId, row?.principalId ?? ''))
        ).map((g) => [g.keyId, g.tier] as const),
      );
    const setKeys = (list: { keyId: AutomationKey; tier: 'can' | 'ask' | 'cannot' }[]) =>
      m.t.services.pipeline.commit(setAutomationKeys, { automationId, grants: list }, as);
    // Merging into main held at Just watch keeps the wider merge key from reaching main.
    const noMain = { keyId: 'merge.main', tier: 'cannot' } as const;
    await setKeys([{ keyId: 'pr.open', tier: 'ask' }, { keyId: 'pr.comment', tier: 'can' }, noMain]);
    const out = await settingsChangeTool(ctx(), {
      op: 'automations.setKeys',
      input: {
        params: { id: automationId },
        body: {
          grants: [
            { keyId: 'pr.open', tier: 'can' },
            { keyId: 'pr.comment', tier: 'can' },
          ],
        },
      },
    });
    expect(out.status).toBe('pending_approval');
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, out.status === 'pending_approval' ? out.approvalId : ''));
    // Where, the automation, and the one key that moves.
    expect(approval?.whatHappens).toHaveLength(3);
    expect(approval?.whatHappens[2]).toContain(keyLabel('pr.open'));
    // The person takes a key away on the page while the card waits: the yes doesn't give it back.
    await setKeys([{ keyId: 'pr.open', tier: 'ask' }, noMain]);
    const res = await m.t.services.pipeline.commit(
      decideApproval,
      { number: approval?.number as number, decision: 'approve' },
      as,
    );
    expect(res.status).toBe('ok');
    await waitFor(async () => ((await keysOf()).get('pr.open') === 'can' ? true : null), 15_000, 'the key');
    expect((await keysOf()).has('pr.comment')).toBe(false);
    // The Just watch the card never named stays stored.
    expect((await keysOf()).get('merge.main')).toBe('cannot');
  });

  it('lets the person type a key on its card: the assistant never holds it, and their press runs it once', async () => {
    const KEY = 'BSA-typed-on-the-card';
    useWebSearchNetForTests(m.t.services, {
      request: async (_url, headers) =>
        headers['X-Subscription-Token'] === KEY
          ? { status: 200, body: Buffer.from(JSON.stringify({ type: 'search', web: { results: [] } })) }
          : {
              status: 422,
              body: Buffer.from(JSON.stringify({ error: { code: 'SUBSCRIPTION_TOKEN_INVALID' } })),
            },
    });
    // The assistant may not fill in what the person types.
    const filled = await settingsChangeTool(ctx(), {
      op: 'burrows.setWebSearch',
      input: { body: { apiKey: KEY } },
    });
    expect(filled).toMatchObject({ status: 'failed', reason: 'invalid' });
    const out = await settingsChangeTool(ctx(), { op: 'burrows.setWebSearch', input: {} });
    expect(out.status).toBe('pending_card');
    const messageId = out.status === 'pending_card' ? out.messageId : '';
    const cardOf = async () =>
      (await m.t.services.db.select().from(messages).where(eq(messages.id, messageId)))[0]?.card;
    const card = await cardOf();
    expect(card).toMatchObject({ kind: 'guide', state: 'open', settingAsk: { op: 'burrows.setWebSearch' } });
    // Nor run it another way: the op runs only from the person's card.
    const [account] = await m.t.services.db.select().from(accounts).where(eq(accounts.id, accountId));
    const around = await sessionDispatcherOf(m.t.services)?.runForAssistant(
      account as NonNullable<typeof account>,
      mine.agentId,
      'burrows.setWebSearch',
      { params: { burrow: 'burrow-hq' }, body: { apiKey: KEY } },
    );
    expect(around).toMatchObject({ type: 'error', code: 'forbidden' });

    const mara = await m.client(await m.enroll(IDS.mara));
    const press = (value: string) =>
      mara.request('guides.act', {
        params: { burrow: 'burrow-hq', messageId },
        body: { actionId: 'setting', values: { f1: value } },
      });
    // A key Brave turns away: the card stays open with the field marked, to type it again.
    const wrong = await press('BSA-not-a-key');
    expect(wrong).toMatchObject({ t: 'error' });
    expect(JSON.stringify(wrong)).toContain('values.f1');
    expect(await cardOf()).toMatchObject({ state: 'open' });
    expect(await press(` ${KEY} `)).toMatchObject({ t: 'result' });
    const [row] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    expect(row && webSearchKeyOf(m.t.services.custody, row)).toBe(KEY);
    expect(await cardOf()).not.toMatchObject({ state: 'open' });
    // What they typed went to the op only: no message of the chat holds it.
    const dm = await m.t.services.db.select().from(messages).where(eq(messages.conversationId, mine.dmId));
    expect(JSON.stringify(dm)).not.toContain(KEY);
  });

  it('is refused at Just watch, with where to go', async () => {
    await setTier('cannot');
    const out = await settingsChangeTool(ctx(), { op: 'me.updateProfile', input: { body: { title: 'x' } } });
    expect(out).toMatchObject({ status: 'blocked' });
    expect(out.status === 'blocked' && out.where).toContain('Profile');
    // Looking again changes nothing the person set: it isn't held back.
    const again = await settingsReadTool(ctx(), { op: 'host.recheckAgents', input: {} });
    expect(again).toMatchObject({ status: 'ok', op: 'host.recheckAgents' });
  });
});
