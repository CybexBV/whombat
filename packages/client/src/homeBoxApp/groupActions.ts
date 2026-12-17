/**
 * A group's actions on a Home box in the apps (Home API 2.29, `groups.actions`, `docs/contracts/home-group-actions.md`):
 * who may use them, which of a group's actions the owner may send and with which value, what a preview sends to each
 * member and what it leaves out and why, how a run went member by member, the action as ordinary steps for an
 * automation, and how an automation's steps compare with the group now. Pure and shared by the web and the phone;
 * `groupActionsReact.ts` reads and sends.
 *
 * Only the owner, in their own session on the home network or the box's own Link, at 2.29 or later: below it nothing
 * new is shown and the groups page stays as 2.26 shows it. Nothing here sends by itself: a preview lists exactly what a
 * run sends, and an app offers to run only a preview that adds up as the contract checks it. Steps made from a group
 * name each member, so they never reach a member that joins later; comparing changes nothing.
 */
import {
  GROUP_ACTION_CURRENT_MAX,
  GROUP_ACTION_SETPOINT,
  type GroupAction,
  type GroupActionFailure,
  type GroupActionPreview,
  type GroupActionRan,
  GroupActionRequest,
  GroupActionSet,
  type GroupActionSkipWhy,
  type GroupActionsInput,
  GroupActionsInput as GroupActionsInputSchema,
  GroupActionsOutput,
  type GroupActionsRefusal,
  type GroupEffect,
  type GroupExpansion,
  type GroupRow,
  type GroupSetStep,
  type GroupStepState,
  groupActionMemberRequest,
  groupActionsView,
  HOME_GROUP_ACTIONS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type Reading,
  RULE_STEPS_MAX,
  type RuleDetail,
  type RuleRow,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeReading } from '../homeBox/format';
import { type HomeDoForm, type HomeRuleForm, homeNewRuleForm } from '../homeBox/ruleForm';
import { formatHomeCount } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_GROUP_ACTIONS_WORDS } from '../i18n/messages/homeGroupActions';
import { homeGroupsWords } from './groups';
import { fillWords } from './words';

export type {
  GroupActionPreview,
  GroupActionRan,
  GroupActionSet,
  GroupActionsOutput,
  GroupActionsRefusal,
  GroupExpansion,
  GroupSetStep,
} from '@whombat/home-api/v2';

/** The group actions' words, in the page's language. */
export function homeGroupActionsWords(locale?: string | null) {
  return clientTree(locale, HOME_GROUP_ACTIONS_WORDS);
}
export type HomeGroupActionsWords = ReturnType<typeof homeGroupActionsWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeGroupActionsWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* Who may use them ----------------------------------------------------------------------------------------------- */

/** Whether a Home box has group actions: Home API 2 from the minor that brought them. */
export function homeGroupActionsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_GROUP_ACTIONS_MINOR;
}

export type HomeGroupActionsAccess =
  /** Below 2.29: the group stays as 2.26 shows it. */
  | { view: 'older' }
  /** Anyone but the owner, or a route the call may not come by: nothing is shown. */
  | { view: 'unavailable' }
  /** Shown; sent only while the session is open. */
  | { view: 'shown'; run: boolean };

/**
 * Whether a page shows a group's actions, as the contract's `groupActionsView` decides: a role the app doesn't know yet
 * counts as a member, and a session that isn't open keeps the route it had, so the owner sees the controls during a
 * short drop but sends nothing.
 */
export function homeGroupActionsAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: { role: HomeRole | null | undefined; route: HomeRoute | null | undefined; connected: boolean },
): HomeGroupActionsAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  return groupActionsView(minor, {
    role: asker.role ?? 'member',
    route: asker.route ?? 'whombat',
    connected: asker.connected,
  });
}

/* What the owner may send ----------------------------------------------------------------------------------------- */

/** How a command's value is chosen: on or off, a percentage, nothing (stop), a temperature or a current. */
export type HomeGroupActionInput = 'power' | 'percent' | 'stop' | 'setpoint' | 'current';

const INPUTS: Record<GroupAction, HomeGroupActionInput> = {
  power: 'power',
  brightness: 'percent',
  position: 'percent',
  speed: 'percent',
  stop: 'stop',
  setpoint: 'setpoint',
  current: 'current',
};

