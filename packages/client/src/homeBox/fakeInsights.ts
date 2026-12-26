/** The app demo and the sealed test box share Linden Lane's examples and local choices. */
import {
  ADVICE_CALL_SPECS,
  base64Bytes,
  type EnergyPlanDispatch,
  HOME_VOICE_MAX_BYTES,
  type HomeCallInput,
  type HomeCallName,
  type HomeDoctorReport,
  type HomeEnergyPlan,
  type HomeRoute,
  type HomeSuggestionChoice,
  type HomeVoiceListenInput,
  type HomeVoiceListenResult,
  type HomeWarmupInput,
  INSIGHTS_CALL_SPECS,
  type Lang,
  PREVENTION_CALL_SPECS,
  voiceListenRouteAllowed,
} from '@whombat/home-api/v2';
import {
  createAdviceExample,
  createPreventionExample,
  INSIGHTS_CALL_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { randomBytes } from '../homeBoxApp/fakeBoxIds';
import { base64url } from '../homeBoxApp/fakeWorldIdentity';

type Call =
  | keyof typeof INSIGHTS_CALL_SPECS
  | keyof typeof ADVICE_CALL_SPECS
  | keyof typeof PREVENTION_CALL_SPECS;
export function isInsightsCall(call: HomeCallName): call is Call {
  return (
    Object.hasOwn(INSIGHTS_CALL_SPECS, call) ||
    Object.hasOwn(ADVICE_CALL_SPECS, call) ||
    Object.hasOwn(PREVENTION_CALL_SPECS, call)
  );
}

const HOUR = 3_600_000;

function doctor(now: number, language: Lang, issue: boolean): HomeDoctorReport {
  const checkedAt = new Date(now).toISOString();
  const report: HomeDoctorReport = { checkedAt, stale: false, truncated: false, incidents: [] };
  const example = INSIGHTS_CALL_EXAMPLES['health.doctor'].output.incidents[0];
  if (issue)
    report.incidents.push({
      ...example,
      since: new Date(now - 2 * HOUR).toISOString(),
      lastSeen: checkedAt,
      ...(language === 'nl'
        ? {
            title: 'Het weerstation stuurt geen metingen meer',
            explanation: 'Misschien is de stroom of de verbinding uitgevallen.',
            evidence: ['Al twee uur geen meting.'],
            affected: ['Weerstation in de tuin'],
            steps: ['Controleer de stroom en de verbinding.'],
            verification: 'Kijk of er een nieuwe temperatuurmeting is.',
          }
        : {
            evidence: [...example.evidence],
            affected: [...example.affected],
            steps: [...example.steps],
          }),
    });
  return report;
}

function plan(now: number, language: Lang, state: HomeEnergyPlan['state']): HomeEnergyPlan {
  const asOf = new Date(now).toISOString();
  const nl = language === 'nl';
  if (state !== 'ready') {
    const reason =
      state === 'limited'
        ? nl
          ? 'Er zijn nog geen stroomprijzen.'
          : 'Electricity prices aren’t available yet.'
        : nl
          ? 'Er is nu geen laadplan.'
          : 'There’s no charging plan right now.';
    return { asOf, state, until: null, baselineEur: null, plannedEur: null, reasons: [reason], periods: [] };
  }
  const example = INSIGHTS_CALL_EXAMPLES['energy.plan'].output;
  const period = example.periods[0];
  return {
    ...example,
    asOf,
    until: new Date(now + 24 * HOUR).toISOString(),
    reasons: [nl ? 'De auto kan wachten tot de stroom goedkoper is.' : example.reasons[0]],
    periods: [
      {
        ...period,
        start: new Date(now + 12 * HOUR).toISOString(),
        end: new Date(now + 14 * HOUR).toISOString(),
        reason: nl ? 'Dit zijn de goedkoopste uren voor vertrek.' : period.reason,
      },
    ],
  };
}

interface Recording {
  session: symbol;
  id: string;
  language: Lang;
  next: number;
  bytes: number;
  working: boolean;
  expires: number;
}

export function createFakeInsights(options: {
  now: () => Date;
  issue: () => boolean;
  empty?: boolean;
  energy: () => HomeEnergyPlan['state'];
}) {
  // Retain counts only. The demo always supplies a harmless question, never a command.
  const advice = createAdviceExample(options.empty);
  const prevention = createPreventionExample();
  let active: Recording | null = null;
  let revision = 0;
  let enabled = false;
  const dispatch = () => ({ enabled, revision: `1.${revision}` });
  function listen(
    input: HomeVoiceListenInput,
    session: symbol,
    route: HomeRoute,
    now: number,
  ): HomeVoiceListenResult {
    if (!voiceListenRouteAllowed(route)) return { state: 'unavailable' };
    if (active && now >= active.expires) active = null;
    if (input.op === 'status') return { state: active ? 'busy' : 'ready' };
    if (input.op === 'begin') {
      if (active) return { state: 'busy' };
      const id = base64url(randomBytes(16));
      active = {
        session,
        id,
        language: input.language,
        next: 0,
        bytes: 0,
        working: false,
        expires: now + 30_000,
      };
      return { state: 'recording', id, next: 0 };
    }
    if (!active || active.session !== session || active.id !== input.id) return { state: 'expired' };
    const recording = active;
    active = null;
    if (input.op === 'cancel') return { state: 'cancelled' };
    if (input.op === 'chunk' && !recording.working && input.index === recording.next) {
      recording.bytes += base64Bytes(input.data);
      if (recording.bytes > HOME_VOICE_MAX_BYTES) return { state: 'invalid' };
      recording.next++;
      active = recording;
      return { state: 'recording', id: recording.id, next: recording.next };
    }
    if (input.op === 'finish' && !recording.working && recording.bytes > 0) {
      active = { ...recording, working: true, expires: now + 30_000 };
      return { state: 'working', id: recording.id };
    }
    if (input.op === 'poll' && recording.working)
      return {
        state: 'heard',
        text: recording.language === 'nl' ? 'Welke lampen staan aan?' : 'Which lights are on?',
      };
    return { state: 'invalid' };
  }

  return {
    /** Both dispatchers have checked the minor, role and input before calling. */
    answer(call: Call, input: unknown, session: symbol, route: HomeRoute, owner: boolean) {
      const now = options.now().getTime();
      switch (call) {
        case 'rules.explain':
          return prevention.explain(input as HomeCallInput<'rules.explain'>, session, owner, now);
        case 'rules.prevention':
          return owner && prevention.preview(input as HomeCallInput<'rules.prevention'>, session, now);
        case 'rules.prevent':
          return owner && prevention.save(input as HomeCallInput<'rules.prevent'>, session, now);
        case 'rules.suggestions':
          return advice.read((input as { language: Lang }).language);
        case 'rules.suggestions.set':
          return advice.change(input as HomeSuggestionChoice);
        case 'updates.rehearsal':
          return advice.rehearsal(now);
        case 'backup.verification':
          return advice.verification(now);
        case 'voice.listen':
          return listen(input as HomeVoiceListenInput, session, route, now);
        case 'health.doctor':
          return doctor(now, (input as { language: Lang }).language, options.issue());
        case 'energy.warmup': {
          const { room, by, targetC, language } = input as HomeWarmupInput;
          const nl = language === 'nl';
          if (
            !['living room', 'woonkamer'].includes(room) ||
            by !== '07:00' ||
            targetC !== 21 ||
            options.energy() !== 'ready'
          )
            return {
              state: 'unavailable',
              message: nl
                ? 'Home heeft nog te weinig metingen. Er is niets veranderd.'
                : 'Home needs more readings. Nothing changed.',
            };
          return nl
            ? {
                state: 'planned',
                message:
                  'Woonkamer, 21 °C om 07:00. Begin rond 05:45. Dit is een schatting. Er is niets veranderd.',
              }
            : INSIGHTS_CALL_EXAMPLES['energy.warmup'].output;
        }
        case 'energy.plan':
          return {
            ...plan(now, (input as { language: Lang }).language, options.energy()),
            dispatch: dispatch(),
          };
        case 'energy.plan.use': {
          const choice = input as EnergyPlanDispatch;
          if (choice.revision !== dispatch().revision || (choice.enabled && options.energy() !== 'ready'))
            return null;
          enabled = choice.enabled;
          revision++;
          return dispatch();
        }
      }
    },
    end(session: symbol) {
      if (active?.session === session) active = null;
    },
  };
}
