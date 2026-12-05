import {
  type Automation,
  AutomationDefinition,
  AutomationGlance,
  AutomationRecipe,
  type AutomationRun,
  AutomationRun as AutomationRunSchema,
  AutomationRunStep,
  Automation as AutomationSchema,
  AutomationStep,
  AutomationTrigger,
  AutomationTriggerInfo,
  type RealtimeEvent,
  RecipeWhen,
  recipeDefinition,
} from '@whombat/core';
import {
  AUTOMATIONS_WITHOUT_AI_MINOR,
  decodeTolerant,
  HOUSE_AUTOMATIONS_EXTENDED_MINOR,
  HOUSE_AUTOMATIONS_MINOR,
  HOUSE_IMPORT_LEFTOVERS_MINOR,
  HOUSE_MOVING_MINOR,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assertSceneEditableByMinor } from '../house/commands-scenes';
import {
  downgradeHaProposalDetailForMinor,
  downgradeHaProposalItemForMinor,
} from '../house/ha-automations-reads';
import {
  answerFor,
  eventFor,
  FIND_MY_AUTOMATIONS_MINOR,
  HELPDESK_AUTOMATIONS_MINOR,
  MAIL_AUTOMATIONS_MINOR,
  runFor,
  T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR,
  T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR,
} from './older-apps';

/* The contracts an app below minor 3 decodes with: the release before mail triggers had none of these. */
type Member = z.ZodObject<{ kind: z.ZodLiteral<string> }>;
const kindOf = (o: unknown) => (o as Member).shape.kind.value;
const union = (members: unknown[]) =>
  z.discriminatedUnion('kind', members as unknown as [Member, ...Member[]]);
const OlderDefinition = AutomationDefinition.extend({
  triggers: z
    .array(union(AutomationTrigger.options.filter((o) => !['mail', 'thing'].includes(kindOf(o)))))
    .min(1),
  steps: z
    .array(
      union(
        AutomationStep.options
          .filter((o) => kindOf(o) !== 'connection_actions')
          .map((o) =>
            kindOf(o) === 'dispatch_agent' ? (o as Member).omit({ proposeActions: true } as never) : o,
          ),
      ),
    )
    .min(1),
  recipe: AutomationRecipe.extend({
    when: union(RecipeWhen.options.filter((o) => kindOf(o) !== 'mail')),
  }).optional(),
});
const OlderAutomation = AutomationSchema.extend({
  draft: OlderDefinition.nullable(),
  definition: OlderDefinition.nullable(),
  glance: AutomationGlance.extend({
    source: z.enum(['github', 'tracker', 'schedule', 'message', 'reaction', 'webhook', 'manual']),
  }).nullable(),
});
const OlderRun = AutomationRunSchema.extend({
  trigger: AutomationTriggerInfo.extend({
    kind: z.enum(['message_posted', 'reaction_added', 'schedule', 'github', 'webhook', 'manual', 'tracker']),
  }),
  steps: z.array(
    AutomationRunStep.extend({
      kind: z
        .enum([
          'dispatch_agent',
          'post_message',
          'request_approval',
          'wait',
          'condition',
          'open_pull_request',
          'http_callback',
          'github_comment',
          'tracker_update',
          'merge_pull_request',
          'tracker_reply',
          'tracker_decision',
          'unknown',
        ])
        .catch('unknown'),
    }),
  ),
});
const OlderEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('automation.updated'), automation: OlderAutomation }),
  z.object({ type: z.literal('automation.run.updated'), run: OlderRun }),
]);

const at = '2026-11-22T10:00:00.000Z';
const definition = AutomationDefinition.parse(
  recipeDefinition({
    when: { kind: 'mail', connectionId: 'con_mail', from: 'example.com' },
    job: 'custom',
    instructions: 'File the invoice.',
    conversationId: 'cnv_chat',
  }),
);
const automation: Automation = AutomationSchema.parse({
  id: 'aut_1',
  burrowId: 'bur_hq',
  name: 'Handle mail from example.com',
  description: '',
  status: 'published',
  currentVersion: 1,
  draft: definition,
  draftJson: null,
  draftProblems: [],
  draftHash: null,
  definition,
  principalId: 'prn_auto',
  createdById: 'prn_mara',
  createdAt: at,
  updatedAt: at,
  publishedById: 'prn_mara',
  triggerSummary: 'When mail from example.com arrives in your inbox',
  summary: '',
  deletedAt: null,
  grants: [],
  webhook: { enabled: false, hasSecret: false, path: '/webhooks/automations/aut_1' },
  nextRunAt: null,
  lastRun: null,
  recentRuns: [],
  glance: {
    source: 'mail',
    repo: null,
    trigger: 'When mail from example.com arrives in your inbox',
    agentStep: true,
    room: 'Chat',
    does: [],
  },
  waitingPlanId: null,
  talk: null,
});
const step = (stepId: string, index: number, kind: string) => ({
  stepId,
  index,
  kind,
  name: stepId,
  state: 'pending',
  attempt: 0,
  startedAt: null,
  finishedAt: null,
  wakeAt: null,
  inputSummary: '',
  output: {},
  error: null,
  dispatchId: null,
  approvalId: null,
  approvalNumber: null,
  messageIds: [],
  prNumber: null,
  runNumbers: [],
});
const run: AutomationRun = AutomationRunSchema.parse({
  id: 'arn_1',
  number: 1,
  burrowId: 'bur_hq',
  automationId: 'aut_1',
  automationName: 'Handle mail from example.com',
  version: 1,
  status: 'waiting',
  trigger: {
    kind: 'mail',
    summary: 'Mail from billing@example.com: “Invoice”',
    actorId: 'prn_mail',
    eventId: 'evt_1',
    messageId: null,
    scheduledFor: null,
  },
  conversationId: 'cnv_chat',
  threadRootId: null,
  causalDepth: 0,
  startedById: null,
  test: false,
  createdAt: at,
  startedAt: at,
  finishedAt: null,
  error: null,
  tokens: null,
  steps: [step('ask', 0, 'dispatch_agent'), step('act', 1, 'connection_actions')],
});

