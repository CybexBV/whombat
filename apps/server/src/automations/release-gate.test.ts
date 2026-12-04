import { readFileSync } from 'node:fs';
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { describe, expect, it } from 'vitest';
import {
  ACTION_AUTOMATIONS_LATER,
  BEFORE_FIRST_RELEASE,
  CARE_STEPS_SCHEMA,
  CHANNEL_ACCESS_SCHEMA,
  DIRECT_AUTOMATIONS_LATER,
  DIRECT_SCHEMA,
  FINANCE_COST_CHECK_SCHEMA,
  FINANCE_RECEIPTS_SCHEMA,
  FINANCE_ROLES_SCHEMA,
  FIND_MY_AUTOMATIONS_LATER,
  FIND_MY_SCHEMA,
  financeAiReadingSchema,
  HELPDESK_AUTOMATIONS_LATER,
  HELPDESK_SCHEMA,
  HOUSE_AUTOMATIONS_LATER,
  HOUSE_AUTOMATIONS_SCHEMA,
  HOUSE_MOVING_SCHEMA,
  HOUSE_SERVICE_SCHEMA,
  laterWords,
  MAIL_AUTOMATIONS_LATER,
  MEMBERS_SCHEMA,
  NewerAutomationsGate,
  newerDefinition,
  newerRun,
  rollbackTarget,
  schemaKnowsCareSteps,
  schemaKnowsChannelAccess,
  schemaKnowsDirect,
  schemaKnowsFinanceAiReading,
  schemaKnowsFinanceCostCheck,
  schemaKnowsFinanceReceipts,
  schemaKnowsFinanceRoles,
  schemaKnowsFindMy,
  schemaKnowsHelpdesk,
  schemaKnowsHouseAutomations,
  schemaKnowsHouseMoving,
  schemaKnowsHouseService,
  schemaKnowsThings,
  THING_AUTOMATIONS_LATER,
  THING_SCHEMA,
  usesHouse,
} from './release-gate';

const OLD = 'whombat-20261121.4';
const ME = 'whombat-20261122.1';
const NEXT = 'whombat-20261123.2';

const facts = (over: Partial<UpdateFacts>): UpdateFacts => ({
  state: 'Healthy',
  current: ME,
  candidate: null,
  lastCheckedAt: null,
  deferredReason: null,
  failure: null,
  ...over,
});

/** `runtime_releases` holding `known`, counting the reads. */
function releases(known: string[]) {
  const reads = { n: 0 };
  const lookup = async (id: string) => {
    reads.n++;
    return known.includes(id);
  };
  return { lookup, reads };
}

describe('rollbackTarget', () => {
  it('is the current release while this one is being tried', () => {
    expect(rollbackTarget(facts({ state: 'Verifying', current: OLD, candidate: ME }), ME)).toEqual({
      kind: 'release',
      id: OLD,
    });
  });

  it('is the release the last update came from once this one is current', () => {
    const lastUpdate = { release: ME, from: OLD, at: '2026-11-22T06:00:00Z' };
    expect(rollbackTarget(facts({ lastUpdate }), ME)).toEqual({ kind: 'release', id: OLD });
    // A newer release being staged meanwhile doesn't change where this one goes back to.
    expect(rollbackTarget(facts({ lastUpdate, candidate: NEXT }), ME)).toEqual({ kind: 'release', id: OLD });
  });

  it('is nothing on a box that never updated', () => {
    expect(rollbackTarget(facts({}), ME)).toEqual({ kind: 'none' });
    expect(
      rollbackTarget(facts({ lastUpdate: { release: ME, from: null, at: '2026-11-22T06:00:00Z' } }), ME),
    ).toEqual({ kind: 'none' });
  });

  it('is nothing for a runtime no update helper started: it names no release, and no manager rolls it back', () => {
    expect(rollbackTarget(null, null)).toEqual({ kind: 'none' });
    expect(
      rollbackTarget(facts({ lastUpdate: { release: ME, from: OLD, at: '2026-11-22T06:00:00Z' } }), null),
    ).toEqual({ kind: 'none' });
  });

  it('is unknown without facts, before the box’s release was recorded, or after it came back another way', () => {
    expect(rollbackTarget(null, ME)).toEqual({ kind: 'unknown' });
    // Started before the update helper recorded the box's release: it is restarted with its own id once it did.
    expect(rollbackTarget(facts({}), BEFORE_FIRST_RELEASE)).toEqual({ kind: 'unknown' });
    expect(rollbackTarget(null, BEFORE_FIRST_RELEASE)).toEqual({ kind: 'unknown' });
    // Back after a failed update of the next release, or a fallback at boot: the last update isn't its own.
    const lastUpdate = { release: NEXT, from: ME, at: '2026-11-22T06:00:00Z' };
    expect(rollbackTarget(facts({ lastUpdate }), ME)).toEqual({ kind: 'unknown' });
    expect(rollbackTarget(facts({ current: OLD }), ME)).toEqual({ kind: 'unknown' });
  });
});