/** The range an amount may take, and the step a field offers; null for on, off and stop. */
const RANGES: Record<HomeGroupActionInput, { min: number; max: number; step: number; unit: string } | null> =
  {
    power: null,
    stop: null,
    percent: { min: 0, max: 100, step: 1, unit: '%' },
    setpoint: { min: GROUP_ACTION_SETPOINT.min, max: GROUP_ACTION_SETPOINT.max, step: 0.5, unit: '°C' },
    current: { min: 0, max: GROUP_ACTION_CURRENT_MAX, step: 1, unit: 'A' },
  };

/** What a field starts at, so the owner sees a value before the preview and changes it there. */
const START: Record<HomeGroupActionInput, string> = {
  power: '',
  stop: '',
  percent: '50',
  setpoint: '20',
  current: '16',
};

export interface HomeGroupActionChoice {
  action: GroupAction;
  /** `Brightness`: the groups page's own word for the action. */
  label: string;
  input: HomeGroupActionInput;
  /** For an amount: its range, step and unit; null for on, off and stop. */
  range: { min: number; max: number; step: number; unit: string } | null;
  /** `From 0 to 100 %`. */
  rangeText: string | null;
  /** The field's accessible name: `Brightness in %`. */
  amountLabel: string | null;
  /** How many members it reaches now. */
  reaches: number;
}

/**
 * The actions the owner may send through a group now, in the order its detail lists them: those that reach at least one
 * member an owner reviewed, never through a group that is gone or whose review can't be read. Empty when Home writes
 * nothing through it.
 */
export function homeGroupActionChoices(
  detail: { group: Pick<GroupRow, 'review' | 'writes'>; effects: readonly GroupEffect[] },
  o: HomeViewOptions = {},
): HomeGroupActionChoice[] {
  const g = detail.group;
  if (g.review === 'gone' || g.review === 'unreadable' || g.writes.allowed === 0) return [];
  const w = words(o).control;
  const labels = homeGroupsWords(o.locale).actions;
  return detail.effects
    .filter((e) => e.reaches > 0)
    .map((e) => {
      const input = INPUTS[e.action];
      const range = RANGES[input];
      return {
        action: e.action,
        label: labels[e.action],
        input,
        range,
        rangeText: range
          ? fill(w.range, {
              min: formatHomeNumber(range.min, 0, o.locale),
              max: formatHomeNumber(range.max, 0, o.locale),
              unit: range.unit,
            })
          : null,
        amountLabel: range ? fill(w.amountLabel, { action: labels[e.action], unit: range.unit }) : null,
        reaches: e.reaches,
      };
    });
}

/** What the owner chose so far: an action, on or off, and an amount as typed (a comma or a point). */
export interface HomeGroupActionDraft {
  action: GroupAction;
  on: boolean;
  amount: string;
}

/** A draft for an action, with the value its field starts at. */
export function homeGroupActionDraft(
  action: GroupAction,
  before?: HomeGroupActionDraft | null,
): HomeGroupActionDraft {
  const keep = before && INPUTS[before.action] === INPUTS[action] ? before.amount : START[INPUTS[action]];
  return { action, on: before?.on ?? true, amount: keep };
}

/** An amount as typed, in either language's decimal mark; NaN when it isn't one number. */
function amountOf(text: string): number {
  const t = text
    .trim()
    .replace(/\u2212/g, '-')
    .replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return Number.NaN;
  return Number(t);
}

/** The exact command a draft makes, as the contract takes it, or the words for why it can't be sent yet. */
export function homeGroupActionSetOf(
  d: HomeGroupActionDraft,
  o: HomeViewOptions = {},
): { ok: true; set: GroupActionSet } | { ok: false; problem: string } {
  const input = INPUTS[d.action];
  const raw =
    input === 'power'
      ? { action: 'power', value: d.on }
      : input === 'stop'
        ? { action: 'stop', value: 'stop' }
        : { action: d.action, value: amountOf(d.amount) };
  const read = GroupActionSet.safeParse(raw);
  if (read.success) return { ok: true, set: read.data };
  const range = RANGES[input] ?? { min: 0, max: 0 };
  return {
    ok: false,
    problem: fill(words(o).control.problem, {
      min: formatHomeNumber(range.min, 0, o.locale),
      max: formatHomeNumber(range.max, 0, o.locale),
    }),
  };
}