describe('what an older app gets of mail automations', () => {
  it('can’t read them as they are: a mail run drops out of the history and its live update is refused', () => {
    expect(decodeTolerant(z.object({ runs: z.array(OlderRun) }), { runs: [run] })).toMatchObject({
      ok: true,
      data: { runs: [] },
    });
    expect(decodeTolerant(OlderEvent, { type: 'automation.run.updated', run }).ok).toBe(false);
    expect(decodeTolerant(OlderEvent, { type: 'automation.updated', automation }).ok).toBe(false);
  });

  it('gets a form it reads whole, below minor 3; a newer app gets everything', () => {
    const minor = MAIL_AUTOMATIONS_MINOR - 1;
    const runs = answerFor('automations.runs', { runs: [run] }, minor) as { runs: AutomationRun[] };
    const listed = decodeTolerant(z.object({ runs: z.array(OlderRun) }), runs);
    expect(listed).toMatchObject({ ok: true, skipped: [] });
    expect(runs.runs[0]?.trigger).toMatchObject({ kind: 'message_posted', summary: run.trigger.summary });
    expect(runs.runs[0]?.steps.map((s) => s.kind)).toEqual(['dispatch_agent', 'unknown']);

    const list = answerFor('automations.list', { automations: [automation] }, minor);
    expect(decodeTolerant(z.object({ automations: z.array(OlderAutomation) }), list)).toMatchObject({
      ok: true,
      skipped: [],
    });
    const detail = answerFor('automations.run', { run, automation }, minor) as {
      run: AutomationRun;
      automation: Automation;
    };
    expect(decodeTolerant(z.object({ run: OlderRun, automation: OlderAutomation }), detail)).toMatchObject({
      ok: true,
      skipped: [],
    });
    expect(detail.automation).toMatchObject({ definition: null, draft: null, glance: { source: 'message' } });
    for (const event of [
      { type: 'automation.run.updated' as const, run },
      { type: 'automation.updated' as const, automation },
    ])
      expect(decodeTolerant(OlderEvent, eventFor(event, minor))).toMatchObject({ ok: true, skipped: [] });
    expect(() => answerFor('automations.export', { definition }, minor)).toThrow(/Update the app/);

    // An automation without any of it stays whole for an older app too.
    const plain = { ...automation, glance: null, definition: null, draft: null };
    expect(answerFor('automations.get', { automation: plain }, minor)).toEqual({ automation: plain });

    // A newer app, and a caller outside a session, get everything.
    for (const newer of [MAIL_AUTOMATIONS_MINOR, undefined]) {
      expect(answerFor('automations.runs', { runs: [run] }, newer)).toEqual({ runs: [run] });
      expect(eventFor({ type: 'automation.updated', automation }, newer)).toEqual({
        type: 'automation.updated',
        automation,
      });
    }
  });
});

