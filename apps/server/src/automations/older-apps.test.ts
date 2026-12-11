import {
  type Approval,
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
  type InboxItem,
  type RealtimeEvent,
  RecipeWhen,
  recipeDefinition,
  type TrackerItemView,
} from '@whombat/core';
import {
  AUTOMATIONS_WITHOUT_AI_MINOR,
  decodeTolerant,
  QUIET_AUTOMATIONS_MINOR,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  answerFor,
  eventFor,
  FIND_MY_AUTOMATIONS_MINOR,
  HELPDESK_AUTOMATIONS_MINOR,
  MAIL_AUTOMATIONS_MINOR,
  runFor,
  T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR,
  T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR,
  TRACKER_FINDINGS_AUTOMATIONS_MINOR,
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

  it('a form it reads: no definition, a message’s source and trigger; mail automations stay whole; newer apps get all', () => {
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
    // Everything from minor 4 on, and outside a session.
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
  const stripYes = (d: AutomationDefinition): AutomationDefinition => ({
    ...d,
    steps: d.steps.map((s) => {
      if (s.kind !== 'request_approval' || !('yes' in s)) return s;
      const { yes: _yes, ...rest } = s;
      return rest as typeof s;
    }),
  });
  const stripped = (a: Automation, minor: number | undefined): Automation =>
    minor !== undefined && minor < TRACKER_FINDINGS_AUTOMATIONS_MINOR
      ? {
          ...a,
          definition: a.definition ? stripYes(a.definition) : null,
          draft: a.draft ? stripYes(a.draft) : null,
        }
      : a;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;
  const updated = (a: Automation, minor: number | undefined) =>
    eventFor({ type: 'automation.updated', automation: a }, minor);

  it('hides any rounds from an app below minor 18', () => {
    const older = T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR - 1;
    for (const d of [three, ten]) {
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
      const threeOld = stripYes(three);
      expect(get(auto(three), minor)).toEqual(stripped(auto(three), minor));
      expect(updated(auto(three), minor)).toEqual({
        type: 'automation.updated',
        automation: stripped(auto(three), minor),
      });
      expect(answerFor('automations.export', { definition: three }, minor)).toEqual({ definition: threeOld });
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
      expect(get(auto(three, ten), minor)).toMatchObject({ definition: threeOld, draft: null });
      expect(get(auto(ten, three), minor)).toMatchObject({ definition: null, draft: threeOld });
      const list = answerFor('automations.list', { automations: [auto(three), auto(ten)] }, minor) as {
        automations: Automation[];
      };
      expect(list.automations.map((a) => [a.definition, a.draft])).toEqual([
        [threeOld, threeOld],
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
        const expected = minor === undefined ? d : stripYes(d);
        expect(get(auto(d), minor)).toEqual(stripped(auto(d), minor));
        expect(updated(auto(d), minor)).toEqual({
          type: 'automation.updated',
          automation: stripped(auto(d), minor),
        });
        expect(answerFor('automations.export', { definition: d }, minor)).toEqual({ definition: expected });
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
    // An app at minor 22, and a caller outside a session, get everything.
    for (const minor of [AUTOMATIONS_WITHOUT_AI_MINOR, undefined]) {
      expect(get(direct, minor)).toEqual(direct);
      expect(runFor(doorbell, minor)).toEqual(doorbell);
    }
  });

  it('names a direct step unknown to an app from before mail automations, as it does proposed actions', () => {
    const runs = answerFor('automations.runs', { runs: [doorbell] }, MAIL_AUTOMATIONS_MINOR - 1) as {
      runs: AutomationRun[];
    };
    expect(runs.runs[0]?.steps.map((s) => s.kind)).toEqual(['unknown']);
    // An app from after mail automations falls back by itself, so it gets the step as it is.
    expect(runFor(doorbell, older).steps.map((s) => s.kind)).toEqual(['run_action']);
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

  it('hides the definition and reads the start as a message; a newer app gets everything', () => {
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
    // An app at minor 28, and a caller outside a session, get everything.
    for (const minor of [HELPDESK_AUTOMATIONS_MINOR, undefined]) {
      expect(get(desk, minor)).toEqual(desk);
      expect(runFor(ticket, minor)).toEqual(ticket);
      expect(answerFor('automations.export', { definition: tickets }, minor)).toEqual({
        definition: tickets,
      });
    }
  });
});

describe('quiet agent steps, for an app below minor 122', () => {
  const recipe = {
    when: {
      kind: 'schedule' as const,
      schedule: { kind: 'interval' as const, everyMinutes: 15 },
      timeZone: 'UTC',
    },
    job: 'custom' as const,
    instructions: 'Look for new tickets.',
    conversationId: 'cnv_chat',
  };
  const quietly = AutomationDefinition.parse(recipeDefinition({ ...recipe, quiet: true }));
  const plain = AutomationDefinition.parse(recipeDefinition(recipe));
  const checks: Automation = { ...automation, definition: quietly, draft: quietly, glance: null };
  const loud: Automation = { ...automation, definition: plain, draft: plain, glance: null };
  const older = QUIET_AUTOMATIONS_MINOR - 1;
  const get = (a: Automation, minor: number | undefined) =>
    (answerFor('automations.get', { automation: a }, minor) as { automation: Automation }).automation;

  it('hides a definition with a quiet step from an older app, in answers and live updates alike', () => {
    for (const minor of [older, HELPDESK_AUTOMATIONS_MINOR - 1, MAIL_AUTOMATIONS_MINOR - 1]) {
      expect(get(checks, minor)).toMatchObject({ definition: null, draft: null });
      expect(() => answerFor('automations.export', { definition: quietly }, minor)).toThrow(/Update the app/);
    }
    const updated = eventFor({ type: 'automation.updated', automation: checks }, older) as {
      automation: Automation;
    };
    expect(updated.automation).toMatchObject({ definition: null, draft: null });
    // One without it stays whole for that app, a help desk one too.
    expect(get(loud, older)).toEqual(loud);
    expect(get(automation, older)).toEqual(automation);
  });

  it('gives everything to an app at minor 122 and outside a session', () => {
    for (const minor of [QUIET_AUTOMATIONS_MINOR, undefined]) {
      expect(get(checks, minor)).toEqual(checks);
      expect(answerFor('automations.export', { definition: quietly }, minor)).toEqual({
        definition: quietly,
      });
    }
  });
});

describe('tracker findings and approval yes, for an app below minor 131', () => {
  const watchDef = AutomationDefinition.parse(
    recipeDefinition({
      when: { kind: 'tracker', connectionId: 'con_acme', itemKinds: ['finding'] },
      job: 'assess',
      instructions: 'Look into this monitoring finding.',
      repo: 'acme/desk',
      fix: { mode: 'ask' },
      conversationId: 'cnv_chat',
    }),
  );
  const reportFixDef = AutomationDefinition.parse(
    recipeDefinition({
      when: { kind: 'tracker', connectionId: 'con_acme', itemKinds: ['bug', 'feature'] },
      job: 'assess',
      instructions: 'Assess this report.',
      repo: 'acme/desk',
      fix: { mode: 'ask' },
      conversationId: 'cnv_chat',
    }),
  );
  const watchAuto: Automation = { ...automation, definition: watchDef, draft: watchDef, glance: null };
  const reportAuto: Automation = {
    ...automation,
    definition: reportFixDef,
    draft: reportFixDef,
    glance: null,
  };
  const older = TRACKER_FINDINGS_AUTOMATIONS_MINOR - 1;

  const sampleApproval: Approval = {
    id: 'apr_1',
    number: 9,
    burrowId: 'brw_1',
    requesterId: 'aut_1',
    keyId: 'approvals.decide',
    action: { type: 'custom', params: { name: 'continue', keyId: 'approvals.decide', data: {} } },
    title: 'Fix finding #12?',
    question: 'Fix finding #12?',
    target: 'Watch · run #1',
    whatHappens: ['Fix finding #12.'],
    explainer: 'Waits for you.',
    summary: 'Fix finding #12.',
    conditions: [],
    state: 'pending',
    decidedById: null,
    decidedAt: null,
    execution: {
      state: 'idle',
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      resultUrl: null,
      error: null,
    },
    executedAt: null,
    conversationId: 'cnv_chat',
    messageId: 'msg_1',
    involvedIds: [],
    eventId: 'evt_1',
    yes: 'fix',
    createdAt: '2026-12-10T10:00:00.000Z',
  };

  const findingReport: TrackerItemView = {
    connectionId: 'con_acme',
    connection: 'Acme Desk',
    words: { product: 'Acme Desk', team: 'Acme team' },
    reportId: 'fnd_1',
    number: 12,
    title: 'Sync fails',
    type: 'finding',
    organization: null,
    environment: 'production',
    status: 'new',
    priority: 'urgent',
    assessment: null,
    createdAt: '2026-12-10T10:00:00.000Z',
    reporter: { name: null, email: null },
    description: 'Sync failed.',
    expected: '',
    screenshot: null,
    messages: [],
    release: null,
    fix: null,
    finding: {
      severity: 'critical',
      source: 'failure',
      state: 'open',
      firstSeenAt: '2026-12-10T10:00:00.000Z',
      lastSeenAt: '2026-12-10T10:10:00.000Z',
      occurrences: 3,
      reopened: 0,
    },
  };

  it('hides finding/yes=fix definitions, strips default yes on readable ones, and sanitizes approvals and tracker items below minor 131', () => {
    const gotWatch = (
      answerFor('automations.get', { automation: watchAuto }, older) as { automation: Automation }
    ).automation;
    expect(gotWatch.definition).toBeNull();
    expect(gotWatch.draft).toBeNull();
    expect(() => answerFor('automations.export', { definition: watchDef }, older)).toThrow(/Update the app/);

    const gotReport = (
      answerFor('automations.get', { automation: reportAuto }, older) as { automation: Automation }
    ).automation;
    expect(gotReport.definition).not.toBeNull();
    const approveStep = gotReport.definition?.steps.find((s) => s.kind === 'request_approval');
    expect(approveStep).toBeDefined();
    expect(approveStep && 'yes' in approveStep).toBe(false);

    const list = answerFor('approvals.list', { approvals: [sampleApproval], before: null }, older) as {
      approvals: Approval[];
    };
    expect('yes' in (list.approvals[0] ?? {})).toBe(false);
    const liveApproval = eventFor({ type: 'approval.updated', approval: sampleApproval }, older) as {
      approval: Approval;
    };
    expect('yes' in liveApproval.approval).toBe(false);
    const inboxItem: InboxItem = {
      id: 'ntf_1',
      burrowId: 'brw_1',
      principalId: 'prc_1',
      kind: 'needs_you',
      actorId: 'aut_1',
      where: '#ops',
      text: 'Fix finding #12?',
      link: { type: 'approval', number: 9, in: { type: 'chat', id: 'cnv_chat' } },
      approvalId: 'apr_1',
      readAt: null,
      createdAt: '2026-12-10T10:00:00.000Z',
      approval: sampleApproval,
    };
    const inbox = answerFor(
      'notifications.inbox',
      { sections: [{ kind: 'needs_you', title: 'Needs you', items: [inboxItem] }] },
      older,
    ) as { sections: { items: InboxItem[] }[] };
    expect('yes' in (inbox.sections[0]?.items[0]?.approval ?? {})).toBe(false);

    const item = answerFor('tracker.item', { report: findingReport, can: { update: false } }, older) as {
      report: TrackerItemView;
    };
    expect(item.report.type).toBe('bug');
    expect('finding' in item.report).toBe(false);

    const samples = answerFor(
      'automations.samples',
      {
        samples: [
          {
            kind: 'report',
            connectionId: 'con_acme',
            reportId: 'fnd_1',
            number: 12,
            title: 'Sync fails',
            type: 'finding',
            organization: null,
            openedAt: '2026-12-10T10:00:00.000Z',
          },
          {
            kind: 'report',
            connectionId: 'con_acme',
            reportId: 'rep_1',
            number: 5,
            title: 'Bug',
            type: 'bug',
            organization: 'Acme',
            openedAt: '2026-12-10T10:00:00.000Z',
          },
        ],
      },
      older,
    ) as { samples: { reportId: string }[] };
    expect(samples.samples.map((s) => s.reportId)).toEqual(['rep_1']);
  });

  it('passes everything through untouched at minor 131 and outside a session', () => {
    for (const minor of [TRACKER_FINDINGS_AUTOMATIONS_MINOR, undefined]) {
      expect(answerFor('automations.get', { automation: watchAuto }, minor)).toEqual({
        automation: watchAuto,
      });
      expect(answerFor('approvals.get', { approval: sampleApproval }, minor)).toEqual({
        approval: sampleApproval,
      });
      expect(answerFor('tracker.item', { report: findingReport, can: { update: false } }, minor)).toEqual({
        report: findingReport,
        can: { update: false },
      });
      expect(eventFor({ type: 'approval.updated', approval: sampleApproval }, minor)).toEqual({
        type: 'approval.updated',
        approval: sampleApproval,
      });
    }
  });
});
