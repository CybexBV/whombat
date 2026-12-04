/**
 * The demo world's automations (automations-tab.md AP-6312; automation-page.md AP-6337): what the Automations tab lists
 * in fixture mode, so the tab and an automation's page are seen and screenshotted with something in them — a report
 * flow on the made-up Acme Desk tracker that fixes and merges, a GitHub one with a run waiting for a yes, and a weekday check; each with a real
 * definition (core recipes), so its page says what happens step by step. Two house automations: the hall lights at
 * sunset run in the house itself, the garden watering at sunrise is moving there from Whombat; What Whombat watches for
 * house automations answers with its three switches. The switches change in memory; an automation's runs are its
 * recent runs.
 */

import {
  fixtureHouseAutomationSettled,
  fixtureHouseAutomationSwitched,
} from '@whombat/client/house/fixtures';
import {
  type Automation,
  AutomationDefinition,
  type AutomationHouseState,
  type AutomationRun,
  type AutomationRunStep,
  type AutomationRunSummary,
  automationGlance,
  definitionGrants,
  type RecipeFix,
  recipeDefinition,
} from '@whombat/core';
import type { HouseAutomationsSetWatchBody, HouseAutomationWatchCheckView } from '@whombat/core/contracts';
import { AGENT, BURROW_ID, mara } from '@whombat/fixtures';
import { deviceLocale } from '../i18n/locale';
import { DEFAULT_CHAT_ID } from './assistant';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const HOUR = 3_600_000;
const NOW = Date.parse('2026-09-24T11:40:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

function runs(
  id: string,
  statuses: AutomationRunSummary['status'][],
  waiting = false,
): AutomationRunSummary[] {
  return statuses.map((status, i) => ({
    id: `arn_${id}_${i}`,
    number: statuses.length - i,
    status,
    startedAt: ago(2 + i * 20),
    finishedAt: status === 'waiting' ? null : ago(2 + i * 20 - 0.1),
    waitingOn: waiting && i === 0 ? 'approval' : null,
  }));
}

type RecipeInput = Parameters<typeof recipeDefinition>[0];

const definitionOf = (input: Omit<RecipeInput, 'conversationId' | 'instructions'>) =>
  AutomationDefinition.parse(
    recipeDefinition({
      instructions: 'Do what the job says.',
      conversationId: DEFAULT_CHAT_ID,
      ...input,
    } as RecipeInput),
  );

const FIX: Pick<RecipeFix, 'mode' | 'minImportance' | 'maxPerDay' | 'merge'> = {
  mode: 'auto',
  minImportance: 'high',
  maxPerDay: 5,
  merge: 'checks',
};

/** A house automation's definition: its triggers and steps live in the house program. */
const houseDefinitionOf = (house: NonNullable<AutomationDefinition['house']>) =>
  AutomationDefinition.parse({ version: 1, conversationId: DEFAULT_CHAT_ID, triggers: [], steps: [], house });

const houseGlance = (definition: AutomationDefinition, locale?: string) =>
  automationGlance(
    definition,
    { conversationTitle: (id) => (id === DEFAULT_CHAT_ID ? 'Chat' : undefined) },
    locale,
  );

const HALL_LIGHTS = houseDefinitionOf({
  revision: 2,
  triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -15 }],
  conditions: [],
  steps: [
    {
      kind: 'capability',
      id: 'lights',
      deviceId: 'hdv_hall-lights',
      capabilityId: 'hcp_hall-lights-power',
      command: { kind: 'turn_on', brightness: 70 },
      onError: 'continue',
    },
  ],
  mode: 'restart',
  maxRunsPerHour: 4,
});

const GARDEN = houseDefinitionOf({
  revision: 5,
  triggers: [{ kind: 'sun', event: 'sunrise', offsetMinutes: 0 }],
  conditions: [],
  steps: [
    {
      kind: 'capability',
      id: 'valve',
      deviceId: 'hdv_garden-valve',
      capabilityId: 'hcp_garden-valve-open',
      command: { kind: 'turn_on' },
      durationSeconds: 900,
      onError: 'stop',
    },
  ],
  mode: 'restart',
  maxRunsPerHour: 1,
});

