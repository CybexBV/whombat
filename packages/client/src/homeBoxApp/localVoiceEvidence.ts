/** Current personal measurements, decisions and plans have different meanings. Never infer one from another. */
import {
  ChargerOutput,
  HOME_CHARGER_MINOR,
  type HomeCharger,
  type LogicalTarget,
  type TargetDecision,
  type TargetIntent,
} from '@whombat/home-api/v2';
import { homeBlindText } from '../homeBox/control';
import { formatHomeNumber, formatHomeReading, formatHomeWatts } from '../homeBox/format';
import { homeDayClock } from '../homeBox/when';
import { chargerKwh, chargerText, homeChargerWords } from './chargerView';
import { homeHouseholdWords, sourceFresh } from './household';
import {
  problem,
  uniqueLabels,
  type VoiceContext,
  type VoiceResponse,
  type VoiceTurn,
} from './localVoiceCommon';
import type { VoiceInput } from './localVoiceLanguage';
import { normal } from './localVoiceNames';
import { homeRoomWords } from './roomPilot';
import { fillWords } from './words';

export function intentWords(turn: VoiceTurn, intent: TargetIntent) {
  const { words: w, view } = turn;
  const { locale } = view;
  if (intent.action === 'power') return formatHomeReading({ kind: 'on', on: intent.value }, locale);
  if (intent.action === 'stop') return homeRoomWords(locale).act.stop;
  const number = formatHomeNumber(intent.value, String(intent.value).split('.')[1]?.length ?? 0, locale);
  if (intent.action === 'setpoint') return fillWords(w.setpoint, { value: `${number} °C` });
  if (intent.action === 'brightness') return fillWords(w.brightness, { value: `${number} %` });
  if (intent.action === 'position')
    return intent.value === 0 || intent.value === 100
      ? homeBlindText(intent.value, view)
      : fillWords(w.position, { value: `${number} %` });
  return number + (intent.action === 'current' ? ' A' : ' %');
}

export function feedback(turn: VoiceTurn, decision: TargetDecision, now: number) {
  const { view } = turn;
  const house = homeHouseholdWords(view.locale);
  const f = house.activity.feedback;
  if (decision.result.kind === 'held')
    return fillWords(f.held, { why: house.problem[decision.result.problem] });
  const result = decision.result.feedback;
  if (result.status === 'confirmed' && Date.parse(result.at) > now) return f.unknown;
  return result.status === 'confirmed'
    ? fillWords(f.confirmedAt, { time: homeDayClock(result.at, view) })
    : f[result.status];
}

/** Only a switch reading or a dimmer-only bulb's level answers “which lights are on?”. */
export function measuredPower({ state, channels }: LogicalTarget, now: number) {
  if (state.basis !== 'measured' || !sourceFresh(state.freshness, now)) return;
  const r = state.reading;
  if (state.source === channels.power && r.kind === 'on') return r.on;
  if (state.source === channels.brightness && r.kind === 'number' && r.unit === '%') return r.value > 0;
  return;
}

export function voiceEvidence(turn: VoiceTurn, t: LogicalTarget, label: string, now: number, why: boolean) {
  const { words: w, view } = turn;
  const { state, decision } = t;
  const lines: string[] = [];
  if (
    state.basis === 'measured' &&
    sourceFresh(state.freshness, now) &&
    'at' in state.freshness &&
    state.reading.kind !== 'presence'
  ) {
    const r = state.reading;
    let value = formatHomeReading(r, view.locale);
    if (r.kind === 'number' && t.kind === 'blind' && state.source === t.channels.position && r.unit === '%')
      value = homeBlindText(r.value, view);
    if (r.kind === 'number' && t.kind === 'climate' && state.source === t.channels.setpoint)
      value = fillWords(w.setpoint, { value });
    lines.push(
      [label, value, fillWords(w.measured, { when: homeDayClock(state.freshness.at, view) })].join(' · '),
    );
  } else {
    const when =
      state.basis === 'measured' && 'at' in state.freshness && Date.parse(state.freshness.at) <= now
        ? state.freshness.at
        : null;
    lines.push(
      [label, when ? fillWords(w.stale, { when: homeDayClock(when, view) }) : w.noReading].join(' · '),
    );
  }
  if (t.unavailable) lines.push(homeHouseholdWords(view.locale).problem[t.unavailable]);
  if (why) {
    if (!decision || Date.parse(decision.at) > now) lines.push(w.noDecision);
    else {
      const result = decision.result;
      const action = result.kind === 'chosen' ? result.chosen : decision.requested;
      lines.push(
        [
          fillWords(w.decision, { when: homeDayClock(decision.at, view), reason: w.reason[decision.reason] }),
          intentWords(turn, action),
          feedback(turn, decision, now),
        ].join(' · '),
      );
    }
  }
  return lines;
}

