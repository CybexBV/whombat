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
  laterWords,
  MAIL_AUTOMATIONS_LATER,
  MEMBERS_SCHEMA,
  NewerAutomationsGate,
  newerDefinition,
  newerRun,
  QUIET_AUTOMATIONS_LATER,
  quietSchema,
  rollbackTarget,
  THING_AUTOMATIONS_LATER,
  THING_SCHEMA,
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

/** The migration numbered just before or after `marker`. */
const shifted = (marker: string, by: number) =>
  `${String(Number(marker.slice(0, 4)) + by).padStart(4, '0')}_${by < 0 ? 'earlier' : 'later'}`;

const at = '2026-11-22T06:00:00Z';

describe('rollbackTarget', () => {
  it.each([
    [
      'this release being tried: the current one',
      facts({ state: 'Verifying', current: OLD, candidate: ME }),
      ME,
      { kind: 'release', id: OLD },
    ],
    [
      'current: where its last update came from',
      facts({ lastUpdate: { release: ME, from: OLD, at } }),
      ME,
      { kind: 'release', id: OLD },
    ],
    // A newer release being staged meanwhile doesn't change where this one goes back to.
    [
      'current, a newer one staged',
      facts({ lastUpdate: { release: ME, from: OLD, at }, candidate: NEXT }),
      ME,
      { kind: 'release', id: OLD },
    ],
    ['never updated', facts({}), ME, { kind: 'none' }],
    ['an update from nowhere', facts({ lastUpdate: { release: ME, from: null, at } }), ME, { kind: 'none' }],
    // No update helper started this runtime, so no manager rolls it back.
    [
      'a runtime naming no release',
      facts({ lastUpdate: { release: ME, from: OLD, at } }),
      null,
      { kind: 'none' },
    ],
    ['no facts yet', null, ME, { kind: 'unknown' }],
    // Started before the update helper recorded the box's release: it is restarted with its own id once it did.
    ['before the box’s release was recorded', facts({}), BEFORE_FIRST_RELEASE, { kind: 'unknown' }],
    // Back after a failed update of the next release, or a fallback at boot: the last update isn't its own.
    [
      'back after the next release failed',
      facts({ lastUpdate: { release: NEXT, from: ME, at } }),
      ME,
      { kind: 'unknown' },
    ],
    ['another release current', facts({ current: OLD }), ME, { kind: 'unknown' }],
  ] as const)('%s', (_, update, me, target) => {
    expect(rollbackTarget(update, me)).toEqual(target);
  });
});

describe('NewerAutomationsGate', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: ME };

  it('is off on a box updated from a release that doesn’t know them, on once it would go back to one that does', async () => {
    const { lookup, reads } = releases([ME]);
    const gate = new NewerAutomationsGate(production, lookup);
    // No facts yet from the manager.
    expect(await gate.ready()).toBe(false);
    let update = facts({ lastUpdate: { release: ME, from: OLD, at } });
    gate.follow(() => update);
    expect(await gate.ready()).toBe(false);
    // The next release, being tried and then current, goes back to this one, which recorded itself.
    const next = new NewerAutomationsGate({ ...production, WHOMBAT_RELEASE_ID: NEXT }, lookup);
    next.follow(() => update);
    update = facts({ state: 'Verifying', current: ME, candidate: NEXT });
    expect(await next.ready()).toBe(true);
    update = facts({ current: NEXT, lastUpdate: { release: NEXT, from: ME, at } });
    expect(await next.ready()).toBe(true);
    // A recorded release is read once.
    const before = reads.n;
    expect(await next.ready()).toBe(true);
    expect(reads.n).toBe(before);
    // Back on this release after the next one failed: they wait again.
    update = facts({ current: ME, lastUpdate: { release: NEXT, from: ME, at } });
    expect(await gate.ready()).toBe(false);
  });

  it('is on in development, tests and with nothing to go back to; waits before the box’s release was recorded', async () => {
    const { lookup } = releases([]);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'development' }, lookup).ready()).toBe(true);
    expect(await new NewerAutomationsGate({ NODE_ENV: 'test' }, lookup).ready()).toBe(true);
    const gate = new NewerAutomationsGate(production, lookup);
    gate.follow(() => facts({}));
    expect(await gate.ready()).toBe(true);
    // A production runtime no update helper started never hears the manager's update facts, and is on all the same.
    expect(await new NewerAutomationsGate({ NODE_ENV: 'production' }, lookup).ready()).toBe(true);
    expect(
      await new NewerAutomationsGate({ NODE_ENV: 'production', WHOMBAT_RELEASE_ID: ' ' }, lookup).ready(),
    ).toBe(true);
    const early = new NewerAutomationsGate(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: BEFORE_FIRST_RELEASE },
      lookup,
    );
    early.follow(() => facts({}));
    expect(await early.ready()).toBe(false);
  });

  it('refuses a newer definition with the person’s line while off, and lets the rest through', async () => {
    const gate = new NewerAutomationsGate(production, releases([]).lookup);
    await expect(gate.refuse({ triggers: [{ kind: 'mail' }], steps: [] })).rejects.toThrow(
      MAIL_AUTOMATIONS_LATER,
    );
    await expect(gate.refuse({ triggers: [{ kind: 'manual' }], steps: [] })).resolves.toBeUndefined();
    await expect(gate.refuse(null)).resolves.toBeUndefined();
  });
});