const HALL_LIGHTS_HOUSE: AutomationHouseState = {
  owner: 'house',
  targetRunner: 'house',
  placementReasons: ['all_native'],
  state: 'running_in_house',
  revision: 2,
  houseAckRevision: 2,
  pendingSince: null,
};

/** It used a Home Assistant valve; the valve is the house's own now, so it moves from Whombat to the house. */
const GARDEN_HOUSE: AutomationHouseState = {
  owner: 'server',
  targetRunner: 'house',
  placementReasons: ['all_native'],
  state: 'moving_to_house',
  revision: 5,
  houseAckRevision: 4,
  pendingSince: ago(0.3),
};

/** What Whombat watches for house automations, as the server words its three checks in the box's language. */
const HOUSE_WATCH_TITLES: Record<'en' | 'nl', Record<HouseAutomationWatchCheckView['id'], string>> = {
  en: {
    'house.automation_failed': 'A house automation didn’t work',
    'house.automation_refused': 'A house automation was stopped',
    'house.automation_deadline_failed': 'A watering valve or siren is still on',
  },
  nl: {
    'house.automation_failed': 'Een huisautomatisering werkte niet',
    'house.automation_refused': 'Een huisautomatisering werd tegengehouden',
    'house.automation_deadline_failed': 'Een sproeiklep of sirene staat nog aan',
  },
};

function houseWatch(): HouseAutomationWatchCheckView[] {
  return (
    ['house.automation_failed', 'house.automation_refused', 'house.automation_deadline_failed'] as const
  ).map((id) => {
    const startsOn = id !== 'house.automation_refused';
    return { id, title: HOUSE_WATCH_TITLES.en[id], on: startsOn, startsOn };
  });
}

function automation(
  id: string,
  name: string,
  description: string,
  definition: AutomationDefinition,
  glance: NonNullable<Automation['glance']>,
  recent: AutomationRunSummary[],
): Automation {
  return {
    id: `aut_${id}`,
    burrowId: BURROW_ID,
    name,
    description,
    status: 'published',
    currentVersion: 1,
    draft: null,
    draftJson: null,
    draftProblems: [],
    draftHash: null,
    definition,
    principalId: AGENT.id,
    createdById: mara.id,
    createdAt: ago(24 * 30),
    updatedAt: ago(24 * 2),
    publishedById: mara.id,
    triggerSummary: glance.trigger,
    summary: '',
    deletedAt: null,
    grants: definitionGrants(definition),
    webhook: { enabled: false, hasSecret: false, path: '' },
    nextRunAt: null,
    lastRun: recent[0] ?? null,
    recentRuns: recent,
    glance,
    waitingPlanId: null,
    talk: null,
  };
}

