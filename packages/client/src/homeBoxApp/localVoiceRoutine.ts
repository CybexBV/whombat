/** A new, fixed list of steps only. Drafting, saving off and switching on are distinct reviews in the person's app. */
import { canonicalJson } from '@whombat/core';
import { controlValueFits } from '@whombat/home-api';
import {
  type HomeCallInput,
  type OperationReviewOf,
  PLACE_MODES,
  type RuleDetail,
  type RuleDo,
  RuleDraft,
  RuleDraftInput,
  RuleSaveOutput,
  RuleSwitchOutput,
  type RuleWhen,
} from '@whombat/home-api/v2';
import { homeRuleCanSet, homeRuleWouldOpen, homeTarget } from './homeSnapshot';
import { recheck, type VoiceHouse, type VoicePlan } from './localVoiceBindings';
import { problem, type VoiceResponse, type VoiceTurn } from './localVoiceCommon';
import { intentWords } from './localVoiceEvidence';
import type { VoiceSchedule } from './localVoiceSchedule';
import { homeOperationReviewRead, homeOperationReviewView, readHomeOperationReview } from './operationReview';

interface Routine {
  plan: VoicePlan;
  input: HomeCallInput<'rules.draft'>;
  schedule: VoiceSchedule;
  binding: string;
  values: string[];
  lines: string[];
}

function trigger(schedule: VoiceSchedule, at: string): RuleWhen {
  const days: Extract<RuleWhen, { on: 'time' }>['days'] =
    schedule.days === 'weekdays'
      ? ['mon', 'tue', 'wed', 'thu', 'fri']
      : schedule.days === 'weekends'
        ? ['sat', 'sun']
        : undefined;
  const on = days ? { days } : {};
  return at === 'sunrise' || at === 'sunset'
    ? { on: 'sun', event: at, offset: 0, ...on }
    : { on: 'time', at, ...on };
}

async function makeRoutine(
  turn: VoiceTurn,
  house: VoiceHouse,
  plan: VoicePlan,
  schedule: VoiceSchedule,
): Promise<Routine | null> {
  const { words: w, view } = turn;
  const { at, days, skipGuests } = schedule;
  if (!at || !house.permissions.configure || turn.role === 'member') return null;
  const time = at === 'sunrise' || at === 'sunset' ? w.sun[at] : at;
  const steps: RuleDo[] = [];
  const bindings: string[] = [];
  const values: string[] = [];
  const lines = [[w.days[days], time].join(' · ')];
  if (skipGuests) lines.push(w.guest);
  for (const { choice, t, label } of plan.steps) {
    if (
      !house.current() ||
      choice.kind !== 'set' ||
      choice.seconds !== undefined ||
      choice.intent.action === 'stop'
    )
      return null;
    const { action, value } = choice.intent;
    const page = await turn.api.call('device', { device: t.device });
    const v = page.values.find((v) => v.id === t.channels[action]);
    const target = v && homeTarget(page, v, view.locale);
    if (
      !target ||
      target.device !== t.device ||
      target.kind !== t.kind ||
      page.device.room !== t.room ||
      page.health?.state === 'not_responding' ||
      !homeRuleCanSet(target) ||
      homeRuleWouldOpen(target, value) ||
      !controlValueFits(target.range, value)
    )
      return null;
    values.push(target.id);
    bindings.push(target.binding);
    lines.push([label, intentWords(turn, choice.intent)].join(' · '));
    steps.push({ do: 'set', device: t.device, control: target.word, value });
  }
  const input = RuleDraftInput.parse({
    name: [lines[0], plan.steps[0]?.label].join(' · ').slice(0, 80).trim(),
    body: {
      kind: 'steps',
      when: [trigger(schedule, at)],
      onlyIf: skipGuests ? [{ if: 'mode', is: [...PLACE_MODES], guests: false }] : [],
      do: steps,
      until: null,
    },
    takesOver: [],
  });
  return { input, schedule, plan, lines, values, binding: canonicalJson([input, bindings]) };
}

async function fresh(turn: VoiceTurn, routine: Routine) {
  const house = await recheck(turn, routine.plan);
  if (!house) return null;
  const next = await makeRoutine(turn, house, routine.plan, routine.schedule);
  return house.current() && next?.binding === routine.binding ? house : null;
}

function sameRule(r: RuleDraft | RuleDetail, routine: Routine) {
  return (
    r.name === routine.input.name &&
    canonicalJson(r.body) === canonicalJson(routine.input.body) &&
    !r.takesOver.length &&
    r.sets.length === routine.values.length &&
    routine.values.every((v) => r.sets.includes(v))
  );
}