describe('what an app below minor 4 gets of Find My automations', () => {
  const findmy = AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [
      {
        kind: 'findmy',
        connectionId: 'con_findmy01',
        person: '0123456789ab',
        name: 'Mara Visser',
        change: 'arrives',
        place: 'Home',
      },
    ],
    steps: [{ id: 'tell', kind: 'post_message', text: '{{trigger.text}}' }],
  });
  const arrives: Automation = {
    ...automation,
    definition: findmy,
    draft: findmy,
    glance: automation.glance ? { ...automation.glance, source: 'findmy' } : null,
  };
  const ran: AutomationRun = {
    ...run,
    trigger: { ...run.trigger, kind: 'findmy', summary: 'Mara Visser is now at Home' },
    steps: [step('tell', 0, 'post_message')] as AutomationRun['steps'],
  };
  const MINOR_3 = FIND_MY_AUTOMATIONS_MINOR - 1;

  it('a form it reads: no definition, a message’s source and trigger; mail automations stay whole', () => {
    const got = answerFor('automations.get', { automation: arrives }, MINOR_3) as { automation: Automation };
    expect(got.automation).toMatchObject({ definition: null, draft: null, glance: { source: 'message' } });
    const runs = answerFor('automations.runs', { runs: [ran] }, MINOR_3) as { runs: AutomationRun[] };
    expect(runs.runs[0]?.trigger).toMatchObject({ kind: 'message_posted', summary: ran.trigger.summary });
    expect(() => answerFor('automations.export', { definition: findmy }, MINOR_3)).toThrow(/Update the app/);
    // At minor 3 a mail automation is read as it is.
    const mail = answerFor('automations.get', { automation }, MINOR_3) as { automation: Automation };
    expect(mail.automation).toMatchObject({ glance: { source: 'mail' } });
    expect(mail.automation.definition).not.toBeNull();
    expect(answerFor('automations.runs', { runs: [run] }, MINOR_3)).toEqual({ runs: [run] });
  });

  it('everything from minor 4 on', () => {
    for (const newer of [FIND_MY_AUTOMATIONS_MINOR, undefined]) {
      expect(answerFor('automations.get', { automation: arrives }, newer)).toEqual({ automation: arrives });
      expect(eventFor({ type: 'automation.run.updated', run: ran }, newer)).toEqual({
        type: 'automation.run.updated',
        run: ran,
      });
    }
  });
});

it('shows monitoring as plain text on a session below minor 9', () => {
  const monitoring = AutomationDefinition.parse({
    ...definition,
    recipe: undefined,
    triggers: [{ kind: 'thing', event: 'down', thing: 'server:pve-02', name: 'pve-02' }],
  });
  const withThing = {
    ...automation,
    definition: monitoring,
    draft: null,
    glance: { ...automation.glance, source: 'thing' },
  };
  expect(answerFor('automations.get', { automation: withThing }, 8)).toMatchObject({
    automation: { definition: null, glance: { source: 'message' } },
  });
  expect(answerFor('automations.get', { automation: withThing }, 9)).toMatchObject({
    automation: { definition: monitoring, glance: { source: 'thing' } },
  });
  const message = { text: 'I’ll tell you if pve-02 goes down.', card: { kind: 'thing_watch' } };
  expect(answerFor('messages.thread', { root: message, replies: [message] }, 8)).toEqual({
    root: { ...message, card: null },
    replies: [{ ...message, card: null }],
  });
  // Minor 9..17 apps still read thing automations and thing_watch cards intact.
  expect(answerFor('messages.thread', { root: message, replies: [message] }, 17)).toEqual({
    root: message,
    replies: [message],
  });
});

it('hides definitions with t3Review.maxRounds from sessions below minor 18', () => {
  const withRounds = AutomationDefinition.parse(
    recipeDefinition({
      when: { kind: 'tracker', connectionId: 'con_prod', itemKinds: ['bug'] },
      job: 'assess',
      instructions: 'Assess this report.',
      conversationId: 'cnv_chat',
      repo: 'acme/product',
      t3: 't3',
      t3Review: { model: 'gpt-6.1-sol', effort: 'xhigh', maxRounds: 3 },
      fix: { mode: 'auto', minImportance: 'high', merge: 'checks' },
    }),
  );
  const autoWithRounds: Automation = {
    ...automation,
    definition: withRounds,
    draft: withRounds,
    glance: automation.glance ? { ...automation.glance, source: 'tracker' } : null,
  };
  const olderMinor = T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR - 1;
  expect(answerFor('automations.get', { automation: autoWithRounds }, olderMinor)).toMatchObject({
    automation: { definition: null, draft: null, glance: { source: 'tracker' } },
  });
  expect(() => answerFor('automations.export', { definition: withRounds }, olderMinor)).toThrow(
    /Update the app/,
  );
  for (const newer of [T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR, undefined]) {
    expect(answerFor('automations.get', { automation: autoWithRounds }, newer)).toEqual({
      automation: autoWithRounds,
    });
  }
});