describe('NewerAutomationsGate', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: ME };

  it('is on in development and tests, whatever the facts', async () => {
    const { lookup } = releases([]);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'development' }, lookup).ready()).toBe(true);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, lookup).ready()).toBe(true);
  });

  it('is off on a box updated from a release that doesn’t know them, on once it would go back to one that does', async () => {
    const { lookup, reads } = releases([ME]);
    const gate = new NewerAutomationsGate(production, lookup);
    // No facts yet from the manager.
    expect(await gate.ready()).toBe(false);
    let update = facts({ lastUpdate: { release: ME, from: OLD, at: '2026-11-22T06:00:00Z' } });
    gate.follow(() => update);
    expect(await gate.ready()).toBe(false);
    // The next release, being tried and then current, goes back to this one, which recorded itself.
    const next = new NewerAutomationsGate({ ...production, WHOMBAT_RELEASE_ID: NEXT }, lookup);
    next.follow(() => update);
    update = facts({ state: 'Verifying', current: ME, candidate: NEXT });
    expect(await next.ready()).toBe(true);
    update = facts({ current: NEXT, lastUpdate: { release: NEXT, from: ME, at: '2026-11-23T06:00:00Z' } });
    expect(await next.ready()).toBe(true);
    // A recorded release is read once.
    const before = reads.n;
    expect(await next.ready()).toBe(true);
    expect(reads.n).toBe(before);
    // Back on this release after the next one failed: they wait again.
    update = facts({ current: ME, lastUpdate: { release: NEXT, from: ME, at: '2026-11-23T06:00:00Z' } });
    expect(await gate.ready()).toBe(false);
  });

  it('is on on a box with nothing to go back to', async () => {
    const { lookup } = releases([]);
    const gate = new NewerAutomationsGate(production, lookup);
    gate.follow(() => facts({}));
    expect(await gate.ready()).toBe(true);
    // A production runtime no update helper started never hears the manager's update facts, and is on all the same.
    expect(await new NewerAutomationsGate({ NODE_ENV: 'production' }, lookup).ready()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'production', WHOMBAT_RELEASE_ID: ' ' }, lookup).ready(),
    ).toBe(true);
  });

  it('waits on a runtime started before the box’s release was recorded', async () => {
    const { lookup } = releases([]);
    const gate = new NewerAutomationsGate(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: BEFORE_FIRST_RELEASE },
      lookup,
    );
    expect(await gate.ready()).toBe(false);
    gate.follow(() => facts({}));
    expect(await gate.ready()).toBe(false);
  });

  it('refuses a newer definition with the person’s line while off, and lets the rest through', async () => {
    const { lookup } = releases([]);
    const gate = new NewerAutomationsGate(production, lookup);
    const mail = { triggers: [{ kind: 'mail', connectionId: 'con_1' }], steps: [] };
    await expect(gate.refuse(mail)).rejects.toThrow(MAIL_AUTOMATIONS_LATER);
    await expect(gate.refuse({ triggers: [{ kind: 'manual' }], steps: [] })).resolves.toBeUndefined();
    await expect(gate.refuse(null)).resolves.toBeUndefined();
  });
});