async function operations(turn: VoiceTurn, routine: Routine, of: OperationReviewOf) {
  const read = await readHomeOperationReview(turn.api, of, { stillCurrent: turn.current, restarts: 0 });
  if (read.status !== 'review') return null;
  const { review } = read;
  if (
    !review.accepts ||
    !review.grant ||
    !review.complete ||
    !homeOperationReviewRead(review) ||
    review.together.length ||
    review.counts.issues ||
    review.counts.writes !== review.effects.length ||
    review.effects.length !== routine.plan.steps.length
  )
    return null;
  const allowedOperations = new Set<string>();
  for (const [index, effect] of review.effects.entries()) {
    const step = routine.plan.steps[index];
    if (
      step?.choice.kind !== 'set' ||
      effect.kind !== 'write' ||
      effect.when.length ||
      effect.path !== `actions[${index}]` ||
      effect.inScene ||
      effect.issue ||
      effect.order !== index ||
      effect.device !== step.t.device ||
      effect.value !== routine.values[index]
    )
      return null;
    const { action } = step.choice.intent;
    if (
      effect.operation !== (action === 'power' ? 'switch' : action) ||
      effect.terms?.unit !== (action === 'power' ? null : action === 'setpoint' ? '°C' : '%') ||
      effect.terms?.privilege !== (action === 'setpoint' ? 'climate' : 'everyday')
    )
      return null;
    allowedOperations.add(effect.operation);
  }
  if (
    review.grant.operations.length !== allowedOperations.size ||
    review.grant.operations.some(({ operation }) => !allowedOperations.has(operation))
  )
    return null;
  const view = homeOperationReviewView(review, {
    ...turn.view,
    purpose: of.of === 'rule' ? 'switch' : 'save',
    names: {
      device: (id) => routine.plan.steps.find((s) => s.t.device === id)?.label ?? null,
      scene: () => null,
    },
  });
  const lines = [
    ...view.rows.map((row) => [row.title, row.detail].filter(Boolean).join(' · ')),
    ...(view.grant.will ? [view.grant.will] : []),
  ];
  return { lines, digest: review.digest };
}

async function activate(
  turn: VoiceTurn,
  routine: Routine,
  saved: RuleDetail,
  confirmed?: string,
): Promise<VoiceResponse> {
  const w = turn.words;
  const house = await fresh(turn, routine);
  if (!house) return problem(w.changed);
  const rule = saved.rule;
  const current = await turn.api.call('rule', { rule });
  if (
    current.rule !== rule ||
    current.on ||
    current.group ||
    current.burst ||
    current.problem ||
    current.editable === false ||
    !sameRule(current, routine) ||
    canonicalJson(current.changed) !== canonicalJson(saved.changed)
  )
    return problem(w.changed);
  const review = await operations(turn, routine, { of: 'rule', rule });
  if (!review || !house.current()) return problem(w.changed);
  if (!confirmed)
    return {
      kind: 'preview',
      text: w.enableReview,
      lines: [...routine.lines, ...review.lines],
      confirm: { label: w.enable, run: (next) => activate(next, routine, saved, review.digest) },
    };
  if (review.digest !== confirmed) return problem(w.changed);
  const on = RuleSwitchOutput.parse(
    await turn.api.call('rules.switch', { rule, reviewed: confirmed, on: true }),
  );
  if (
    !on.on ||
    on.rule !== rule ||
    on.name !== saved.name ||
    !on.accepted?.named ||
    on.accepted.review !== confirmed
  )
    return problem(w.unknown);
  return { kind: 'done', text: w.enabled, lines: [saved.name] };
}

async function save(
  turn: VoiceTurn,
  routine: Routine,
  draft: RuleDraft,
  digest: string,
): Promise<VoiceResponse> {
  const w = turn.words;
  const house = await fresh(turn, routine);
  if (!house || draft.by.name !== turn.name) return problem(w.changed);
  const review = await operations(turn, routine, { of: 'draft', draft: draft.draft });
  if (review?.digest !== digest || !house.current() || house.homeNow() >= Date.parse(draft.until))
    return problem(w.changed);
  const rule = RuleSaveOutput.parse(
    await turn.api.call('rules.save', { draft: draft.draft, reviewed: digest }),
  );
  if (rule.on || rule.accepted || rule.group || !sameRule(rule, routine)) return problem(w.unknown);
  return {
    kind: 'done',
    text: w.saved,
    lines: [rule.name],
    context: { activate: (next) => activate(next, routine, rule) },
  };
}

async function draft(turn: VoiceTurn, routine: Routine): Promise<VoiceResponse> {
  const w = turn.words;
  const house = await fresh(turn, routine);
  if (!house) return problem(w.changed);
  const result = RuleDraft.parse(await turn.api.call('rules.draft', routine.input));
  if (
    result.by.who !== 'person' ||
    result.by.name !== turn.name ||
    result.rule !== null ||
    result.willBe !== 'off' ||
    !sameRule(result, routine) ||
    Date.parse(result.until) <= house.homeNow()
  )
    return problem(w.changed);
  const review = await operations(turn, routine, { of: 'draft', draft: result.draft });
  if (!review || !house.current()) return problem(w.changed);
  return {
    kind: 'preview',
    text: w.saveReview,
    lines: [result.name, ...routine.lines, ...review.lines],
    expiresAt: Math.min(turn.now() + 120_000, turn.now() + (Date.parse(result.until) - house.homeNow())),
    context: routine.plan.context,
    confirm: { label: w.save, run: (next) => save(next, routine, result, review.digest) },
  };
}

export async function voiceRoutine(
  turn: VoiceTurn,
  house: VoiceHouse,
  plan: VoicePlan,
  schedule: VoiceSchedule,
): Promise<VoiceResponse> {
  const routine = await makeRoutine(turn, house, plan, schedule);
  if (!routine || !house.current()) return problem(turn.words.denied);
  return {
    kind: 'preview',
    text: turn.words.prepared,
    lines: routine.lines,
    context: plan.context,
    confirm: { label: turn.words.draft, run: (next) => draft(next, routine) },
  };
}