describe('review rounds an app reads', () => {
  const withRounds = (maxRounds: number) =>
    AutomationDefinition.parse(
      recipeDefinition({
        when: { kind: 'tracker', connectionId: 'con_prod', itemKinds: ['bug'] },
        job: 'assess',
        instructions: 'Assess this report.',
        conversationId: 'cnv_chat',
        repo: 'acme/product',
        t3: 't3',
        t3Review: { model: 'gpt-6.1-sol', effort: 'xhigh', maxRounds },
        fix: { mode: 'auto', minImportance: 'high', merge: 'checks' },
      }),
    );
  const auto = (definition: AutomationDefinition, draft = definition): Automation => ({
    ...automation,
    definition,
    draft,
    glance: automation.glance ? { ...automation.glance, source: 'tracker' } : null,
  });
  const [three, four, ten] = [withRounds(3), withRounds(4), withRounds(10)];
  // What an app at minor 18 or 19 decodes with: its `t3Review` takes at most three rounds and nothing else.
  const t3Review = AutomationRecipe.shape.t3Review.unwrap();
  const ThreeRoundsDefinition = AutomationDefinition.extend({
    recipe: AutomationRecipe.extend({
      t3Review: t3Review
        .extend({ maxRounds: z.number().int().min(1).max(3).optional() })
        .strict()
        .optional(),
    }).optional(),
  });
  const ThreeRoundsAutomation = AutomationSchema.extend({
    draft: ThreeRoundsDefinition.nullable(),
    definition: ThreeRoundsDefinition.nullable(),
  });
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;
  const updated = (a: Automation, minor: number | undefined) =>
    eventFor({ type: 'automation.updated', automation: a }, minor);

  it('hides any rounds from an app below minor 18', () => {
    const older = T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR - 1;
    for (const d of [three, four, ten]) {
      expect(get(auto(d), older)).toMatchObject({
        definition: null,
        draft: null,
        glance: { source: 'tracker' },
      });
      expect(updated(auto(d), older)).toMatchObject({ automation: { definition: null, draft: null } });
      expect(() => answerFor('automations.export', { definition: d }, older)).toThrow(/Update the app/);
    }
  });

  it('shows an app at minor 18 or 19 up to three rounds and hides more', () => {
    for (const minor of [T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR, T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR - 1]) {
      expect(get(auto(three), minor)).toEqual(auto(three));
      expect(updated(auto(three), minor)).toEqual({ type: 'automation.updated', automation: auto(three) });
      expect(answerFor('automations.export', { definition: three }, minor)).toEqual({ definition: three });
      for (const more of [four, ten]) {
        expect(get(auto(more), minor)).toMatchObject({
          definition: null,
          draft: null,
          glance: { source: 'tracker' },
        });
        expect(updated(auto(more), minor)).toMatchObject({ automation: { definition: null, draft: null } });
        expect(() => answerFor('automations.export', { definition: more }, minor)).toThrow(/Update the app/);
      }
      // A draft with more rounds is hidden on its own; the published definition stays.
      expect(get(auto(three, ten), minor)).toMatchObject({ definition: three, draft: null });
      expect(get(auto(ten, three), minor)).toMatchObject({ definition: null, draft: three });
      const list = answerFor('automations.list', { automations: [auto(three), auto(ten)] }, minor) as {
        automations: Automation[];
      };
      expect(list.automations.map((a) => [a.definition, a.draft])).toEqual([
        [three, three],
        [null, null],
      ]);
      // What it is sent, it decodes.
      for (const a of [auto(three), auto(four), auto(ten), auto(three, ten)])
        expect(ThreeRoundsAutomation.safeParse(get(a, minor)).success).toBe(true);
      expect(ThreeRoundsAutomation.safeParse(auto(ten)).success).toBe(false);
      // Everything else it got before stays as it was: runs, and messages with their cards.
      const message = { text: 'I’ll tell you if pve-02 goes down.', card: { kind: 'thing_watch' } };
      expect(answerFor('messages.thread', { root: message, replies: [message] }, minor)).toEqual({
        root: message,
        replies: [message],
      });
      const event = { type: 'message.created', message } as unknown as RealtimeEvent;
      expect(eventFor(event, minor)).toEqual(event);
      expect(answerFor('automations.run', { run }, minor)).toEqual({ run });
      expect(eventFor({ type: 'automation.run.updated', run }, minor)).toEqual({
        type: 'automation.run.updated',
        run,
      });
    }
  });

  it('shows every round to an app at minor 20 and outside a session', () => {
    for (const minor of [T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR, undefined])
      for (const d of [three, four, ten]) {
        expect(get(auto(d), minor)).toEqual(auto(d));
        expect(updated(auto(d), minor)).toEqual({ type: 'automation.updated', automation: auto(d) });
        expect(answerFor('automations.export', { definition: d }, minor)).toEqual({ definition: d });
      }
  });
});