const findmy = { triggers: [{ kind: 'findmy', connectionId: 'con_findmy01' }], steps: [] };
const thing = {
  triggers: [{ kind: 'thing', event: 'problem', thing: 'server:nas', forMinutes: 10 }],
  steps: [{ id: 'off', kind: 'connection_actions' }],
};
const powerCut = {
  triggers: [{ kind: 'thing', event: 'problem', thing: 'server:nas', check: 'host.ups.on_battery' }],
  steps: [{ id: 'off', kind: 'run_action', thing: 'server:nas', action: 'shut_down' }],
};
const doorbell = {
  triggers: [{ kind: 'protect', connectionId: 'con_protect0001', event: 'ring' }],
  steps: [{ id: 'tell', kind: 'post_message', text: 'Someone rang.' }],
};
const desk = {
  triggers: [{ kind: 'helpdesk', connectionId: 'con_desk01', event: 'requester_replied' }],
  steps: [{ id: 'tell', kind: 'post_message', text: 'A customer answered.' }],
};
const quiet = {
  triggers: [{ kind: 'schedule', cron: '*/15 * * * *' }],
  steps: [{ id: 'check', kind: 'dispatch_agent', prompt: 'Check the help desk.', quiet: true }],
};
const empty = { triggers: [], steps: [] };

it('newer definitions and runs are told apart, each refused with the words that fit it', () => {
  const ask = [{ id: 'ask', kind: 'dispatch_agent', prompt: 'x' }];
  const newer: [unknown, string][] = [
    [{ triggers: [{ kind: 'mail' }], steps: ask }, MAIL_AUTOMATIONS_LATER],
    [{ recipe: { when: { kind: 'mail' } }, triggers: [], steps: ask }, MAIL_AUTOMATIONS_LATER],
    [{ triggers: [{ kind: 'manual' }], steps: [{ kind: 'connection_actions' }] }, ACTION_AUTOMATIONS_LATER],
    [
      { triggers: [{ kind: 'manual' }], steps: [{ kind: 'dispatch_agent', proposeActions: true }] },
      ACTION_AUTOMATIONS_LATER,
    ],
    [findmy, FIND_MY_AUTOMATIONS_LATER],
    [{ recipe: { when: { kind: 'findmy' } }, triggers: [], steps: [] }, FIND_MY_AUTOMATIONS_LATER],
    [{ triggers: thing.triggers, steps: [] }, THING_AUTOMATIONS_LATER],
    [{ recipe: { when: { kind: 'thing' } }, triggers: [], steps: [] }, THING_AUTOMATIONS_LATER],
    [powerCut, DIRECT_AUTOMATIONS_LATER],
    [doorbell, DIRECT_AUTOMATIONS_LATER],
    [desk, HELPDESK_AUTOMATIONS_LATER],
    [quiet, QUIET_AUTOMATIONS_LATER],
    // Any `quiet`, on or off: the release before it can't read the key at all.
    [{ ...quiet, steps: [{ ...quiet.steps[0], quiet: false }] }, QUIET_AUTOMATIONS_LATER],
    [{ ...quiet, steps: ask, recipe: { quiet: false } }, QUIET_AUTOMATIONS_LATER],
  ];
  for (const [definition, words] of newer) {
    expect(newerDefinition(definition), JSON.stringify(definition)).toBe(true);
    expect(laterWords(definition)).toBe(words);
  }
  expect(newerDefinition({ triggers: [{ kind: 'manual' }], steps: ask })).toBe(false);
  // A draft that isn't valid yet counts by what it says.
  expect(newerDefinition({ triggers: 'mail' })).toBe(false);
  expect(newerDefinition('mail')).toBe(false);
  for (const kind of ['mail', 'findmy', 'thing', 'helpdesk', 'home_state', 'protect'])
    expect(newerRun({ trigger: { kind }, definition: empty }), kind).toBe(true);
  expect(newerRun({ trigger: { kind: 'manual' }, definition: { triggers: [], steps: ask } })).toBe(false);
});