function automations(): Automation[] {
  return [
    automation(
      'tracker',
      'Assess and fix Acme Desk reports',
      'Neo looks at every new report, answers the customer and fixes clear bugs itself, up to merging the fix.',
      definitionOf({
        when: {
          kind: 'tracker',
          connectionId: 'con_tracker',
          itemKinds: ['bug', 'feature'],
          words: { product: 'Acme Desk', team: 'Acme team' },
        },
        job: 'assess',
        repo: 'lumio/billing',
        fix: FIX,
        writeBack: true,
        replyToCustomer: true,
      }),
      {
        source: 'tracker',
        repo: null,
        trigger: 'New report in Acme Desk',
        agentStep: true,
        room: 'Chat',
        does: [
          { id: 'answer', label: 'Answers', tone: 'plain' },
          { id: 'write_back', label: 'Writes back to Acme Desk', tone: 'changes' },
        ],
      },
      runs('tracker', [
        'succeeded',
        'succeeded',
        'succeeded',
        'skipped',
        'succeeded',
        'succeeded',
        'succeeded',
      ]),
    ),
    automation(
      'prs',
      'Review billing pull requests',
      'Neo reviews every new pull request on billing and says on GitHub what it found.',
      definitionOf({
        when: { kind: 'github', repo: 'lumio/billing', events: ['pr_opened'] },
        job: 'review',
        replyOnGitHub: true,
      }),
      {
        source: 'github',
        repo: 'lumio/billing',
        trigger: 'New pull request · billing',
        agentStep: true,
        room: null,
        does: [
          { id: 'comment', label: 'Comments on GitHub', tone: 'plain' },
          { id: 'merge', label: 'Merges when checks pass', tone: 'merges' },
        ],
      },
      runs('prs', ['waiting', 'succeeded', 'succeeded', 'failed', 'succeeded'], true),
    ),
    automation(
      'morning',
      'Check the billing repository',
      'Every weekday morning Neo checks billing for anything that needs a look and tells you in Chat.',
      definitionOf({
        when: {
          kind: 'schedule',
          schedule: { kind: 'cron', expr: '0 8 * * 1-5' },
          timeZone: 'Europe/Amsterdam',
        },
        job: 'check',
        repo: 'lumio/billing',
      }),
      {
        source: 'schedule',
        repo: null,
        trigger: 'Weekdays at 08:00',
        agentStep: true,
        room: 'Chat',
        does: [{ id: 'post', label: 'Posts a message', tone: 'plain' }],
      },
      runs('morning', ['succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded']),
    ),
    {
      ...automation(
        'hall-lights',
        'Hall lights at sunset',
        'A quarter of an hour before sunset the hall lights go on at 70%, every day.',
        HALL_LIGHTS,
        houseGlance(HALL_LIGHTS),
        runs('hall-lights', ['succeeded', 'succeeded', 'succeeded']),
      ),
      house: HALL_LIGHTS_HOUSE,
    },
    {
      ...automation(
        'garden',
        'Water the garden at sunrise',
        'At sunrise the garden valve opens for 15 minutes.',
        GARDEN,
        houseGlance(GARDEN),
        runs('garden', ['succeeded', 'succeeded']),
      ),
      house: GARDEN_HOUSE,
    },
  ];
}

export interface AutomationFixtures {
  handle(
    id: string | undefined,
    params: Record<string, string>,
    init?: RequestInit,
    url?: string,
  ): Response | null;
}