describe('newer definitions', () => {
  it('are the ones started by mail and the ones that change connected services', () => {
    const steps = [{ id: 'ask', kind: 'dispatch_agent', prompt: 'x' }];
    expect(newerDefinition({ triggers: [{ kind: 'mail' }], steps })).toBe(true);
    expect(newerDefinition({ recipe: { when: { kind: 'mail' } }, triggers: [], steps })).toBe(true);
    expect(newerDefinition({ triggers: [{ kind: 'manual' }], steps: [{ kind: 'connection_actions' }] })).toBe(
      true,
    );
    expect(
      newerDefinition({
        triggers: [{ kind: 'manual' }],
        steps: [{ kind: 'dispatch_agent', proposeActions: true }],
      }),
    ).toBe(true);
    expect(newerDefinition({ triggers: [{ kind: 'manual' }], steps })).toBe(false);
    // A draft that isn't valid yet counts by what it says.
    expect(newerDefinition({ triggers: 'mail' })).toBe(false);
    expect(newerDefinition('mail')).toBe(false);
    expect(newerRun({ trigger: { kind: 'mail' }, definition: { triggers: [], steps } })).toBe(true);
    expect(newerRun({ trigger: { kind: 'manual' }, definition: { triggers: [], steps } })).toBe(false);
  });

  it('are refused with the words that fit them', () => {
    expect(laterWords({ triggers: [{ kind: 'mail' }] })).toBe(MAIL_AUTOMATIONS_LATER);
    expect(laterWords({ triggers: [{ kind: 'manual' }], steps: [{ kind: 'connection_actions' }] })).toBe(
      ACTION_AUTOMATIONS_LATER,
    );
  });
});

describe('Find My automations', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const findmy = { triggers: [{ kind: 'findmy', connectionId: 'con_findmy01' }], steps: [] };
  const schemas = (bySchema: Record<string, string | null>) => async (id: string) => bySchema[id] ?? null;

  it('are newer definitions and runs, refused with their own words', () => {
    expect(newerDefinition(findmy)).toBe(true);
    expect(newerDefinition({ recipe: { when: { kind: 'findmy' } }, triggers: [], steps: [] })).toBe(true);
    expect(newerRun({ trigger: { kind: 'findmy' }, definition: { triggers: [], steps: [] } })).toBe(true);
    expect(laterWords(findmy)).toBe(FIND_MY_AUTOMATIONS_LATER);
  });

  it('wait until the release a box would go back to recorded a schema that runs them', async () => {
    const { lookup } = releases([ME]);
    const update = facts({
      current: NEXT,
      lastUpdate: { release: NEXT, from: ME, at: '2026-11-23T06:00:00Z' },
    });
    // The release before them recorded itself, with an older schema: mail automations go on, Find My's wait.
    const before = new NewerAutomationsGate(production, lookup, schemas({ [ME]: '0015_runtime_releases' }));
    before.follow(() => update);
    expect(await before.ready()).toBe(true);
    expect(await before.findMyReady()).toBe(false);
    await expect(before.refuse(findmy)).rejects.toThrow(FIND_MY_AUTOMATIONS_LATER);
    expect(await before.holdsRun({ trigger: { kind: 'findmy' }, definition: findmy })).toBe(true);
    expect(
      await before.holdsRun({ trigger: { kind: 'mail' }, definition: { triggers: [], steps: [] } }),
    ).toBe(false);
    // One with it, or a later one.
    for (const schema of [FIND_MY_SCHEMA, '0017_later']) {
      const after = new NewerAutomationsGate(production, lookup, schemas({ [ME]: schema }));
      after.follow(() => update);
      expect(await after.findMyReady()).toBe(true);
      await expect(after.refuse(findmy)).resolves.toBeUndefined();
    }
    expect(schemaKnowsFindMy(null)).toBe(false);
    // Development boxes and tests have them.
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, lookup).findMyReady()).toBe(true);
  });
});

