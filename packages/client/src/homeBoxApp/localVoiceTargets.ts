import {
  HOME_ASSISTANT_CHOICE_MINOR,
  type HoldEnd,
  TargetChoiceResult,
  type TargetRequest,
  TargetReview,
} from '@whombat/home-api/v2';
import { newControlRequest } from '../homeBox/control';
import { homeDayClock } from '../homeBox/when';
import { homeHouseholdWords } from './household';
import {
  isQuestion,
  recheck,
  selectVoice,
  type VoiceHouse,
  type VoicePlan,
  type VoiceStep,
  voiceHouse,
  voiceStep,
} from './localVoiceBindings';
import {
  problem,
  uniqueLabels,
  type VoiceContext,
  type VoiceResponse,
  type VoiceTurn,
} from './localVoiceCommon';
import { feedback, intentWords, measuredPower, voiceEvidence } from './localVoiceEvidence';
import type { VoiceRequest } from './localVoiceLanguage';
import { voiceRoutine } from './localVoiceRoutine';
import { homeOperationTime } from './operationReview';
import { sameTargetRequest } from './targetReview';
import { fillWords } from './words';

const MAX_TARGETS = 8;
type Review = Extract<TargetReview, { status: 'review' }>;

function endWords(turn: VoiceTurn, end: HoldEnd) {
  return 'at' in end ? homeDayClock(end.at, turn.view) : turn.words.sessionEnd;
}

function validEnds(step: VoiceStep, review: Review, now: number) {
  const { current, proposed } = review;
  const { choice, t } = step;
  const hold = t.hold?.end ?? null;
  if (
    hold?.kind !== current?.kind ||
    (hold && 'at' in hold && (!current || !('at' in current) || hold.at !== current.at))
  )
    return false;
  if (
    [current, proposed].some(
      (end) => end && (end.kind === 'unknown' || ('at' in end && Date.parse(end.at) <= now)),
    )
  )
    return false;
  if (choice.kind === 'resume') return proposed === null;
  if (choice.seconds === undefined) return true;
  if (proposed?.kind !== 'timer') return false;
  if (choice.kind === 'extend')
    return (
      current?.kind === 'timer' && Date.parse(proposed.at) === Date.parse(current.at) + choice.seconds * 1000
    );
  // Home may count a timer from the start of this minute. An unrelated default duration is never a substitute.
  const difference = Date.parse(proposed.at) - now - choice.seconds * 1000;
  return difference > -60_000 && difference < 5000;
}

function previewLines(turn: VoiceTurn, step: VoiceStep, review: Review) {
  const { words: w, view } = turn;
  const { choice, label } = step;
  const title =
    choice.kind === 'resume'
      ? w.resume
      : choice.kind === 'extend'
        ? fillWords(w.extend, { duration: homeOperationTime(choice.seconds, view) })
        : intentWords(turn, choice.intent);
  const lines = [[label, title].join(' · ')];
  if (choice.kind === 'set' && choice.seconds)
    lines.push(fillWords(w.holdFor, { duration: homeOperationTime(choice.seconds, view) }));
  if (review.current) lines.push(fillWords(w.current, { end: endWords(turn, review.current) }));
  lines.push(review.proposed ? fillWords(w.newEnd, { end: endWords(turn, review.proposed) }) : w.noEnd);
  return lines;
}

/** Each operation has its own single-use review. Stop on uncertainty and account for any earlier requests. */
async function send(turn: VoiceTurn, plan: VoicePlan, reviews: Review[]): Promise<VoiceResponse> {
  const w = turn.words;
  const house = await recheck(turn, plan);
  if (!house || reviews.some((r) => Date.parse(r.expires) <= house.homeNow())) return problem(w.changed);
  const lines: string[] = [];
  for (const [i, step] of plan.steps.entries()) {
    const review = reviews[i];
    const fail = (reason: string) => problem(i ? w.partial : reason, [...lines, `${step.label} · ${reason}`]);
    if (!review || !house.current() || Date.parse(review.expires) <= house.homeNow()) return fail(w.expired);
    const { request } = review.request;
    try {
      const result = TargetChoiceResult.parse(
        await turn.api.call('targets.choose', { review: review.review, request, confirmed: true }),
      );
      if (result.status === 'refused')
        return fail(homeHouseholdWords(turn.view.locale).problem[result.problem]);
      if (result.request !== request || result.target !== step.t.target || result.revision < step.t.revision)
        return fail(w.unknown);
      const { choice } = step;
      const d = result.decision;
      if (choice.kind === 'set') {
        if (!d || d.requested.action !== choice.intent.action || d.requested.value !== choice.intent.value)
          return fail(w.unknown);
        if (d.result.kind === 'held') return fail(feedback(turn, d, house.homeNow()));
        if (d.result.channel !== step.t.channels[d.result.chosen.action]) return fail(w.unknown);
        lines.push(
          [step.label, intentWords(turn, d.result.chosen), feedback(turn, d, house.homeNow())].join(' · '),
        );
      } else {
        if (d || (choice.kind === 'resume' ? !!result.hold : !result.hold)) return fail(w.unknown);
        lines.push([step.label, choice.kind === 'resume' ? w.resumed : w.extended].join(' · '));
      }
    } catch {
      return fail(w.unknown);
    }
  }
  return { kind: 'done', text: w.accepted, lines, context: plan.context };
}