/** A command's value in words: `On`, `40 %`, `21.5 °C`, `16 A`, `Stop`. */
export function homeGroupActionValueText(
  action: GroupAction,
  value: unknown,
  o: HomeViewOptions = {},
): string {
  const w = words(o).sends;
  if (typeof value === 'boolean') return value ? w.on : w.off;
  if (value === 'stop' || action === 'stop') return w.stop;
  if (typeof value !== 'number') return String(value);
  switch (INPUTS[action]) {
    case 'setpoint':
      return `${formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, o.locale)} °C`;
    case 'current':
      return `${formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, o.locale)} A`;
    default:
      return `${formatHomeNumber(Math.round(value), 0, o.locale)} %`;
  }
}

/** A command in words: `Switch on`, `Brightness 40 %`, `Stop`. */
export function homeGroupActionSetText(set: GroupActionSet, o: HomeViewOptions = {}): string {
  const w = words(o).set;
  switch (set.action) {
    case 'power':
      return set.value ? w.on : w.off;
    case 'stop':
      return w.stop;
    default:
      return fill(w[set.action], { value: homeGroupActionValueText(set.action, set.value, o) });
  }
}

/* What goes to the Home box --------------------------------------------------------------------------------------- */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A run's request id, new for each preview: short enough that each member's own (`-m<place>`) still fits. */
export function homeGroupActionRequest(): GroupActionRequest {
  const bytes = new Uint8Array(22);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return GroupActionRequest.parse(`ga${[...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')}`);
}

type PreviewInput = Extract<GroupActionsInput, { action: 'preview' }>;
type ExpandInput = Extract<GroupActionsInput, { action: 'expand' }>;
type DriftInput = Extract<GroupActionsInput, { action: 'drift' }>;

/** The preview to ask for: the command for the group at the version and revision the owner saw. */
export function homeGroupActionPreviewInput(
  revision: number,
  group: Pick<GroupRow, 'group' | 'version'>,
  set: GroupActionSet,
): PreviewInput {
  return GroupActionsInputSchema.parse({
    action: 'preview',
    revision,
    group: group.group,
    version: group.version,
    set,
  }) as PreviewInput;
}

/** The steps to ask for, for an automation with `slots` steps free (a new one has them all). */
export function homeGroupActionExpandInput(
  revision: number,
  group: Pick<GroupRow, 'group' | 'version'>,
  set: GroupActionSet,
  slots: number = RULE_STEPS_MAX,
): ExpandInput {
  return GroupActionsInputSchema.parse({
    action: 'expand',
    revision,
    group: group.group,
    version: group.version,
    set,
    slots,
  }) as ExpandInput;
}

/** The comparison to ask for: an automation's set steps against the group; null when it has none to compare. */
export function homeGroupDriftInput(group: string, steps: readonly GroupSetStep[]): DriftInput | null {
  if (steps.length === 0) return null;
  const read = GroupActionsInputSchema.safeParse({
    action: 'drift',
    group,
    steps: steps.slice(0, RULE_STEPS_MAX),
  });
  return read.success && read.data.action === 'drift' ? read.data : null;
}

/* The preview ----------------------------------------------------------------------------------------------------- */

/** Text for what a value reads now; never whether someone is present. */
function nowText(reading: Reading | null, o: HomeViewOptions): string {
  const w = words(o).preview;
  if (reading === null || reading.kind === 'presence') return w.nowUnknown;
  return fill(w.now, { value: formatHomeReading(reading as never, o.locale) });
}

export interface HomeGroupActionSkipView {
  key: string;
  member: string | null;
  name: string;
  why: GroupActionSkipWhy;
  whyText: string;
}

function skipsView(
  skipped: GroupActionPreview['skipped'],
  more: number,
  o: HomeViewOptions,
): { skipped: HomeGroupActionSkipView[]; skippedMore: string | null } {
  const w = words(o);
  return {
    skipped: skipped.map((s, i) => ({
      key: s.member ?? `name:${s.name}:${i}`,
      member: s.member,
      name: s.name,
      why: s.why,
      whyText: w.why[s.why],
    })),
    skippedMore: more > 0 ? w.preview.skippedMore(more, { count: count(more, o) }) : null,
  };
}

export interface HomeGroupActionWriteView {
  member: string;
  value: string;
  name: string;
  /** `Living room · Light`. */
  where: string;
  /** `Sends On`. */
  sends: string;
  /** Said when an alias inverts it; null otherwise. */
  inverted: string | null;
  /** `Now Off`, or that it isn't known. */
  now: string;
}

/** Rooms by their id, for the names a row shows. */
export type HomeGroupActionRooms = ReadonlyMap<string, string>;