describe('automations started by something going down or coming back', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const thing = {
    triggers: [{ kind: 'thing', event: 'problem', thing: 'server:nas', forMinutes: 10 }],
    steps: [{ id: 'off', kind: 'connection_actions' }],
  };
  const run = { trigger: { kind: 'thing' }, definition: thing };
  const schemas = (bySchema: Record<string, string | null>) => async (id: string) => bySchema[id] ?? null;
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-11-24T06:00:00Z' },
  });

  it('are newer definitions and runs, refused with their own words', () => {
    expect(newerDefinition({ triggers: thing.triggers, steps: [] })).toBe(true);
    expect(newerDefinition({ recipe: { when: { kind: 'thing' } }, triggers: [], steps: [] })).toBe(true);
    expect(newerRun({ trigger: { kind: 'thing' }, definition: { triggers: [], steps: [] } })).toBe(true);
    expect(laterWords({ triggers: thing.triggers, steps: [] })).toBe(THING_AUTOMATIONS_LATER);
  });

  it('wait, and hold a run they started, until the release a box would go back to knows them', async () => {
    const { lookup } = releases([ME]);
    // Updated from a release before them: it can't read the definition, so none is made and no run goes on.
    const before = new NewerAutomationsGate(production, lookup, schemas({ [ME]: '0026_quiet_windows' }));
    before.follow(() => update);
    expect(await before.ready()).toBe(true);
    expect(await before.findMyReady()).toBe(true);
    expect(await before.thingsReady()).toBe(false);
    await expect(before.refuse({ triggers: thing.triggers, steps: [] })).rejects.toThrow(
      THING_AUTOMATIONS_LATER,
    );
    expect(await before.holdsRun(run)).toBe(true);
    for (const schema of [THING_SCHEMA, '0028_later']) {
      const after = new NewerAutomationsGate(production, lookup, schemas({ [ME]: schema }));
      after.follow(() => update);
      expect(await after.thingsReady()).toBe(true);
      expect(await after.holdsRun(run)).toBe(false);
      await expect(after.refuse({ triggers: thing.triggers, steps: [] })).resolves.toBeUndefined();
    }
    expect(schemaKnowsThings(null)).toBe(false);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, lookup).thingsReady()).toBe(true);
  });
});

describe('automations that act without AI or start on Home Assistant or Protect', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const powerCut = {
    triggers: [{ kind: 'thing', event: 'problem', thing: 'server:nas', check: 'host.ups.on_battery' }],
    steps: [{ id: 'off', kind: 'run_action', thing: 'server:nas', action: 'shut_down' }],
  };
  const doorbell = {
    triggers: [{ kind: 'protect', connectionId: 'con_protect0001', event: 'ring' }],
    steps: [{ id: 'tell', kind: 'post_message', text: 'Someone rang.' }],
  };
  const schemas = (bySchema: Record<string, string | null>) => async (id: string) => bySchema[id] ?? null;
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-11-28T06:00:00Z' },
  });

  it('are newer definitions and runs, refused with their own words', () => {
    expect(newerDefinition(powerCut)).toBe(true);
    expect(newerDefinition(doorbell)).toBe(true);
    expect(newerRun({ trigger: { kind: 'home_state' }, definition: { triggers: [], steps: [] } })).toBe(true);
    expect(laterWords(powerCut)).toBe(DIRECT_AUTOMATIONS_LATER);
    expect(laterWords(doorbell)).toBe(DIRECT_AUTOMATIONS_LATER);
  });

  it('wait, and hold a run they started, until the release a box would go back to knows them', async () => {
    const { lookup } = releases([ME]);
    const before = new NewerAutomationsGate(production, lookup, schemas({ [ME]: THING_SCHEMA }));
    before.follow(() => update);
    expect(await before.thingsReady()).toBe(true);
    expect(await before.directReady()).toBe(false);
    await expect(before.refuse(doorbell)).rejects.toThrow(DIRECT_AUTOMATIONS_LATER);
    expect(await before.holdsRun({ trigger: { kind: 'thing' }, definition: powerCut })).toBe(true);
    expect(
      await before.holdsRun({ trigger: { kind: 'protect' }, definition: { triggers: [], steps: [] } }),
    ).toBe(true);
    for (const schema of [DIRECT_SCHEMA, '0048_later']) {
      const after = new NewerAutomationsGate(production, lookup, schemas({ [ME]: schema }));
      after.follow(() => update);
      expect(await after.directReady()).toBe(true);
      expect(await after.holdsRun({ trigger: { kind: 'thing' }, definition: powerCut })).toBe(false);
      await expect(after.refuse(doorbell)).resolves.toBeUndefined();
    }
    expect(schemaKnowsDirect(null)).toBe(false);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, lookup).directReady()).toBe(true);
  });
});

describe('a care plan’s app updates and restore tests', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-11-28T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('are offered only when the release a box would go back to knows them', async () => {
    expect(await gate(DIRECT_SCHEMA).careStepsReady()).toBe(false);
    expect(await gate(null).careStepsReady()).toBe(false);
    expect(await gate(CARE_STEPS_SCHEMA).careStepsReady()).toBe(true);
    expect(await gate('0049_later').careStepsReady()).toBe(true);
    expect(schemaKnowsCareSteps('0047_direct_automations')).toBe(false);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).careStepsReady()).toBe(
      true,
    );
  });
});

