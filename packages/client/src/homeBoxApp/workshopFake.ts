/**
 * A stand-in Home box's routine workshop (Home API 2.21, `rules.workshop`) for tests and the fake world: Home's own
 * template from the contract's examples, templates the household saves, reviews that make rules saved off, undo
 * tickets, dry runs worked out from a rule's steps, a run's deliveries and skipped runs. Every answer is read through
 * the contract's own schema, so a screen tested against it sees only what a real Home box may say.
 */
import {
  type DryRun,
  eventSourceShownAt,
  HOME_API,
  type HomeLiveMessage,
  instantiateTemplate,
  type Reading,
  type ReviewedHold,
  type RuleBody,
  type RuleRun,
  RulesHelpersInput,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  WORKSHOP_UNDO_MINUTES,
  type WorkshopTemplate,
} from '@whombat/home-api/v2';
import { MOTION_TEMPLATE, OCCUPANCY_TEMPLATE_HOLD, WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import { optionIssue } from '../homeBox/fakeLighting';
import { WINDOW_ALERT, windowDeliveries } from './fakeIncidents';
import type { FakeHomeNotify } from './fakeNotify';
import { createFakeWorkshopHelpers } from './workshopHelpersFake';

type Input = RulesWorkshopInput;
type Output = RulesWorkshopOutput;
type Steps = Extract<RuleBody, { kind: 'steps' }>;

/** The rules the workshop reads and makes, as the stand-in's own world keeps them. */
export interface FakeWorkshopRules {
  get(rule: string): { name: string; on: boolean; body: RuleBody } | null;
  /** Makes a rule, switched off; answers its id. */
  create(name: string, body: Steps, hold?: ReviewedHold | null): string;
  remove(rule: string): void;
}

export interface FakeWorkshopOptions {
  /** A home being set up has no saved templates, helpers or sources. */
  seeded?: boolean;
  now?: () => Date;
  emit?: (message: HomeLiveMessage) => void;
  hasImport?: () => boolean;
  rules?: FakeWorkshopRules;
  preview?: FakeHomeNotify['preview'];
  owner?: () => { person: string; name: string } | undefined;
  windowRun?: (run: string) => RuleRun | undefined;
  /** Whether the home has this value (`device.word`); every value when left out. */
  known?: (value: string) => boolean;
  /** A value's name, for a dry run's expected changes. */
  name?: (value: string) => string | null;
  /** Who saves, as `changed.by` names them. */
  by?: string;
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function id16(prefix: string, n: number, seed: string): string {
  let tail = '';
  for (let x = n; tail.length < 6; x = Math.floor(x / 32)) tail = (B32[x % 32] ?? 'a') + tail;
  return `${prefix}_${`${seed.replace(/[^a-z2-7]/g, '')}aaaaaaaaaa`.slice(0, 10)}${tail}`;
}

const RECIPIENTS = WORKSHOP_EXAMPLES.deliveries.output.messages[0].recipients;

function memoryRules(): FakeWorkshopRules & {
  all: Map<string, { name: string; on: boolean; body: RuleBody }>;
} {
  const all = new Map<string, { name: string; on: boolean; body: RuleBody }>();
  let n = 0;
  return {
    all,
    get: (rule) => all.get(rule) ?? null,
    create(name, body) {
      const rule = id16('hr', ++n, 'workshop');
      all.set(rule, { name, on: false, body });
      return rule;
    },
    remove: (rule) => void all.delete(rule),
  };
}

function wanted(value: unknown): Reading {
  if (typeof value === 'boolean') return { kind: 'on', on: value };
  if (typeof value === 'number') return { kind: 'number', value, unit: '%' };
  if (typeof value === 'string') return { kind: 'state', state: value };
  return value as Reading;
}

export type FakeWorkshop = ReturnType<typeof createFakeWorkshop>;

/** A fresh stand-in workshop; `answer` reads an input as the Home box does and answers as it would. */
export function createFakeWorkshop(options: FakeWorkshopOptions = {}) {
  const now = options.now ?? (() => new Date());
  const rules = options.rules ?? memoryRules();
  const by = options.by ?? 'Mara Okafor';
  const templates = new Map<string, WorkshopTemplate>(
    options.seeded === false
      ? []
      : [
          [
            MOTION_TEMPLATE.template,
            structuredCloneJson({
              ...MOTION_TEMPLATE,
              hold: OCCUPANCY_TEMPLATE_HOLD,
            }) as unknown as WorkshopTemplate,
          ],
        ],
  );
  const reviews = new Map<
    string,
    {
      template: string;
      name: string;
      body: Steps;
      expires: number;
      person: string;
      hold?: ReviewedHold | null;
    }
  >();
  const undos = new Map<string, { person: string; until: number; camera: boolean; undo: () => Output }>();
  let n = 0;
  const iso = (ms: number) => new Date(ms).toISOString();
  const refused = (why: Extract<Output, { status: 'refused' }>['why']): Output => ({
    status: 'refused',
    why,
    usedBy: [],
  });
  function ticket(undo: () => Output, person = '', camera = false): { undo: string; undoUntil: string } {
    const id = `un_workshop_${++n}`;
    const until = now().getTime() + WORKSHOP_UNDO_MINUTES * 60_000;
    undos.set(id, { person, until, undo, camera });
    return { undo: id, undoUntil: iso(until) };
  }

  const helpers = createFakeWorkshopHelpers(
    now,
    rules,
    ticket,
    (message) => options.emit?.(message),
    options.hasImport,
    options.seeded,
  );

  function dryRun(of: DryRun['of'], body: Steps, part: 'do' | 'until', on: boolean): DryRun {
    const steps = part === 'do' ? body.do : (body.until?.do ?? []);
    const conditions =
      part === 'do'
        ? body.onlyIf.map((c) =>
            c.if === 'sun'
              ? { holds: c.is === 'up', reading: { kind: 'sun' as const, degrees: 12.3 } }
              : { holds: c.if === 'time' ? null : true, reading: null },
          )
        : [];
    const changes = steps.flatMap((step, i) =>
      step.do === 'set'
        ? [
            {
              step: i,
              via: 'set' as const,
              device: step.device,
              value: `${step.device}.${step.control}`,
              name: options.name?.(`${step.device}.${step.control}`) ?? step.device,
              now: null,
              wanted: wanted(step.value),
              expect: 'change' as const,
              refused: null,
            },
          ]
        : [],
    );
    const messages = steps.flatMap((step, i) =>
      step.do === 'notify'
        ? [
            {
              step: i,
              title: step.title,
              urgent: step.urgent,
              recipients: step.incident
                ? (options.preview?.(step) ?? [])
                : RECIPIENTS.map((r) => ({
                    person: r.person,
                    name: r.name,
                    would: r.status === 'sent' ? ('deliver' as const) : (r.status as 'muted' | 'no_devices'),
                  })),
            },
          ]
        : [],
    );
    const mode = steps.find((s) => s.do === 'mode');
    const whens = part === 'do' ? body.when : body.until ? [body.until.when] : [];
    return {
      of,
      part,
      at: iso(now().getTime()),
      sent: 0,
      would: !on ? 'off' : conditions.some((c) => c.holds === false) ? 'not_met' : 'act',
      triggers: whens.map((when) => ({
        when,
        // The demo doesn't run a scheduler. Keep the actual trigger and omit an unverified next run.
        next: null,
        permitted: when.on !== 'value' || of.of !== 'rule' || helpers.permitted(when.value, of.rule),
      })),
      conditions,
      changes,
      changesMore: 0,
      mode: mode?.do === 'mode' ? { now: 'home', to: mode.to } : null,
      messages,
      messagesMore: 0,
      waits: steps.reduce((sum, s) => sum + (s.do === 'wait' ? s.seconds : 0), 0),
    };
  }

  function respond(input: Input, person: string, minor: number): Output {
    switch (input.action) {
      case 'templates':
        return {
          status: 'templates',
          templates: [...templates.values()].map((t) => ({
            template: t.template,
            name: t.name,
            about: t.about,
            origin: t.origin,
            params: t.params.map(({ param, name, kind, required }) => ({ param, name, kind, required })),
            revision: t.revision,
          })),
          next: null,
        };
      case 'template': {
        const t = templates.get(input.template);
        return t ? { status: 'template', template: t } : refused('not_found');
      }
      case 'template.save': {
        const old = input.template ? templates.get(input.template) : undefined;
        if (input.template && !old) return refused('not_found');
        if (old?.origin === 'built_in') return refused('not_editable');
        if (old && old.revision !== input.revision) return refused('conflict');
        if (!old && [...templates.values()].filter((t) => t.origin === 'household').length >= 64)
          return refused('full');
        const template = old?.template ?? id16('hk', ++n, input.name.toLowerCase());
        const saved: WorkshopTemplate = {
          template,
          name: input.name,
          about: input.about,
          origin: 'household',
          body: input.body,
          params: input.params,
          hold: input.hold,
          revision: (old?.revision ?? 0) + 1,
          changed: { by, at: iso(now().getTime()) },
        };
        templates.set(template, saved);
        return {
          status: 'saved',
          saved: { what: 'template', template },
          ...ticket(() => {
            if (templates.get(template)?.revision !== saved.revision) return refused('changed_since');
            if (old) templates.set(template, old);
            else templates.delete(template);
            return { status: 'undone', saved: { what: 'template', template } };
          }),
        };
      }
      case 'template.remove': {
        const old = templates.get(input.template);
        if (!old) return refused('not_found');
        if (old.origin === 'built_in') return refused('not_editable');
        if (old.revision !== input.revision) return refused('conflict');
        templates.delete(input.template);
        return {
          status: 'saved',
          saved: { what: 'template_removed', template: old.template },
          ...ticket(() => {
            if (templates.has(old.template)) return refused('changed_since');
            templates.set(old.template, old);
            return { status: 'undone', saved: { what: 'template_removed', template: old.template } };
          }),
        };
      }
      case 'instantiate': {
        const t = templates.get(input.template);
        if (!t) return refused('not_found');
        if (t.revision !== input.revision) return refused('conflict');
        const made = instantiateTemplate(t, input.args, input.hold);
        const unknown = input.args
          .filter((a) => {
            const v = a.value;
            const value =
              v.kind === 'target' ? `${v.device}.${v.control}` : v.kind === 'source' ? v.value : null;
            return value !== null && options.known && !options.known(value);
          })
          .map((a) => ({ param: a.param, why: 'not_found' as const }));
        const problems: Extract<Output, { status: 'instance' }>['problems'] = made.ok
          ? unknown
          : made.problems;
        if (
          made.ok &&
          [...made.body.do, ...(made.body.until?.do ?? [])].some(
            (step) => step.do === 'set' && optionIssue(step),
          )
        )
          problems.push({ param: null, why: 'not_controllable' });
        if (!made.ok || problems.length)
          return {
            status: 'instance',
            template: t.template,
            name: input.name,
            body: null,
            says: null,
            rooms: [],
            problems,
            review: null,
            expires: null,
            dryRun: null,
          };
        const review = `rv_workshop_${++n}`;
        const expires = now().getTime() + 10 * 60_000;
        reviews.set(review, {
          template: t.template,
          name: input.name,
          body: made.body,
          expires,
          person,
          hold: made.hold,
        });
        const example = WORKSHOP_EXAMPLES.instantiate.output;
        const same = JSON.stringify(made.body) === JSON.stringify(example.body);
        return {
          status: 'instance',
          hold: made.hold,
          template: t.template,
          name: input.name,
          body: made.body,
          says: same
            ? example.says
            : `${input.name}: ${made.body.do.length} step${made.body.do.length === 1 ? '' : 's'}.`,
          rooms: same ? [...example.rooms] : [],
          problems: [],
          review,
          expires: iso(expires),
          dryRun: dryRun({ of: 'review', review }, made.body, 'do', true),
        };
      }
      case 'instance.save': {
        const r = reviews.get(input.review);
        if (!r || r.person !== person) return refused('not_found');
        reviews.delete(input.review);
        if (now().getTime() >= r.expires) return refused('expired');
        const rule = rules.create(r.name, r.body, r.hold);
        return {
          status: 'saved',
          saved: { what: 'rule', rule, on: false },
          ...ticket(() => {
            const it = rules.get(rule);
            if (!it) return refused('not_found');
            if (it.on) return refused('rule_on');
            rules.remove(rule);
            return { status: 'undone', saved: { what: 'rule', rule, on: false } };
          }, person),
        };
      }
      case 'cancel':
        if (reviews.get(input.review)?.person !== person) return refused('not_found');
        reviews.delete(input.review);
        return { status: 'cancelled' };
      case 'dry_run': {
        if (input.of.of === 'review') {
          const r = reviews.get(input.of.review);
          return r && r.person === person && r.expires > now().getTime()
            ? { status: 'dry_run', dryRun: dryRun(input.of, r.body, input.part, true) }
            : refused('expired');
        }
        const rule = rules.get(input.of.rule);
        if (rule?.body.kind !== 'steps') return refused('not_found');
        return { status: 'dry_run', dryRun: dryRun(input.of, rule.body, input.part, rule.on) };
      }
      case 'deliveries': {
        const rule = rules.get(input.rule);
        if (!rule) return refused('not_found');
        const notify = rule.body.kind === 'steps' ? rule.body.do.findIndex((s) => s.do === 'notify') : -1;
        const step = rule.body.kind === 'steps' ? rule.body.do[notify] : undefined;
        if (input.rule === WINDOW_ALERT.rule)
          return windowDeliveries(options.windowRun?.(input.run), options.owner?.());
        if (step?.do === 'notify' && step.incident) return refused('not_found');
        const example = WORKSHOP_EXAMPLES.deliveries.output;
        return {
          status: 'deliveries',
          rule: input.rule,
          run: input.run,
          at: example.at,
          messages:
            step?.do === 'notify'
              ? [
                  {
                    part: 'do',
                    step: notify,
                    to: step.to,
                    title: step.title,
                    urgent: step.urgent,
                    recipients: example.messages[0].recipients.map((r) => ({ ...r })),
                  },
                ]
              : [],
        };
      }
      case 'skipped': {
        const rule = rules.get(input.rule);
        if (!rule) return refused('not_found');
        type Skips = Extract<Output, { status: 'skipped' }>['skips'];
        const skips = structuredCloneJson(WORKSHOP_EXAMPLES.skipped.output.skips) as unknown as Skips;
        // The contract's skips, on this rule's own start and condition: a rule without a condition was off then.
        const first = skips[0];
        if (rule.body.kind === 'steps' && first) {
          const own = rule.body.onlyIf[0];
          skips[0] = {
            ...first,
            because: rule.body.when[0] ?? null,
            skip: own
              ? { why: 'not_met', index: 0, reading: own.if === 'sun' ? { kind: 'sun', degrees: 9.8 } : null }
              : { why: 'off' },
          };
        }
        const page = input.after === 'page2' ? 1 : 0;
        return {
          status: 'skipped',
          rule: input.rule,
          skips: skips.slice(page, page + 1),
          next: page === 0 ? 'page2' : null,
        };
      }
      case 'undo': {
        const u = undos.get(input.undo);
        if (!u || (u.person && u.person !== person) || (u.camera && !eventSourceShownAt('camera', minor)))
          return refused('not_found');
        undos.delete(input.undo);
        if (now().getTime() >= u.until) return refused('expired');
        return u.undo();
      }
      case 'helpers':
      case 'helper.save':
      case 'helper.remove':
      case 'helper.set':
      case 'sources':
      case 'source.permissions.set':
        return helpers.workshop(input, person, minor);
    }
  }

  return {
    rules,
    templates,
    reviews,
    /** Reads an input as the Home box does (a bad one throws) and answers as it would. */
    helpers(input: unknown, person: string) {
      return helpers.helpers(RulesHelpersInput.parse(input), person);
    },
    answer(input: unknown, person = '', minor = HOME_API.minor): Output {
      return RulesWorkshopOutput.parse(respond(RulesWorkshopInput.parse(input), person, minor));
    },
  };
}

/** A copy of plain data: the examples are frozen, and the phone's engine may lack `structuredClone`. */
function structuredCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
