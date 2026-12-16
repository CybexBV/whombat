/**
 * The assistant's settings tools end to end (docs/decisions/assistant-settings.md) on a managed runtime: find and read
 * through the session dispatcher as the person, a check that looks again without a card, a change at Ask me first that
 * a card asks and the person's yes runs once, as them; Go ahead at once, a change that always asks, one that stays the person's,
 * a change to what the assistant may do, a key the person types on a card, and Just watch. Postgres
 * because a change is a keyed command, a signed event and an approval through the commit pipeline.
 */
import { type AutomationKey, KEY_IDS, keyLabel, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { grantedResultOf } from '../approvals/granted-result';
import { createAutomation, setAutomationKeys } from '../automations/commands';
import { decideApproval } from '../commands/approvals';
import {
  accounts,
  approvals,
  automations,
  burrows,
  catalogConnections,
  codeProjects,
  events,
  grants,
  messages,
} from '../db/schema/index';
import { sessionDispatcherOf } from '../managed/dispatcher-ref';
import type { DispatchRow } from '../runtime/context';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { saveSoftware } from '../software/commands';
import { loadSoftware } from '../software/setup';
import { useManagedRuntime } from '../test/managed';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { waitFor } from '../test/runner';
import { accountOf } from '../test/tokens';
import { createVaultEntry } from '../vault/commands';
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

  it('applies the previewed builder alone and refuses a stale second card', async () => {
    const { services } = m.t;
    const model = (name: string) => ({ provider: 'codex', model: name, effort: null });
    await m.t.commit(IDS.mara, saveSoftware, {
      setup: {
        kinds: { frontend: { builder: model('old'), reviewers: [model('review')], mustAgree: true } },
        rules: { fullAccess: false },
      },
    });
    const ask = async (name: string) => {
      const out = await settingsChangeTool(ctx(), {
        op: 'software.save',
        input: { body: { setup: { kinds: { frontend: { builder: model(name) } } } } },
      });
      if (out.status !== 'pending_approval') throw new Error(JSON.stringify(out));
      const [row] = await services.db.select().from(approvals).where(eq(approvals.id, out.approvalId));
      if (!row) throw new Error('Missing approval');
      expect(row.whatHappens).toHaveLength(2);
      expect(row.whatHappens[1]).toContain(name);
      return row;
    };
    const first = await ask('chosen');
    const stale = await ask('second');
    await m.t.commit(IDS.mara, decideApproval, { number: first.number, decision: 'approve' });
    expect(await grantedResultOf(services.db, services.custody, first.id)).toMatchObject({
      outcome: 'done',
      text: expect.stringContaining('verified'),
    });
    await m.t.commit(IDS.mara, decideApproval, { number: stale.number, decision: 'approve' });
    expect(await grantedResultOf(services.db, services.custody, stale.id)).toMatchObject({
      outcome: 'failed',
    });
    const [row] = await services.db.select().from(approvals).where(eq(approvals.id, stale.id));
    expect(row?.execution.state).toBe('failed');
    expect((await loadSoftware(services.db, TEST_BURROW_ID))?.setup).toMatchObject({
      kinds: { frontend: { builder: model('chosen'), reviewers: [model('review')], mustAgree: true } },
      rules: { fullAccess: false },
    });
  });

  it('asks a project’s change in words, keeps its other choices, and refuses a stale second card', async () => {
    const { services } = m.t;
    const db = services.db;
    const model = (name: string) => ({ provider: 'codex', model: name, effort: null });
    const now = services.clock();
    // A T3 Code that isn't asked: the save keeps the models' names as given.
    const connectionId = 'con_settings_t3code';
    await db.insert(catalogConnections).values({
      id: connectionId,
      catalogId: 't3code',
      burrowId: TEST_BURROW_ID,
      label: 'T3 Code',
      handle: 't3-settings',
      transport: 'mcp' as never,
      signIn: 'token' as never,
      baseUrl: 'http://127.0.0.1:1',
      status: 'error',
    });
    const codeProjectId = newId('codeProject');
    await db.insert(codeProjects).values({
      id: codeProjectId,
      burrowId: TEST_BURROW_ID,
      connectionId,
      t3ProjectId: 'project-garden',
      name: 'Garden',
      overrides: { kinds: {}, council: null, finishLine: 'beta' },
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    try {
      const ask = async (body: Record<string, unknown>) => {
        const out = await settingsChangeTool(ctx(), {
          op: 'codeProjects.saveSettings',
          input: { params: { codeProjectId }, body },
        });
        if (out.status !== 'pending_approval') throw new Error(JSON.stringify(out));
        const [row] = await db.select().from(approvals).where(eq(approvals.id, out.approvalId));
        if (!row) throw new Error('Missing approval');
        return row;
      };
      const first = await ask({ overrides: { kinds: { frontend: { builder: model('project') } } } });
      expect(first.whatHappens.slice(1)).toEqual([
        expect.stringContaining('Own for Garden'),
        expect.stringMatching(/Builder.*→.*project/),
      ]);
      expect(first.whatHappens.join('\n')).not.toMatch(/overrides|kinds\./);
      const stale = await ask({ ownThreads: true });
      await m.t.commit(IDS.mara, decideApproval, { number: first.number, decision: 'approve' });
      expect(await grantedResultOf(services.db, services.custody, first.id)).toMatchObject({
        outcome: 'done',
      });
      await m.t.commit(IDS.mara, decideApproval, { number: stale.number, decision: 'approve' });
      expect(await grantedResultOf(services.db, services.custody, stale.id)).toMatchObject({
        outcome: 'failed',
      });
      const [saved] = await db.select().from(codeProjects).where(eq(codeProjects.id, codeProjectId));
      expect(saved?.ownThreads).toBe(false);
      expect(saved?.overrides).toMatchObject({
        kinds: { frontend: { builder: { model: 'project' } } },
        finishLine: 'beta',
      });
      const [original] = await db
        .select({ software: burrows.software })
        .from(burrows)
        .where(eq(burrows.id, TEST_BURROW_ID));
      if (!original) throw new Error('Missing burrow');
      await db.update(burrows).set({ software: true }).where(eq(burrows.id, TEST_BURROW_ID));
      try {
        const queue = {
          enabled: true,
          startHour: 22,
          endHour: 6,
          stopOnDecision: true,
          limit: 2,
          expiresAt: new Date(now.getTime() + 86400000).toISOString(),
        };
        const schedule = await settingsChangeTool(ctx(), {
          op: 'codeProjects.schedule',
          input: { params: { codeProjectId }, body: { revision: 0, queue } },
        });
        if (schedule.status !== 'pending_approval') throw new Error(JSON.stringify(schedule));
        const [card] = await db.select().from(approvals).where(eq(approvals.id, schedule.approvalId));
        if (!card) throw new Error('Missing schedule');
        expect(card.whatHappens.join(' ')).toContain('Garden');
        expect(card.whatHappens.join(' ')).toContain('22:00–06:00');
        await m.t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
        const [after] = await db.select().from(codeProjects).where(eq(codeProjects.id, codeProjectId));
        expect(after?.management).toMatchObject({ queue, revision: 1, items: [] });
      } finally {
        await db.update(burrows).set(original).where(eq(burrows.id, TEST_BURROW_ID));
      }
    } finally {
      await db.delete(codeProjects).where(eq(codeProjects.id, codeProjectId));
      await db.delete(catalogConnections).where(eq(catalogConnections.id, connectionId));
    }
  });

  it('still asks first for a change that always asks', async () => {
    const out = await settingsChangeTool(ctx(), { op: 'host.cable.set', input: { use: 'wifi' } });
    expect(out.status).toBe('pending_approval');
  });

  it('refuses an input the op doesn’t take before asking anyone', async () => {
    const out = await settingsChangeTool(ctx(), { op: 'host.cable.set', input: { use: 'carrier pigeon' } });
    expect(out).toMatchObject({ status: 'failed', reason: 'invalid' });
  });

  it('never asks the person about a variable name for a website login, which the change would refuse', async () => {
    await setTier('ask');
    const saved = await m.t.commit(IDS.mara, createVaultEntry, {
      kind: 'login',
      name: 'GitHub',
      url: 'https://github.com/login',
      auth: { type: 'form', username: 'mara@example.com' },
      secret: 'not-a-real-password',
    });
    expect(saved.status).toBe('ok');
    const entryId = saved.status === 'ok' ? saved.result.entryId : '';
    const before = await m.t.services.db.select({ id: approvals.id }).from(approvals);
    const out = await settingsChangeTool(ctx(), {
      op: 'vault.setKeyEnvName',
      input: { params: { entryId }, body: { envName: 'GITHUB_PASSWORD' } },
    });
    expect(out).toMatchObject({ status: 'failed', reason: 'invalid' });
    expect(out.status === 'failed' && out.message).toContain('browser_vault');
    expect(await m.t.services.db.select({ id: approvals.id }).from(approvals)).toHaveLength(before.length);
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

  it('does not expose the retired Digger Beta switches to the assistant', async () => {
    const found = await settingsFindTool(ctx(), { query: 'digger' });
    const ops = found.status === 'ok' ? found.settings.map((s) => s.op) : [];
    expect(ops).not.toContain('burrows.setDiggerNewChats');
    expect(ops).not.toContain('burrows.setDiggerAllTurns');

    for (const [op, body] of [
      ['burrows.setDiggerNewChats', { diggerNewChats: true }],
      ['burrows.setDiggerAllTurns', { diggerAllTurns: true }],
    ] as const) {
      const out = await settingsChangeTool(ctx(), { op, input: { body } });
      expect(out).toMatchObject({ status: 'failed', reason: 'unknown' });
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