describe('channels for only some people', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-11-30T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('are made only when the release a box would go back to knows who sees which channel', async () => {
    expect(await gate('0052_t3_watch_repo').channelAccessReady()).toBe(false);
    expect(await gate('0052_t3_watch_repo').membersReady()).toBe(true);
    expect(await gate(null).channelAccessReady()).toBe(false);
    expect(await gate(CHANNEL_ACCESS_SCHEMA).channelAccessReady()).toBe(true);
    expect(await gate('0056_later').channelAccessReady()).toBe(true);
    expect(schemaKnowsChannelAccess('0054_digger_pilot')).toBe(false);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).channelAccessReady(),
    ).toBe(true);
  });
});

describe('help desk automations', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const desk = {
    triggers: [{ kind: 'helpdesk', connectionId: 'con_desk01', event: 'requester_replied' }],
    steps: [{ id: 'tell', kind: 'post_message', text: 'A customer answered.' }],
  };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-01T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('are newer definitions and runs, refused with their own words', () => {
    expect(newerDefinition(desk)).toBe(true);
    expect(newerRun({ trigger: { kind: 'helpdesk' }, definition: { triggers: [], steps: [] } })).toBe(true);
    expect(laterWords(desk)).toBe(HELPDESK_AUTOMATIONS_LATER);
  });

  it('wait, and hold a run they started, until the release a box would go back to knows them', async () => {
    const before = gate(CHANNEL_ACCESS_SCHEMA);
    expect(await before.channelAccessReady()).toBe(true);
    expect(await before.helpdeskReady()).toBe(false);
    await expect(before.refuse(desk)).rejects.toThrow(HELPDESK_AUTOMATIONS_LATER);
    expect(await before.holdsRun({ trigger: { kind: 'helpdesk' }, definition: desk })).toBe(true);
    expect(await gate(null).helpdeskReady()).toBe(false);
    for (const schema of [HELPDESK_SCHEMA, '0062_later']) {
      const after = gate(schema);
      expect(await after.helpdeskReady()).toBe(true);
      expect(await after.holdsRun({ trigger: { kind: 'helpdesk' }, definition: desk })).toBe(false);
      await expect(after.refuse(desk)).resolves.toBeUndefined();
    }
    expect(schemaKnowsHelpdesk('0060_earlier')).toBe(false);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).helpdeskReady()).toBe(
      true,
    );
  });
});