describe('gates that wait until the release a box would go back to recorded a schema that knows them', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: NEXT };
  const update = facts({ current: NEXT, lastUpdate: { release: NEXT, from: ME, at } });
  const gate = (schema: string | null) => {
    const g = new NewerAutomationsGate(production, releases([ME]).lookup, async () => schema);
    g.follow(() => update);
    return g;
  };
  type Ready = (g: NewerAutomationsGate) => Promise<boolean>;

  it.each([
    [
      'Find My',
      FIND_MY_SCHEMA,
      (g: NewerAutomationsGate) => g.findMyReady(),
      findmy,
      { trigger: { kind: 'findmy' }, definition: findmy },
      FIND_MY_AUTOMATIONS_LATER,
    ],
    [
      'things',
      THING_SCHEMA,
      (g: NewerAutomationsGate) => g.thingsReady(),
      { triggers: thing.triggers, steps: [] },
      { trigger: { kind: 'thing' }, definition: thing },
      THING_AUTOMATIONS_LATER,
    ],
    [
      'acting without AI',
      DIRECT_SCHEMA,
      (g: NewerAutomationsGate) => g.directReady(),
      doorbell,
      { trigger: { kind: 'thing' }, definition: powerCut },
      DIRECT_AUTOMATIONS_LATER,
    ],
    [
      'Home Assistant or Protect',
      DIRECT_SCHEMA,
      (g: NewerAutomationsGate) => g.directReady(),
      doorbell,
      { trigger: { kind: 'protect' }, definition: empty },
      DIRECT_AUTOMATIONS_LATER,
    ],
    [
      'help desk',
      HELPDESK_SCHEMA,
      (g: NewerAutomationsGate) => g.helpdeskReady(),
      desk,
      { trigger: { kind: 'helpdesk' }, definition: desk },
      HELPDESK_AUTOMATIONS_LATER,
    ],
    [
      'quiet',
      quietSchema() ?? '',
      (g: NewerAutomationsGate) => g.quietReady(),
      quiet,
      { trigger: { kind: 'schedule' }, definition: quiet },
      QUIET_AUTOMATIONS_LATER,
    ],
    [
      'quiet, started by a help desk',
      quietSchema() ?? '',
      (g: NewerAutomationsGate) => g.quietReady(),
      { ...desk, steps: quiet.steps },
      { trigger: { kind: 'helpdesk' }, definition: { ...desk, steps: quiet.steps } },
      QUIET_AUTOMATIONS_LATER,
    ],
  ])(
    '%s automations are refused and their runs held until then',
    async (_, marker, ready: Ready, definition, run, words) => {
      // The release before them recorded itself, with an older schema: older newer automations go on, these wait.
      const before = gate(shifted(marker, -1));
      expect(await before.ready()).toBe(true);
      expect(await ready(before)).toBe(false);
      await expect(before.refuse(definition)).rejects.toThrow(words);
      expect(await before.holdsRun(run)).toBe(true);
      expect(await ready(gate(null))).toBe(false);
      for (const schema of [marker, shifted(marker, 1)]) {
        const after = gate(schema);
        expect(await ready(after)).toBe(true);
        expect(await after.holdsRun(run)).toBe(false);
        await expect(after.refuse(definition)).resolves.toBeUndefined();
      }
    },
  );

  it.each([
    [
      'a care plan’s app updates and restore tests',
      CARE_STEPS_SCHEMA,
      (g: NewerAutomationsGate) => g.careStepsReady(),
    ],
    ['members', MEMBERS_SCHEMA, (g: NewerAutomationsGate) => g.membersReady()],
    [
      'channels for only some people',
      CHANNEL_ACCESS_SCHEMA,
      (g: NewerAutomationsGate) => g.channelAccessReady(),
    ],
    ['Finance’s account roles', FINANCE_ROLES_SCHEMA, (g: NewerAutomationsGate) => g.financeRolesReady()],
    ['Finance’s cash role', FINANCE_RECEIPTS_SCHEMA, (g: NewerAutomationsGate) => g.financeReceiptsReady()],
    [
      'Finance’s cost answers',
      FINANCE_COST_CHECK_SCHEMA,
      (g: NewerAutomationsGate) => g.financeCostAnswersReady(),
    ],
    [
      'Finance’s AI reading',
      financeAiReadingSchema() ?? '',
      (g: NewerAutomationsGate) => g.financeAiReadingReady(),
    ],
  ])('%s', async (_, marker, ready: Ready) => {
    expect(await ready(gate(shifted(marker, -1)))).toBe(false);
    expect(await ready(gate(null))).toBe(false);
    expect(await ready(gate(marker))).toBe(true);
    expect(await ready(gate(shifted(marker, 1)))).toBe(true);
    // Development boxes and tests have them.
    expect(await ready(new NewerAutomationsGate({ NODE_ENV: 'test' }, releases([]).lookup))).toBe(true);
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
      quietSchema(),
    ])
      expect(tags.has(schema ?? ''), String(schema)).toBe(true);
  });
});