function whereText(
  w: { room: string | null; kind: GroupActionPreview['writes'][number]['kind'] },
  rooms: HomeGroupActionRooms | undefined,
  o: HomeViewOptions,
): string {
  const g = homeGroupsWords(o.locale);
  const room = w.room === null ? g.member.noRoom : (rooms?.get(w.room) ?? g.member.unknownRoom);
  return `${room} · ${g.kinds[w.kind]}`;
}

export interface HomeGroupActionPreviewView {
  title: string;
  lead: string;
  writesLine: string;
  writes: HomeGroupActionWriteView[];
  skipped: HomeGroupActionSkipView[];
  skippedMore: string | null;
  holds: string;
  run: string;
  /**
   * The preview is a valid answer for the command asked, each member written once with the value asked: an app never
   * offers to run one that isn't.
   */
  holdsUp: boolean;
}

/** Whether an answer is a preview of exactly the command asked, as the contract checks it. */
export function homeGroupActionPreviewHolds(
  p: GroupActionPreview,
  asked: { group: string; version: number; set: GroupActionSet },
): boolean {
  const read = GroupActionsOutput.safeParse(p);
  return (
    read.success &&
    read.data.status === 'preview' &&
    p.group === asked.group &&
    p.version === asked.version &&
    same(p.set, asked.set)
  );
}

/** A preview in words, for the group named as the page read it. */
export function homeGroupActionPreviewView(
  p: GroupActionPreview,
  name: string,
  asked: { group: string; version: number; set: GroupActionSet },
  o: HomeViewOptions & { rooms?: HomeGroupActionRooms } = {},
): HomeGroupActionPreviewView {
  const w = words(o).preview;
  const action = p.set.action;
  return {
    title: fill(w.title, { name, what: homeGroupActionSetText(p.set, o) }),
    lead: w.lead,
    writesLine: w.writesCount(p.writes.length, { count: count(p.writes.length, o) }),
    writes: p.writes.map((x) => ({
      member: x.member,
      value: x.value,
      name: x.name,
      where: whereText(x, o.rooms, o),
      sends: fill(w.sends, { value: homeGroupActionValueText(action, x.to, o) }),
      inverted: x.inverted ? fill(w.inverted, { value: homeGroupActionValueText(action, x.to, o) }) : null,
      now: nowText(x.now, o),
    })),
    ...skipsView(p.skipped, p.skippedMore, o),
    holds: fill(w.holds, { time: homeClock(p.expires, o) }),
    run: w.run(p.writes.length, { count: count(p.writes.length, o) }),
    holdsUp: homeGroupActionPreviewHolds(p, asked),
  };
}

/* How a run went -------------------------------------------------------------------------------------------------- */

/** Whether an answer is how this run went, as the contract checks it: the run's own request, each member's own. */
export function homeGroupActionRanHolds(
  ran: GroupActionRan,
  asked: { request: string; group: string; set: GroupActionSet },
): boolean {
  const read = GroupActionsOutput.safeParse(ran);
  return (
    read.success &&
    read.data.status === 'ran' &&
    ran.request === asked.request &&
    ran.group === asked.group &&
    same(ran.set, asked.set) &&
    ran.outcomes.every((x, i) => x.request === groupActionMemberRequest(asked.request, i))
  );
}

export type HomeGroupActionTone = 'ok' | 'warn' | 'plain';

const RESULT_TONES: Record<GroupActionRan['outcomes'][number]['result'], HomeGroupActionTone> = {
  confirmed: 'ok',
  on_its_way: 'plain',
  not_confirmed: 'warn',
  overridden: 'plain',
  failed: 'warn',
};
const RESULT_ORDER = ['confirmed', 'on_its_way', 'not_confirmed', 'overridden', 'failed'] as const;

export interface HomeGroupActionOutcomeView {
  member: string;
  value: string;
  name: string;
  result: GroupActionRan['outcomes'][number]['result'];
  resultText: string;
  tone: HomeGroupActionTone;
  /** Why it didn't go; null unless it failed. */
  failure: string | null;
  failureCode: GroupActionFailure | null;
  /** `Now On`; null when it doesn't read. */
  reading: string | null;
}

export interface HomeGroupActionRanView {
  title: string;
  /** Said when this request had run before and nothing was sent now. */
  again: string | null;
  /** `2 confirmed · 1 not confirmed`. */
  counts: string;
  outcomes: HomeGroupActionOutcomeView[];
  skipped: string | null;
  checked: string;
  /** Some member hasn't reported back yet: reading it again may say more. */
  unsettled: boolean;
}