describe('Finance’s release-B account roles', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-03T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('wait until the release a box would go back to recorded FINANCE_ROLES_SCHEMA', async () => {
    expect(FINANCE_ROLES_SCHEMA).toBe('0075_finance_roles_marker');
    expect(schemaKnowsFinanceRoles('0074_finance_draft_origin')).toBe(false);
    expect(schemaKnowsFinanceRoles(null)).toBe(false);
    expect(schemaKnowsFinanceRoles(FINANCE_ROLES_SCHEMA)).toBe(true);
    expect(schemaKnowsFinanceRoles('0076_later')).toBe(true);
    expect(await gate('0074_finance_draft_origin').financeRolesReady()).toBe(false);
    expect(await gate(null).financeRolesReady()).toBe(false);
    expect(await gate(FINANCE_ROLES_SCHEMA).financeRolesReady()).toBe(true);
    expect(await gate('0076_later').financeRolesReady()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).financeRolesReady(),
    ).toBe(true);
  });

  it('write the cash role only once the release a box would go back to recorded FINANCE_RECEIPTS_SCHEMA', async () => {
    expect(FINANCE_RECEIPTS_SCHEMA > FINANCE_ROLES_SCHEMA).toBe(true);
    expect(schemaKnowsFinanceReceipts(FINANCE_ROLES_SCHEMA)).toBe(false);
    expect(schemaKnowsFinanceReceipts(FINANCE_RECEIPTS_SCHEMA)).toBe(true);
    expect(await gate(FINANCE_ROLES_SCHEMA).financeReceiptsReady()).toBe(false);
    expect(await gate(FINANCE_ROLES_SCHEMA).financeRolesReady()).toBe(true);
    expect(await gate(FINANCE_RECEIPTS_SCHEMA).financeReceiptsReady()).toBe(true);
  });

  it('offers the cost answers only once the release a box would go back to has the double check on costs', async () => {
    // The marker is the migration that adds the double check's table, whatever number it lands under.
    const journal = JSON.parse(
      readFileSync(new URL('../db/migrations/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: { tag: string }[] };
    const tag = journal.entries.find((e) => e.tag.endsWith('_finance_purchase_pairs'))?.tag;
    expect(FINANCE_COST_CHECK_SCHEMA).toBe(tag);
    expect(schemaKnowsFinanceCostCheck(FINANCE_ROLES_SCHEMA)).toBe(false);
    expect(schemaKnowsFinanceCostCheck(null)).toBe(false);
    expect(schemaKnowsFinanceCostCheck(FINANCE_COST_CHECK_SCHEMA)).toBe(true);
    expect(await gate(FINANCE_ROLES_SCHEMA).financeCostAnswersReady()).toBe(false);
    expect(await gate(null).financeCostAnswersReady()).toBe(false);
    expect(await gate(FINANCE_COST_CHECK_SCHEMA).financeCostAnswersReady()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).financeCostAnswersReady(),
    ).toBe(true);
  });

  it('name migrations the journal has, so a migration renumbered before it lands fails here', () => {
    const journal = JSON.parse(
      readFileSync(new URL('../db/migrations/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: { tag: string }[] };
    const tags = new Set(journal.entries.map((e) => e.tag));
    for (const schema of [
      FIND_MY_SCHEMA,
      THING_SCHEMA,
      DIRECT_SCHEMA,
      CARE_STEPS_SCHEMA,
      MEMBERS_SCHEMA,
      CHANNEL_ACCESS_SCHEMA,
      HELPDESK_SCHEMA,
      FINANCE_ROLES_SCHEMA,
      FINANCE_RECEIPTS_SCHEMA,
      FINANCE_COST_CHECK_SCHEMA,
      financeAiReadingSchema(),
    ])
      expect(tags.has(schema ?? ''), String(schema)).toBe(true);
  });
});

describe('Finance’s AI reading', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-04T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('starts a read only once the release a box would go back to knows such reads', async () => {
    // Found by name among this build's migrations, so a renumbered migration keeps its gate.
    const first = financeAiReadingSchema();
    expect(first).toMatch(/^\d{4}_finance_ai_reading$/);
    const known = first as string;
    const before = `${String(Number(known.slice(0, 4)) - 1).padStart(4, '0')}_earlier`;
    const later = `${String(Number(known.slice(0, 4)) + 1).padStart(4, '0')}_later`;
    expect(schemaKnowsFinanceAiReading(before)).toBe(false);
    expect(schemaKnowsFinanceAiReading(null)).toBe(false);
    expect(schemaKnowsFinanceAiReading(known)).toBe(true);
    expect(schemaKnowsFinanceAiReading(later)).toBe(true);
    expect(await gate(before).financeAiReadingReady()).toBe(false);
    expect(await gate(null).financeAiReadingReady()).toBe(false);
    expect(await gate(known).financeAiReadingReady()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).financeAiReadingReady(),
    ).toBe(true);
  });
});

describe('Whombat House native service gate', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-03T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };

  it('waits until the release a box would go back to recorded HOUSE_SERVICE_SCHEMA', async () => {
    expect(HOUSE_SERVICE_SCHEMA).toBe('0088_house_service');
    expect(schemaKnowsHouseService('0087_finance_deadlines')).toBe(false);
    expect(schemaKnowsHouseService(null)).toBe(false);
    expect(schemaKnowsHouseService(HOUSE_SERVICE_SCHEMA)).toBe(true);
    expect(schemaKnowsHouseService('0089_later')).toBe(true);
    expect(await gate('0087_finance_deadlines').houseServiceReady()).toBe(false);
    expect(await gate(null).houseServiceReady()).toBe(false);
    expect(await gate(HOUSE_SERVICE_SCHEMA).houseServiceReady()).toBe(true);
    expect(await gate('0089_later').houseServiceReady()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).houseServiceReady(),
    ).toBe(true);
  });
});