describe('automations that act without AI, for an app below minor 22', () => {
  const powerCut = AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [
      {
        kind: 'thing',
        event: 'problem',
        thing: 'server:nas-01',
        check: 'host.ups.on_battery',
        forMinutes: 10,
      },
    ],
    steps: [
      { id: 'off', kind: 'run_action', thing: 'server:nas-01', thingName: 'nas-01', action: 'shut_down' },
      { id: 'tell', kind: 'post_message', text: '{{steps.off.text}}' },
    ],
  });
  const direct: Automation = {
    ...automation,
    definition: powerCut,
    draft: powerCut,
    glance: automation.glance
      ? {
          ...automation.glance,
          source: 'thing',
          does: [{ id: 'act', label: 'Acts without AI', tone: 'changes' }],
        }
      : null,
  };
  const older = AUTOMATIONS_WITHOUT_AI_MINOR - 1;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;
  const doorbell: AutomationRun = {
    ...run,
    trigger: { ...run.trigger, kind: 'protect', summary: 'Someone rang the doorbell' },
    steps: [step('off', 0, 'run_action') as AutomationRun['steps'][number]],
  };

  it('hides the definition and the tag it doesn’t know, and reads a smart home start as a message', () => {
    const got = get(direct, older);
    expect(got).toMatchObject({ definition: null, draft: null, glance: { source: 'thing', does: [] } });
    expect(() => answerFor('automations.export', { definition: powerCut }, older)).toThrow(/Update the app/);
    expect(runFor(doorbell, older).trigger.kind).toBe('message_posted');
    // A step kind it doesn't know is an earlier step to it.
    const OlderStep = AutomationRunStep.extend({
      kind: z.enum(['dispatch_agent', 'post_message', 'unknown']).catch('unknown'),
    });
    expect(OlderStep.parse(doorbell.steps[0]).kind).toBe('unknown');
  });

  it('names a direct step unknown to an app from before mail automations, as it does proposed actions', () => {
    const runs = answerFor('automations.runs', { runs: [doorbell] }, MAIL_AUTOMATIONS_MINOR - 1) as {
      runs: AutomationRun[];
    };
    expect(runs.runs[0]?.steps.map((s) => s.kind)).toEqual(['unknown']);
    // An app from after mail automations falls back by itself, so it gets the step as it is.
    expect(runFor(doorbell, older).steps.map((s) => s.kind)).toEqual(['run_action']);
  });

  it('gives everything to an app at minor 22 and outside a session', () => {
    for (const minor of [AUTOMATIONS_WITHOUT_AI_MINOR, undefined]) {
      expect(get(direct, minor)).toEqual(direct);
      expect(runFor(doorbell, minor)).toEqual(doorbell);
    }
  });
});

describe('help desk automations, for an app below minor 28', () => {
  const tickets = AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [
      { kind: 'helpdesk', connectionId: 'con_desk01', event: 'ticket_created', priorities: ['urgent'] },
    ],
    steps: [{ id: 'tell', kind: 'post_message', text: 'New ticket {{trigger.number}}' }],
  });
  const desk: Automation = {
    ...automation,
    definition: tickets,
    draft: tickets,
    glance: automation.glance ? { ...automation.glance, source: 'tracker' } : null,
  };
  const ticket: AutomationRun = {
    ...run,
    trigger: { ...run.trigger, kind: 'helpdesk', summary: 'New Freshdesk ticket #42' },
    steps: [step('tell', 0, 'post_message')] as AutomationRun['steps'],
  };
  const older = HELPDESK_AUTOMATIONS_MINOR - 1;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;

  it('hides the definition and reads the start as a message', () => {
    for (const minor of [older, AUTOMATIONS_WITHOUT_AI_MINOR - 1, MAIL_AUTOMATIONS_MINOR - 1]) {
      expect(get(desk, minor)).toMatchObject({ definition: null, draft: null });
      expect(runFor(ticket, minor).trigger).toMatchObject({
        kind: 'message_posted',
        summary: ticket.trigger.summary,
      });
      expect(() => answerFor('automations.export', { definition: tickets }, minor)).toThrow(/Update the app/);
    }
    const updated = eventFor({ type: 'automation.run.updated', run: ticket }, older) as {
      run: AutomationRun;
    };
    expect(updated.run.trigger.kind).toBe('message_posted');
    // Every other automation stays as it is for that app.
    expect(get(automation, older)).toEqual(automation);
    expect(runFor(run, older)).toEqual(run);
  });

  it('gives everything to an app at minor 28 and outside a session', () => {
    for (const minor of [HELPDESK_AUTOMATIONS_MINOR, undefined]) {
      expect(get(desk, minor)).toEqual(desk);
      expect(runFor(ticket, minor)).toEqual(ticket);
      expect(answerFor('automations.export', { definition: tickets }, minor)).toEqual({
        definition: tickets,
      });
    }
  });
});