/** How a run went, in words: names from the preview it ran (a member the app has no name for shows its value). */
export function homeGroupActionRanView(
  ran: GroupActionRan,
  name: string,
  names: ReadonlyMap<string, string>,
  o: HomeViewOptions = {},
): HomeGroupActionRanView {
  const w = words(o);
  const tally = new Map<string, number>();
  for (const x of ran.outcomes) tally.set(x.result, (tally.get(x.result) ?? 0) + 1);
  return {
    title: fill(w.ran.title, { name, what: homeGroupActionSetText(ran.set, o) }),
    again: ran.again ? w.ran.again : null,
    counts: RESULT_ORDER.flatMap((r) => {
      const n = tally.get(r) ?? 0;
      return n > 0 ? [w.ran[r](n, { count: count(n, o) })] : [];
    }).join(' · '),
    outcomes: ran.outcomes.map((x) => ({
      member: x.member,
      value: x.value,
      name: names.get(x.member) ?? x.value,
      result: x.result,
      resultText: w.result[x.result],
      tone: RESULT_TONES[x.result],
      failure: x.failure ? w.failure[x.failure] : null,
      failureCode: x.failure,
      reading:
        x.reading && x.reading.kind !== 'presence'
          ? fill(w.reading, { value: formatHomeReading(x.reading as never, o.locale) })
          : null,
    })),
    skipped: ran.skipped > 0 ? w.ran.skipped(ran.skipped, { count: count(ran.skipped, o) }) : null,
    checked: fill(w.ran.checked, { time: homeClock(ran.checked, o) }),
    unsettled: ran.outcomes.some((x) => x.result === 'on_its_way' || x.result === 'not_confirmed'),
  };
}

/** A refusal in words. */
export function homeGroupActionRefusalText(why: GroupActionsRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}

/* A group as ordinary steps --------------------------------------------------------------------------------------- */

export interface HomeGroupExpansionView {
  title: string;
  lead: string;
  steps: { key: string; name: string; where: string; sets: string }[];
  skipped: HomeGroupActionSkipView[];
  skippedMore: string | null;
  /** The answer is valid and is the expansion asked: only then are its steps offered to an automation. */
  holdsUp: boolean;
}

/** Whether an answer is the expansion asked, as the contract checks it. */
export function homeGroupExpansionHolds(
  e: GroupExpansion,
  asked: { group: string; version: number; set: GroupActionSet; slots: number },
): boolean {
  const read = GroupActionsOutput.safeParse(e);
  return (
    read.success &&
    read.data.status === 'expansion' &&
    e.group === asked.group &&
    e.version === asked.version &&
    same(e.set, asked.set) &&
    e.steps.length <= asked.slots
  );
}

export function homeGroupExpansionView(
  e: GroupExpansion,
  asked: { group: string; version: number; set: GroupActionSet; slots: number },
  o: HomeViewOptions & { rooms?: HomeGroupActionRooms } = {},
): HomeGroupExpansionView {
  const w = words(o).expand;
  return {
    title: fill(w.title, { what: homeGroupActionSetText(e.set, o) }),
    lead: w.lead,
    steps: e.writes.map((x) => ({
      key: x.value,
      name: x.name,
      where: whereText(x, o.rooms, o),
      sets: fill(w.step, { value: homeGroupActionValueText(e.set.action, x.to, o) }),
    })),
    ...skipsView(e.skipped, e.skippedMore, o),
    holdsUp: homeGroupExpansionHolds(e, asked),
  };
}

/**
 * Steps an owner takes from a group to the automation editor: for one Home box and one owner, with the group and the
 * command they came from, so the editor can say where they came from.
 */
export interface HomeGroupStepsHandoff {
  box: string;
  person: string;
  group: string;
  name: string;
  version: number;
  set: GroupActionSet;
  steps: GroupSetStep[];
  /** When the steps were made (ms): an editor opened much later starts empty. */
  at: number;
}

/** How long steps wait for the editor to open: as long as a lost confirmation is kept. */
export const HOME_GROUP_STEPS_KEPT_MS = 10 * 60_000;

/** The handoff for an expansion that holds up; null for one that doesn't. */
export function homeGroupStepsHandoff(
  e: GroupExpansion,
  at: { box: string; person: string; name: string; slots: number; now: number },
  asked: { group: string; version: number; set: GroupActionSet },
): HomeGroupStepsHandoff | null {
  if (!homeGroupExpansionHolds(e, { ...asked, slots: at.slots })) return null;
  return {
    box: at.box,
    person: at.person,
    group: e.group,
    name: at.name,
    version: e.version,
    set: e.set,
    steps: e.steps.map((s) => ({ ...s })),
    at: at.now,
  };
}

