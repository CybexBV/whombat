/** History is a read. Selecting a match or speaking a follow-up can only reach another read or a review. */
import { resolveLanguage } from '@whombat/core/i18n';
import {
  type ExplainInput,
  Explanation,
  HOME_CONTRACT_ADVISOR_MINOR,
  HOME_PREVENTION_MINOR,
  type HomeCallInput,
  type IncidentCheck,
  Prevention,
  PreventResult,
} from '@whombat/home-api/v2';
import { problem, type VoiceNext, type VoiceResponse, type VoiceTurn } from './localVoiceCommon';
import { fillWords } from './words';

function approval(
  label: string,
  text: string,
  lines: string[],
  input: HomeCallInput<'rules.prevent'>,
  expiresAt?: number,
): VoiceResponse {
  return {
    kind: 'preview',
    text,
    lines,
    ...(expiresAt ? { expiresAt } : {}),
    confirm: {
      label,
      async run({ api, words, role }) {
        if (role !== 'owner') return problem(words.incident.owner);
        const result = PreventResult.parse(await api.call('rules.prevent', input));
        const w = words.incident;
        if (result.state === 'checked' && input.op === 'recheck')
          return { kind: 'done', text: w.status[result.status], lines: lines.slice(0, 1) };
        if (
          (result.state === 'removed' && input.op === 'remove') ||
          (result.state === 'applied' && input.op === 'apply') ||
          (result.state === 'kept' && input.op === 'keep')
        )
          return { kind: 'done', text: w[result.state] };
        return problem(words.unknown);
      },
    },
  };
}

function checkActions({ words }: VoiceTurn, c: IncidentCheck): VoiceResponse {
  const w = words.incident;
  return {
    kind: 'clarify',
    text: c.title,
    lines: [w.status[c.status]],
    choices: [
      {
        label: w.recheck,
        run: async () => approval(w.recheck, w.recheckReview, [c.title], { op: 'recheck', id: c.id }),
      },
      {
        label: w.remove,
        run: async () => approval(w.remove, w.removeReview, [c.title], { op: 'remove', id: c.id }),
      },
    ],
  };
}

async function propose(turn: VoiceTurn, incident: string, title: string): Promise<VoiceResponse> {
  const { words, api, role, view } = turn;
  const w = words.incident;
  if (role !== 'owner') return problem(w.owner);
  const out = Prevention.parse(
    await api.call('rules.prevention', { op: 'preview', language: resolveLanguage(view.locale), incident }),
  );
  if (out.state !== 'preview') return problem(out.state === 'unavailable' ? out.message : words.unavailable);
  const expiresAt = Date.parse(out.expires);
  if (!(expiresAt > turn.now())) return problem(words.expired);
  const lines = [
    title,
    fillWords(w.counts, {
      days: String(out.days),
      before: String(out.before),
      after: String(out.after),
      blocked: String(out.blocked),
      zone: out.zone,
    }),
  ];
  if (!out.after) lines.push(w.none);
  if (out.incomplete || out.unknown) lines.push(fillWords(w.gaps, { unknown: String(out.unknown) }));
  if (out.conflicts) lines.push(fillWords(w.conflicts, { n: String(out.conflicts) }));
  if (!out.canApply) lines.push(w.noApply);
  lines.push(w.stored);
  const choice = (op: 'apply' | 'keep') => ({
    label: op === 'apply' ? w.change : w.only,
    run: async () =>
      approval(
        op === 'apply' ? w.apply : w.keep,
        op === 'apply' ? out.message : w.onlyReview,
        lines,
        { op, review: out.review },
        expiresAt,
      ),
  });
  return {
    kind: 'clarify',
    text: out.message,
    lines,
    expiresAt,
    choices: [...(out.canApply ? [choice('apply')] : []), choice('keep')],
  };
}

export async function voiceIncident(
  turn: VoiceTurn,
  request: { kind: 'explain'; query: Omit<ExplainInput, 'language'> } | { kind: 'checks' | 'advisor' },
): Promise<VoiceResponse> {
  const { words, api, role, minor, view } = turn;
  const w = words.incident;
  const language = resolveLanguage(view.locale);
  if (request.kind === 'advisor') {
    if (minor < HOME_CONTRACT_ADVISOR_MINOR) return problem(w.update);
    if (role !== 'owner' && role !== 'admin') return problem(words.denied);
    return { kind: 'answer', text: w.compare, advisor: true };
  }
  if (minor < HOME_PREVENTION_MINOR) return problem(w.update);
  if (request.kind === 'checks') {
    if (role !== 'owner') return problem(w.owner);
    const out = Prevention.parse(await api.call('rules.prevention', { op: 'checks', language }));
    if (out.state !== 'checks') return problem(out.state === 'unavailable' ? out.message : words.unavailable);
    if (!out.checks.length) return { kind: 'answer', text: w.empty };
    return {
      kind: 'clarify',
      text: w.list,
      choices: out.checks.map((c, i) => ({
        label: [String(i + 1), c.title, w.status[c.status]].join(' · '),
        run: async (next) => checkActions(next, c),
      })),
    };
  }
  if (request.kind !== 'explain') return problem(words.unavailable);
  const out = Explanation.parse(await api.call('rules.explain', { ...request.query, language }));
  const lines = out.events.flatMap((e, i) => [`${String(i + 1)} · ${e.title}`, ...e.details]);
  if (out.limited) lines.push(w.limited);
  const choices = out.events.flatMap(({ incident, title }, i) => {
    if (!incident || role !== 'owner') return [];
    const run: VoiceNext = (next) => propose(next, incident, title);
    return [{ label: out.events.length === 1 ? w.propose : fillWords(w.which, { n: String(i + 1) }), run }];
  });
  if (!choices.length) return { kind: 'answer', text: out.message, lines };
  const pick: VoiceResponse = { kind: 'clarify', text: out.message, lines, choices };
  const first = choices[0];
  const prevent: VoiceNext =
    first && out.events.length === 1 && !out.limited ? first.run : async () => ({ ...pick, text: w.choose });
  if (out.events.length === 1 && !out.limited) lines.push(w.follow);
  return { ...pick, context: { prevent } };
}