describe('automations on a device moved into House', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-04T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };
  const moved = {
    triggers: [
      {
        kind: 'house',
        trigger: { kind: 'state', deviceId: 'hdv_lamp01', capabilityId: 'hcp_lamp01', to: 'on' },
      },
    ],
    steps: [],
  };

  it('are newer definitions and runs', () => {
    expect(usesHouse(moved)).toBe(true);
    expect(usesHouse({ triggers: [{ kind: 'manual' }], steps: [{ kind: 'house' }] })).toBe(true);
    expect(usesHouse({ triggers: [{ kind: 'manual' }], steps: [] })).toBe(false);
    expect(newerDefinition(moved)).toBe(true);
    expect(newerRun({ trigger: { kind: 'house' }, definition: { triggers: [], steps: [] } })).toBe(true);
  });

  it('wait until the release a box would go back to recorded HOUSE_MOVING_SCHEMA', async () => {
    expect(HOUSE_MOVING_SCHEMA).toBe('0092_house_moving');
    expect(schemaKnowsHouseMoving(HOUSE_SERVICE_SCHEMA)).toBe(false);
    expect(schemaKnowsHouseMoving(null)).toBe(false);
    expect(schemaKnowsHouseMoving('0092_later')).toBe(true);
    // A release that knows automations acting without AI, but not House ones, holds them.
    const before = gate(HOUSE_SERVICE_SCHEMA);
    expect(await before.directReady()).toBe(true);
    expect(await before.houseMovingReady()).toBe(false);
    expect(await before.holds(moved)).toBe(true);
    expect(await before.holdsRun({ trigger: { kind: 'house' }, definition: moved })).toBe(true);
    const after = gate(HOUSE_MOVING_SCHEMA);
    expect(await after.houseMovingReady()).toBe(true);
    expect(await after.holds(moved)).toBe(false);
    expect(await after.holdsRun({ trigger: { kind: 'house' }, definition: moved })).toBe(false);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).houseMovingReady()).toBe(
      true,
    );
  });
});

describe('house automations gate', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({
    current: NEXT,
    lastUpdate: { release: NEXT, from: ME, at: '2026-12-03T06:00:00Z' },
  });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };
  const lamp = {
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [],
    steps: [],
    house: { revision: 1, triggers: [{ kind: 'sun', event: 'sunset' }], steps: [] },
  };

  it('knows a house automation as newer than the release before it', () => {
    expect(newerDefinition(lamp)).toBe(true);
    expect(laterWords(lamp)).toBe(HOUSE_AUTOMATIONS_LATER);
    expect(newerRun({ trigger: { kind: 'house' }, definition: null })).toBe(true);
  });

  it('waits until the release a box would go back to recorded HOUSE_AUTOMATIONS_SCHEMA', async () => {
    expect(schemaKnowsHouseAutomations(HOUSE_SERVICE_SCHEMA)).toBe(false);
    expect(schemaKnowsHouseAutomations(null)).toBe(false);
    expect(schemaKnowsHouseAutomations(HOUSE_AUTOMATIONS_SCHEMA)).toBe(true);
    expect(await gate(HOUSE_SERVICE_SCHEMA).houseAutomationsReady()).toBe(false);
    expect(await gate(HOUSE_AUTOMATIONS_SCHEMA).houseAutomationsReady()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup).houseAutomationsReady(),
    ).toBe(true);
  });

  it('holds a house automation until HOUSE_AUTOMATIONS_SCHEMA, after a moved device’s parts are ready', async () => {
    expect(HOUSE_AUTOMATIONS_SCHEMA > HOUSE_MOVING_SCHEMA).toBe(true);
    const movedOnly = gate(HOUSE_MOVING_SCHEMA);
    expect(await movedOnly.houseMovingReady()).toBe(true);
    expect(await movedOnly.holds(lamp)).toBe(true);
    expect(await movedOnly.holdsRun({ trigger: { kind: 'house' }, definition: lamp })).toBe(true);
    expect(await movedOnly.holdsRun({ trigger: { kind: 'house' }, definition: null })).toBe(true);
    // A moved device's own automation goes on there.
    const moved = {
      triggers: [
        { kind: 'house', trigger: { kind: 'state', deviceId: 'hdv_lamp01', capabilityId: 'hcp_lamp01' } },
      ],
      steps: [],
    };
    expect(await movedOnly.holdsRun({ trigger: { kind: 'house' }, definition: moved })).toBe(false);
    const both = gate(HOUSE_AUTOMATIONS_SCHEMA);
    expect(await both.holds(lamp)).toBe(false);
    expect(await both.holdsRun({ trigger: { kind: 'house' }, definition: lamp })).toBe(false);
  });
});