/** Whether a handoff is for this Home box and owner, and recent enough to use. */
export function homeGroupStepsFor(
  h: HomeGroupStepsHandoff | null | undefined,
  at: { box: string; person: string | null | undefined; now: number },
): h is HomeGroupStepsHandoff {
  return (
    !!h &&
    h.box === at.box &&
    h.person === at.person &&
    at.now - h.at >= 0 &&
    at.now - h.at < HOME_GROUP_STEPS_KEPT_MS
  );
}

/** A new automation's form whose Do is the group's steps, each an ordinary step the person can change or remove. */
export function homeGroupStepsForm(h: Pick<HomeGroupStepsHandoff, 'steps'>): HomeRuleForm {
  const form = homeNewRuleForm();
  const steps: HomeDoForm[] = h.steps
    .slice(0, RULE_STEPS_MAX)
    .map((s) => ({ do: 'set', device: s.device, control: s.control, value: s.value }));
  return steps.length > 0 ? { ...form, do: steps } : form;
}

/** Where the editor's steps came from, said above it. */
export function homeGroupStepsNote(
  h: Pick<HomeGroupStepsHandoff, 'name' | 'set'>,
  o: HomeViewOptions = {},
): string {
  return fill(words(o).handoff.note, { name: h.name, what: homeGroupActionSetText(h.set, o) });
}

/* Comparing an automation with the group now ---------------------------------------------------------------------- */

/** The devices a group's members belong to, from the members the page read. */
export function homeGroupMemberDevices(members: readonly { device: string | null }[]): Set<string> {
  return new Set(members.flatMap((m) => (m.device ? [m.device] : [])));
}

/** What a comparison needs of an automation in the list: its kind and the values it sets. */
export type HomeGroupDriftRule = Pick<RuleRow, 'rule' | 'name' | 'kind' | 'sets'>;

/** Automations to compare: made of steps, that set a value of one of the group's members' devices. */
export function homeGroupDriftCandidates(
  rules: readonly HomeGroupDriftRule[],
  devices: ReadonlySet<string>,
): { rule: string; name: string }[] {
  return rules
    .filter((r) => r.kind === 'steps' && r.sets.some((v) => devices.has(v.slice(0, v.indexOf('.')))))
    .map((r) => ({ rule: r.rule, name: r.name }));
}

/** An automation's set steps, in order, as many as a comparison takes: those are what a group's steps are. */
export function homeGroupRuleSetSteps(rule: Pick<RuleDetail, 'body'>): GroupSetStep[] {
  if (rule.body.kind !== 'steps') return [];
  return rule.body.do
    .flatMap((d) =>
      d.do === 'set' ? [{ do: 'set' as const, device: d.device, control: d.control, value: d.value }] : [],
    )
    .slice(0, RULE_STEPS_MAX);
}

const STEP_TONES: Record<GroupStepState, HomeGroupActionTone> = {
  member: 'ok',
  left: 'warn',
  not_allowed: 'warn',
  not_member: 'plain',
};

export interface HomeGroupDriftView {
  steps: {
    key: string;
    value: string;
    name: string;
    state: GroupStepState;
    stateText: string;
    tone: HomeGroupActionTone;
  }[];
  /** The steps reach every member the group writes, and no other. */
  matches: boolean;
  line: string;
  uncovered: string | null;
  /** How to follow the group, said when the steps differ. */
  follow: string | null;
}

/** A comparison in words: each step's value by name (a value the app has no name for shows itself). */
export function homeGroupDriftView(
  drift: Extract<GroupActionsOutput, { status: 'drift' }>,
  names: ReadonlyMap<string, string>,
  o: HomeViewOptions = {},
): HomeGroupDriftView {
  const w = words(o).drift;
  const matches = drift.uncovered === 0 && drift.steps.every((s) => s.state === 'member');
  return {
    steps: drift.steps.map((s, i) => ({
      key: `${s.value}:${i}`,
      value: s.value,
      name: names.get(s.value) ?? s.value,
      state: s.state,
      stateText: w.state[s.state],
      tone: STEP_TONES[s.state],
    })),
    matches,
    line: matches ? w.matches : w.differs,
    uncovered:
      drift.uncovered > 0 ? w.uncovered(drift.uncovered, { count: count(drift.uncovered, o) }) : null,
    follow: matches ? null : w.follow,
  };
}