type ChargeQuestion = Extract<VoiceInput, { kind: 'charger' }>;
type Charger = NonNullable<VoiceContext['charger']>;

function chargeEvidence(turn: VoiceTurn, c: HomeCharger, question: ChargeQuestion): VoiceResponse {
  const { words: w, view } = turn;
  const cw = homeChargerWords(view.locale);
  const { control, phase, plan } = c;
  const lines = [fillWords(w.chargerReport, { when: homeDayClock(c.asOf, view) })];
  if (c.watts !== null) lines[0] += ` · ${formatHomeWatts(c.watts, view.locale)}`;
  const stage = !c.reachable
    ? 'away'
    : phase === 'connected'
      ? 'ready'
      : phase === 'no_car'
        ? 'nocar'
        : phase === 'waiting'
          ? 'plan'
          : phase;
  const title = [c.name, cw.chip[stage]].join(' · ');
  const waiting = phase === 'waiting' || phase === 'connected';
  if (c.reachable) {
    if (control.mode) lines.push(fillWords(w.mode, { mode: cw.modes[control.mode] }));
    if (control.blocked) lines.push(cw.blocked[control.blocked]);
    if (waiting && control.wait) lines.push(cw.wait[control.wait]);
    if (waiting && !control.wait && control.mode === 'off') lines.push(cw.says.off);
    if (waiting && !control.wait && control.mode === 'sun') lines.push(cw.says.sun);
    if (control.mode === 'cheapest' && plan) {
      const next = plan.hours.find(
        (h) => Date.parse(h.end) > Date.parse(c.asOf) && Date.parse(h.start) < Date.parse(h.end),
      );
      if (next)
        lines.push(
          fillWords(w.chargingPlan, {
            start: homeDayClock(next.start, view),
            end: homeDayClock(next.end, view),
          }),
        );
      if (plan.done >= plan.goal.kWh) lines.push(w.planDone);
    }
    if (waiting && !control.wait && question.why && control.mode !== 'off') lines.push(w.chargeUnknown);
  }
  if (question.past) {
    lines.push(w.delay);
    if (c.last?.ended)
      lines.push(
        fillWords(w.lastCharge, {
          when: homeDayClock(c.last.ended, view),
          kwh: chargerText(chargerKwh(c.last.kWh, view.locale)),
        }),
      );
  }
  return { kind: 'answer', text: title, lines, context: { charger: { device: c.device, name: c.name } } };
}

/** Charger names only come from the resident's charger call. A follow-up never falls back to the first charger. */
export async function voiceCharger(
  turn: VoiceTurn,
  question: ChargeQuestion,
  last?: VoiceContext,
): Promise<VoiceResponse> {
  const { api, minor, words: w } = turn;
  if (minor < HOME_CHARGER_MINOR) return problem(w.unavailable);
  const read = async (item?: Charger) =>
    ChargerOutput.parse(await api.call('charger', item ? { device: item.device } : {}));
  const options = last?.chargers?.filter((c) => normal(c.name) === question.subject);
  const selected = question.subject ? (options?.length === 1 ? options[0] : null) : last?.charger;
  if (question.subject && !selected) return problem(w.noMatch);
  const { charger, chargers } = await read(selected ?? undefined);
  if (!charger || !chargers.length) return problem(homeChargerWords(turn.view.locale).none);
  if (selected && (charger.device !== selected.device || charger.name !== selected.name))
    return problem(w.changed);
  if (
    new Set(chargers.map((c) => c.device)).size !== chargers.length ||
    !chargers.some((c) => c.device === charger.device && c.name === charger.name)
  )
    return problem(w.changed);
  if (!selected && chargers.length > 1) {
    if (!uniqueLabels(chargers.map((c) => c.name))) return problem(w.duplicates);
    return {
      kind: 'clarify',
      text: w.specify,
      context: { chargers, chargeQuestion: question },
      choices: chargers.map((c) => ({
        label: c.name,
        run: (next) => voiceCharger(next, question, { charger: c }),
      })),
    };
  }
  return chargeEvidence(turn, charger, (question.subject && last?.chargeQuestion) || question);
}