export function createAutomationFixtures(
  options: {
    /** The box's language. The demo box has none of its own, so it speaks the phone's, as the app does. */
    locale?: () => string;
  } = {},
): AutomationFixtures {
  const locale = options.locale ?? (() => deviceLocale());
  let list = automations();
  let watch = houseWatch();
  // The server words a house automation's trigger and its checks in the box's language, so the demo world does too.
  const worded = (a: Automation): Automation => {
    if (!a.house || !a.definition) return a;
    const glance = houseGlance(a.definition, locale());
    return { ...a, glance, triggerSummary: glance.trigger };
  };
  const wordedWatch = () => {
    const titles = locale().startsWith('nl') ? HOUSE_WATCH_TITLES.nl : HOUSE_WATCH_TITLES.en;
    return watch.map((c) => ({ ...c, title: titles[c.id] }));
  };
  // House automations switched on or off, and when: the demo world's house answers a few seconds later.
  const houseChangedAt = new Map<string, number>();
  const settleHouse = () => {
    list = list.map((a) => {
      const changedAt = houseChangedAt.get(a.id);
      if (changedAt === undefined || !a.house) return a;
      const house = fixtureHouseAutomationSettled(a.house, changedAt, Date.now());
      if (house === a.house) return a;
      houseChangedAt.delete(a.id);
      return { ...a, house };
    });
  };
  return {
    handle(id, params, init, url) {
      settleHouse();
      switch (id) {
        case 'house.automations.watch':
          return json({ checks: wordedWatch() });
        case 'house.automations.setWatch': {
          const b = JSON.parse(String(init?.body ?? '{}')) as HouseAutomationsSetWatchBody;
          watch = watch.map((c) => (c.id === b.checkId ? { ...c, on: b.on } : c));
          return json({ checkId: b.checkId, on: b.on });
        }
        case 'automations.list':
          return json({ automations: list.map(worded) });
        case 'automations.get': {
          const found = list.find((a) => a.id === params.id);
          return found
            ? json({ automation: worded(found), versions: [], webhookUrl: null })
            : json({ error: { code: 'not_found', message: 'No such automation' } }, 404);
        }
        case 'automations.runs': {
          const of = new URL(url ?? 'http://x/').searchParams.get('automation');
          return json({
            runs: list
              .filter((a) => !of || a.id === of)
              .map(worded)
              .flatMap(runsOf),
          });
        }
        case 'automations.setEnabled': {
          const { enabled } = JSON.parse(String(init?.body ?? '{}')) as { enabled?: boolean };
          const found = list.find((a) => a.id === params.id);
          if (!found) return json({ error: { code: 'not_found', message: 'No such automation' } }, 404);
          if (found.house) houseChangedAt.set(found.id, Date.now());
          const next: Automation = {
            ...found,
            status: enabled ? 'published' : 'disabled',
            ...(found.house
              ? { house: fixtureHouseAutomationSwitched(found.house, !!enabled, new Date()) }
              : {}),
          };
          list = list.map((a) => (a.id === next.id ? next : a));
          return json({ automation: worded(next), versions: [], webhookUrl: null });
        }
        default:
          return null;
      }
    },
  };
}

const REPORTS = [
  'Export to PDF cuts off the last page',
  'Can I add a second admin?',
  'Invoice totals round wrong',
];

/** An automation's recent runs as the runs list has them: what started each, newest first. */
function runsOf(a: Automation): AutomationRun[] {
  return a.recentRuns.map(
    (r, i): AutomationRun => ({
      id: r.id,
      number: r.number,
      burrowId: BURROW_ID,
      automationId: a.id,
      automationName: a.name,
      version: 1,
      status: r.status,
      trigger: {
        kind:
          a.glance?.source === 'tracker'
            ? 'tracker'
            : a.glance?.source === 'schedule'
              ? 'schedule'
              : a.glance?.source === 'house'
                ? 'house'
                : 'github',
        summary:
          a.glance?.source === 'tracker'
            ? (REPORTS[i % REPORTS.length] ?? '')
            : a.glance?.source === 'schedule'
              ? 'Every weekday at 08:00'
              : a.glance?.source === 'house'
                ? (a.glance.trigger ?? '')
                : `Pull request #${40 + r.number}`,
        actorId: null,
        eventId: null,
        messageId: null,
        scheduledFor: null,
      },
      conversationId: DEFAULT_CHAT_ID,
      threadRootId: null,
      causalDepth: 0,
      startedById: null,
      test: false,
      createdAt: r.startedAt,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      error: r.status === 'failed' ? 'Acme Desk didn’t answer.' : null,
      tokens: null,
      steps: a.glance?.source === 'house' ? [houseStep(a, r)] : [],
    }),
  );
}

/** A house automation's run has one house step: what it switched. */
function houseStep(a: Automation, r: AutomationRunSummary): AutomationRunStep {
  const garden = a.id === 'aut_garden';
  return {
    stepId: garden ? 'valve' : 'lights',
    index: 0,
    kind: 'house',
    name: 'Turn on a house device',
    state: r.status === 'succeeded' ? 'succeeded' : 'failed',
    attempt: 0,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    wakeAt: null,
    inputSummary: garden ? 'Garden valve for 15 minutes' : 'Hall lights to 70%',
    output: {},
    error: null,
    dispatchId: null,
    approvalId: null,
    approvalNumber: null,
    messageIds: [],
    prNumber: null,
    runNumbers: [],
  };
}