async function preview(turn: VoiceTurn, house: VoiceHouse, plan: VoicePlan): Promise<VoiceResponse> {
  const w = turn.words;
  const reviews: Review[] = [];
  const lines: string[] = [];
  let expiresAt = turn.now() + 30_000;
  for (const step of plan.steps) {
    if (!house.current()) return problem(w.expired);
    const request: TargetRequest = {
      request: newControlRequest(),
      target: step.t.target,
      revision: step.t.revision,
      choice: step.choice,
    };
    const review = TargetReview.parse(await turn.api.call('targets.review', request));
    if (review.status === 'refused')
      return problem(homeHouseholdWords(turn.view.locale).problem[review.problem]);
    if (
      !house.current() ||
      !sameTargetRequest(request, review.request) ||
      (plan.request.duration === 'home' &&
        review.proposed?.kind !== 'schedule' &&
        review.proposed?.kind !== 'deadline') ||
      reviews.some((other) => other.review === review.review) ||
      !validEnds(step, review, house.homeNow())
    )
      return problem(w.changed);
    expiresAt = Math.min(expiresAt, turn.now() + (Date.parse(review.expires) - house.homeNow()));
    lines.push(...previewLines(turn, step, review));
    reviews.push(review);
  }
  return {
    kind: 'preview',
    text: w.review,
    lines,
    expiresAt,
    context: plan.context,
    confirm: { label: w.confirm, run: (next) => send(next, plan, reviews) },
  };
}

export async function voiceTargets(
  turn: VoiceTurn,
  request: VoiceRequest,
  last?: VoiceContext,
): Promise<VoiceResponse> {
  const { words: w } = turn;
  if (request.schedule && (turn.minor < HOME_ASSISTANT_CHOICE_MINOR || turn.role === 'member'))
    return problem(w.noRoutine);
  const house = await voiceHouse(turn);
  const { picked, multiple, suggestion } = selectVoice(house, request, last);
  const refs = picked.map((p) => p.ref);
  const context: VoiceContext = { request: { ...request, scope: undefined }, refs };
  const { intent, schedule, duration } = request;
  if (!picked.length) return problem(w.noMatch);
  if (!uniqueLabels(picked.map((p) => p.label))) return problem(w.duplicates);
  // “The other one” requires a real selection from a pair. It never means the next device in the house.
  if (refs.length === 1 && !suggestion) {
    if (request.scope === 'other') context.other = last?.refs?.[0];
    else if (
      last?.picking &&
      last.refs?.length === 2 &&
      (request.scope === 'selection' || request.scope === 'repeat')
    )
      context.other = last.refs.find((r) => r.id !== refs[0]?.id);
    else if (!request.subject && refs[0]?.id === last?.refs?.[0]?.id) context.other = last?.other;
  }
  if (picked.length > MAX_TARGETS && (!isQuestion(intent) || !multiple))
    return { kind: 'clarify', text: w.many, context: { ...context, picking: true } };
  if (suggestion || (picked.length > 1 && !multiple)) {
    return {
      kind: 'clarify',
      text: suggestion ? w.suggest : w.specify,
      context: { ...context, picking: true, suggestion },
      choices: picked.map((p) => ({
        label: p.label,
        run: (next) =>
          voiceTargets(
            next,
            { ...request, subject: '', scope: undefined },
            {
              refs: [p.ref],
              other: refs.length === 2 ? refs.find((r) => r.id !== p.ref.id) : undefined,
            },
          ),
      })),
    };
  }
  if (isQuestion(intent)) {
    if (schedule || duration) return problem(w.help);
    if (picked.length > 32) return { kind: 'clarify', text: w.many, context: { ...context, picking: true } };
    const now = house.homeNow();
    if (intent.action === 'state' && intent.power !== undefined) {
      // Unknown measurements stay visible, but “turn them off” can only address the confirmed matches.
      const refs = [];
      const lines = [];
      for (const { t, label, ref } of picked) {
        const power = measuredPower(t, now);
        if (power === undefined) lines.push([label, w.noReading].join(' · '));
        else if (power === intent.power) {
          refs.push(ref);
          lines.push(...voiceEvidence(turn, t, label, now, false));
        }
      }
      return {
        kind: 'answer',
        text: refs.length ? w.answers : intent.power ? w.noneOn : w.noneOff,
        lines,
        context: { ...context, refs },
      };
    }
    return {
      kind: 'answer',
      text: w.answers,
      lines: picked.flatMap(({ t, label }) => voiceEvidence(turn, t, label, now, intent.action === 'why')),
      context,
    };
  }
  if (schedule && !house.permissions.configure) return problem(w.noRoutine);
  if (schedule && (duration || ['stop', 'extend', 'resume'].includes(intent.action)))
    return problem(w.routineOnly);
  if (duration === 'ask' && !picked.some((p) => p.t.kind === 'climate'))
    return { kind: 'clarify', text: w.duration, context };
  const steps: VoiceStep[] = [];
  for (const target of picked) {
    const step = voiceStep(house, target, request);
    if (step === 'scheduleOnly')
      return {
        kind: 'clarify',
        text: w.scheduleOnly,
        lines: picked.map((p) => p.label),
        context,
        choices: [
          {
            label: w.reviewEnd,
            run: (next) => voiceTargets(next, { ...request, subject: '', duration: 'home' }, context),
          },
        ],
      };
    if (step === 'absolute') return { kind: 'clarify', text: w.absolute, context };
    if (typeof step === 'string') return problem(w[step], [target.label]);
    steps.push(step);
  }
  const plan = {
    steps,
    request,
    context,
    last: last?.refs
      ? { refs: last.refs, picking: last.picking, suggestion: last.suggestion, other: last.other }
      : undefined,
  };
  if (schedule) {
    if (!schedule.at)
      return {
        kind: 'clarify',
        text: w.time,
        lines: [w.days[schedule.days], ...(schedule.skipGuests ? [w.guest] : [])],
        context,
      };
    return voiceRoutine(turn, house, plan, schedule);
  }
  return preview(turn, house, plan);
}