describe('house automations, for an app below HOUSE_AUTOMATIONS_MINOR', () => {
  const lamp = AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [],
    steps: [],
    house: {
      revision: 2,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        { kind: 'capability', deviceId: 'hdv_hall', capabilityId: 'hcp_hall', command: { kind: 'turn_on' } },
      ],
    },
  });
  const hall: Automation = {
    ...automation,
    definition: lamp,
    draft: null,
    glance: automation.glance ? { ...automation.glance, source: 'house' } : null,
    house: {
      owner: 'house',
      targetRunner: 'house',
      placementReasons: [],
      state: 'running_in_house',
      revision: 2,
      houseAckRevision: 2,
      pendingSince: null,
      canDisarm: false,
    },
  };
  const evening: AutomationRun = {
    ...run,
    trigger: { ...run.trigger, kind: 'house', summary: 'Sunset' },
    steps: [step('step_0', 0, 'house')] as AutomationRun['steps'],
  };
  const older = HOUSE_AUTOMATIONS_MINOR - 1;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;

  it('hides the program and its place, and reads the start and the steps as ones it knows', () => {
    for (const minor of [
      older,
      HOUSE_MOVING_MINOR - 1,
      HELPDESK_AUTOMATIONS_MINOR - 1,
      MAIL_AUTOMATIONS_MINOR - 1,
    ]) {
      const got = get(hall, minor);
      expect(got).toMatchObject({ definition: null });
      expect(got.house).toBeUndefined();
      expect(got.glance?.source).not.toBe('house');
    }
    // An app that knows a moved device's `house` start and steps reads a house program's run as it is.
    expect(runFor(evening, older)).toEqual(evening);
    for (const minor of [
      HOUSE_MOVING_MINOR - 1,
      HELPDESK_AUTOMATIONS_MINOR - 1,
      MAIL_AUTOMATIONS_MINOR - 1,
    ]) {
      const seen = runFor(evening, minor);
      expect(seen.trigger.kind).toBe('message_posted');
      expect(seen.steps.map((s) => s.kind)).not.toContain('house');
    }
    // Every other automation stays as it is for that app.
    expect(get(automation, older)).toEqual(automation);
    expect(runFor(run, older)).toEqual(run);
  });

  it('gives everything to an app at HOUSE_AUTOMATIONS_MINOR and outside a session', () => {
    for (const minor of [HOUSE_AUTOMATIONS_MINOR, undefined]) {
      expect(get(hall, minor)).toEqual(hall);
      expect(runFor(evening, minor)).toEqual(evening);
    }
  });
});

