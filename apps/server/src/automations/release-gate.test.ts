import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ReleaseCompatibility } from '../managed/release-compatibility';
import { withRollbackSchema } from '../test/release';
import {
  ACTION_AUTOMATIONS_LATER,
  CARE_STEPS_SCHEMA,
  CHANNEL_ACCESS_SCHEMA,
  DIRECT_AUTOMATIONS_LATER,
  DIRECT_SCHEMA,
  FIND_MY_AUTOMATIONS_LATER,
  FIND_MY_SCHEMA,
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
  THING_AUTOMATIONS_LATER,
  THING_SCHEMA,
} from './release-gate';

/** The migration numbered just before or after `marker`. */
const shifted = (marker: string, by: number) =>
  `${String(Number(marker.slice(0, 4)) + by).padStart(4, '0')}_${by < 0 ? 'earlier' : 'later'}`;

describe('NewerAutomationsGate', () => {
  it('refuses a newer definition with the person’s line while off, and lets the rest through', async () => {
    const gate = new NewerAutomationsGate(
      new ReleaseCompatibility({ NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'new' }, async () => false),
    );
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
  const gate = (schema: string | null) => new NewerAutomationsGate(withRollbackSchema(schema));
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
  ])('%s', async (_, marker, ready: Ready) => {
    expect(await ready(gate(shifted(marker, -1)))).toBe(false);
    expect(await ready(gate(null))).toBe(false);
    expect(await ready(gate(marker))).toBe(true);
    expect(await ready(gate(shifted(marker, 1)))).toBe(true);
    // Development boxes and tests have them.
    expect(
      await ready(
        new NewerAutomationsGate(new ReleaseCompatibility({ NODE_ENV: 'test' }, async () => false)),
      ),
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
      quietSchema(),
    ])
      expect(tags.has(schema ?? ''), String(schema)).toBe(true);
  });
});