describe('extended house automations, for an app below HOUSE_AUTOMATIONS_EXTENDED_MINOR', () => {
  const plainLamp = AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [],
    steps: [],
    house: {
      revision: 1,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        { kind: 'capability', deviceId: 'hdv_hall', capabilityId: 'hcp_hall', command: { kind: 'turn_on' } },
      ],
    },
  });
  const extendedSamples = [
    {
      label: 'trigger id',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset', id: 'dusk' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            command: { kind: 'turn_on' },
          },
        ],
      },
    },
    {
      label: 'trigger condition',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        conditions: [{ kind: 'trigger', ids: ['dusk'] }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            command: { kind: 'turn_on' },
          },
        ],
      },
    },
    {
      label: 'months condition',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        conditions: [{ kind: 'time', months: [11, 12] }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            command: { kind: 'turn_on' },
          },
        ],
      },
    },
    {
      label: 'notify with reading parts',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        steps: [
          {
            kind: 'notify',
            message: 'Temp is [Temp]',
            parts: [
              { kind: 'text', text: 'Temp is ' },
              { kind: 'reading', deviceId: 'hdv_temp', capabilityId: 'hcp_temp', label: 'Temp' },
            ],
          },
        ],
      },
    },
    {
      label: 'light white channel',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_strip',
            capabilityId: 'hcp_strip',
            command: { kind: 'turn_on', rgb: [255, 80, 0], white: 180 },
          },
        ],
      },
    },
    {
      label: 'media source',
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_amp',
            capabilityId: 'hcp_amp',
            command: { kind: 'set_media', source: 'TV' },
          },
        ],
      },
    },
  ] as const;

  const makeHouseAuto = (def: AutomationDefinition): Automation => ({
    ...automation,
    definition: def,
    draft: def,
    glance: automation.glance ? { ...automation.glance, source: 'house' } : null,
    house: {
      owner: 'house',
      targetRunner: 'house',
      placementReasons: [],
      state: 'running_in_house',
      revision: 1,
      houseAckRevision: 1,
      pendingSince: null,
    },
  });

  const olderHouseApp = HOUSE_AUTOMATIONS_EXTENDED_MINOR - 1;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;

  it('hides extended definitions from minor 60–61 apps while keeping house metadata, glance, and plain minor-60 programs intact', () => {
    const plainAuto = makeHouseAuto(plainLamp);
    expect(get(plainAuto, olderHouseApp)).toEqual(plainAuto);

    for (const sample of extendedSamples) {
      const def = AutomationDefinition.parse({
        version: 1,
        conversationId: 'cnv_chat',
        triggers: [],
        steps: [],
        house: sample.house,
      });
      const auto = makeHouseAuto(def);
      const got = get(auto, olderHouseApp);
      expect(got.definition, sample.label).toBeNull();
      expect(got.draft, sample.label).toBeNull();
      expect(got.house, sample.label).toEqual(auto.house);
      expect(got.glance?.source, sample.label).toBe('house');

      const ev = eventFor({ type: 'automation.updated', automation: auto }, olderHouseApp) as {
        automation: Automation;
      };
      expect(ev.automation.definition, sample.label).toBeNull();
      expect(() => answerFor('automations.export', { definition: def }, olderHouseApp)).toThrow(
        /Update the app/,
      );

      for (const current of [HOUSE_AUTOMATIONS_EXTENDED_MINOR, undefined]) {
        expect(get(auto, current), sample.label).toEqual(auto);
        expect(answerFor('automations.export', { definition: def }, current)).toEqual({ definition: def });
      }
    }
  });

  it('downgrades HA proposal reasons, summaries, and extended programs for minor 56–61 apps', () => {
    const extDef = AutomationDefinition.parse({
      version: 1,
      conversationId: 'cnv_chat',
      triggers: [],
      steps: [],
      house: extendedSamples[0].house,
    });
    const detail = {
      kind: 'automation' as const,
      haEntityId: 'automation.example_extended',
      haSourceId: 'example_extended',
      name: 'Example extended',
      haEnabled: true,
      status: 'stays_in_ha' as const,
      changeCount: 0,
      reasonCount: 2,
      topReasonCode: 'media_play_media_not_brought_over' as const,
      topAllowlistCode: null,
      summary: {
        triggers: [{ kind: 'sun' as const, event: 'sunset' as const, offsetMinutes: 0, triggerId: 'dusk' }],
        conditions: [
          { kind: 'trigger' as const, ids: ['dusk'] },
          { kind: 'time' as const, months: [10, 11], negated: true },
          { kind: 'time' as const, after: '22:00', before: '06:00', negated: true },
          { kind: 'time' as const, after: '18:00', before: '23:00', months: [10, 11] },
          { kind: 'time' as const, after: '18:00', before: '23:00' },
        ],
        steps: [
          {
            kind: 'capability' as const,
            targetName: 'Strip',
            command: {
              kind: 'set_color' as const,
              rgb: [10, 20, 30] as [number, number, number],
              white: 120,
            },
          },
          {
            kind: 'capability' as const,
            targetName: 'Receiver',
            command: { kind: 'set_media' as const, source: 'TV' },
          },
        ],
      },
      dependencies: [],
      imported: null,
      configReadable: true,
      sourceMode: 'single',
      changes: [],
      reasons: [
        { code: 'media_play_media_not_brought_over' as const },
        { code: 'unsupported_media_source' as const },
      ],
      program: extDef.house ?? null,
      sequence: null,
      helper: null,
      scene: null,
    };

    const rowOld = downgradeHaProposalItemForMinor(detail, olderHouseApp);
    expect(rowOld.topReasonCode).toBe('unsupported_service');
    expect(rowOld.summary.triggers[0]?.triggerId).toBeUndefined();
    expect(rowOld.summary.conditions).toEqual([
      { kind: 'logic', operator: 'all', count: 1 },
      { kind: 'logic', operator: 'not', count: 1 },
      { kind: 'logic', operator: 'not', count: 1 },
      { kind: 'logic', operator: 'all', count: 1 },
      { kind: 'time', after: '18:00', before: '23:00' },
    ]);
    expect(rowOld.summary.steps[0]?.kind === 'capability' ? rowOld.summary.steps[0].command : null).toEqual({
      kind: 'set_color',
      rgb: [10, 20, 30],
    });
    expect(rowOld.summary.steps[1]?.kind === 'capability' ? rowOld.summary.steps[1].command : null).toEqual({
      kind: 'set_value',
      value: 'TV',
    });

    const detailOld = downgradeHaProposalDetailForMinor(detail, olderHouseApp);
    expect(detailOld.reasons.map((r) => r.code)).toEqual([
      'unsupported_service',
      'unsupported_service_option',
    ]);
    expect(detailOld.program).toBeNull();

    // Minor 69 and outside-session get the full detail untouched.
    expect(downgradeHaProposalDetailForMinor(detail, HOUSE_AUTOMATIONS_EXTENDED_MINOR)).toEqual(detail);
    expect(downgradeHaProposalDetailForMinor(detail, undefined)).toEqual(detail);
  });

  it('refuses older apps below minor 69 from overwriting a scene that holds a white level', () => {
    const withWhite = [
      {
        deviceId: 'hdv_strip',
        capabilityId: 'hcp_strip',
        action: { kind: 'turn_on' as const, rgb: [255, 80, 0] as [number, number, number], white: 180 },
      },
    ];
    const withoutWhite = [
      {
        deviceId: 'hdv_strip',
        capabilityId: 'hcp_strip',
        action: { kind: 'turn_on' as const, rgb: [255, 80, 0] as [number, number, number] },
      },
    ];

    let caught: unknown;
    try {
      assertSceneEditableByMinor(withWhite, olderHouseApp);
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      code: 'unavailable',
      extra: { details: { code: 'update_app' } },
    });

    // Older apps may still edit scenes without a white level, and minor 69 / outside-session may edit any scene.
    expect(() => assertSceneEditableByMinor(withoutWhite, olderHouseApp)).not.toThrow();
    expect(() => assertSceneEditableByMinor(withWhite, HOUSE_AUTOMATIONS_EXTENDED_MINOR)).not.toThrow();
    expect(() => assertSceneEditableByMinor(withWhite, undefined)).not.toThrow();
  });

  it('hides minor-84 trigger_device parts, new helpers, and or-group checks from apps below HOUSE_IMPORT_LEFTOVERS_MINOR', () => {
    const beforeLeftovers = HOUSE_IMPORT_LEFTOVERS_MINOR - 1;
    const leftoverDef = AutomationDefinition.parse({
      version: 1,
      conversationId: 'cnv_chat',
      triggers: [],
      steps: [],
      house: {
        revision: 1,
        mode: 'restart',
        triggers: [
          { kind: 'event', deviceId: 'hdv_dimmer', capabilityId: 'hcp_dimmer', eventKind: 'double_press' },
        ],
        conditions: [],
        steps: [
          {
            kind: 'notify',
            severity: 'info',
            message: 'Pressed',
            parts: [
              { kind: 'trigger_device', field: 'name' },
              { kind: 'text', text: ' pressed' },
            ],
          },
        ],
      },
    });
    const autoWithLeftovers: Automation = { ...automation, definition: leftoverDef, draft: null };
    const oldGet = answerFor('automations.get', { automation: autoWithLeftovers }, beforeLeftovers) as {
      automation: Automation;
    };
    expect(oldGet.automation.definition).toBeNull();
    const newGet = answerFor(
      'automations.get',
      { automation: autoWithLeftovers },
      HOUSE_IMPORT_LEFTOVERS_MINOR,
    ) as { automation: Automation };
    expect(newGet.automation.definition).toEqual(leftoverDef);

    const detail = {
      kind: 'automation' as const,
      haEntityId: 'automation.or_demo',
      haSourceId: 'or_demo',
      name: 'Or demo',
      haEnabled: true,
      status: 'can_move' as const,
      topReasonCode: null,
      topAllowlistCode: null,
      changeCount: 0,
      reasonCount: 0,
      summary: {
        triggers: [
          { kind: 'helper' as const, helperName: 'House mode', change: 'select' as const, toText: 'Night' },
        ],
        conditions: [
          {
            kind: 'logic' as const,
            operator: 'any' as const,
            count: 2,
            checks: [
              { kind: 'state' as const, targetName: 'Hall lamp', values: ['on'] },
              { kind: 'state' as const, targetName: 'Kitchen lamp', values: ['on'] },
            ],
          },
        ],
        steps: [
          { kind: 'helper' as const, helperName: 'Door opens', operation: { op: 'number_reset' as const } },
          {
            kind: 'helper' as const,
            helperName: 'House mode',
            operation: { op: 'select_option' as const, option: 'Night' },
          },
          {
            kind: 'notify' as const,
            message: 'in pressed',
            parts: [
              { kind: 'trigger_device' as const, field: 'name' as const },
              { kind: 'text' as const, text: ' in ' },
              { kind: 'trigger_device' as const, field: 'room' as const },
              { kind: 'text' as const, text: ' pressed' },
            ],
          },
          { kind: 'notify' as const, message: 'Door opened' },
          { kind: 'wait' as const, seconds: 10 },
        ],
      },
      dependencies: [],
      imported: null,
      configReadable: true,
      sourceMode: 'single',
      changes: [{ code: 'helper_min_length_lowered' as const, from: '5', to: '2' }],
      reasons: [],
      program: leftoverDef.house ?? null,
      sequence: null,
      helper: null,
      scene: null,
    };

    const downgraded = downgradeHaProposalDetailForMinor(detail, beforeLeftovers);
    expect(downgraded.program).toBeNull();
    expect(downgraded.summary.conditions).toEqual([{ kind: 'logic', operator: 'any', count: 2 }]);
    expect(downgraded.summary.triggers).toEqual([{ kind: 'event', targetName: 'House mode' }]);
    expect(downgraded.summary.steps).toEqual([
      { kind: 'notify', message: 'Door opened' },
      { kind: 'wait', seconds: 10 },
    ]);
    expect(downgraded.changes).toEqual([{ code: 'helper_current_value_clamped', from: '5', to: '2' }]);

    expect(downgradeHaProposalDetailForMinor(detail, HOUSE_IMPORT_LEFTOVERS_MINOR)).toEqual(detail);
  });
});
