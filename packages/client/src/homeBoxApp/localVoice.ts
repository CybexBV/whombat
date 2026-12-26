/**
 * One foreground conversation in one resident's Home app. Nothing enters Chat, a query cache or an outbox.
 * A transcript can propose a new review. Only the exact, still visible preview can be confirmed once.
 */
import { resolveLanguage } from '@whombat/core/i18n';
import { HOME_NATIVE_CONTROL_MINOR, HOME_WARMUP_MINOR, HomeWarmup, You } from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import { problem, type VoiceResponse, type VoiceTurn, voiceWords } from './localVoiceCommon';
import { voiceCharger } from './localVoiceEvidence';
import { parseVoice } from './localVoiceLanguage';
import { voiceIncident } from './localVoicePrevention';
import { voiceTargets } from './localVoiceTargets';

export interface LocalVoiceReply {
  kind: VoiceResponse['kind'];
  text: string;
  lines: string[];
  choices: string[];
  confirm: string | null;
  advisor?: true;
  expiresAt: number;
}

export interface LocalVoice {
  ask(text: string): Promise<LocalVoiceReply>;
  choose(reply: LocalVoiceReply, index: number): Promise<LocalVoiceReply>;
  confirm(reply: LocalVoiceReply): Promise<LocalVoiceReply>;
  reset(): void;
}

const MEMORY_MS = 120_000;

interface Previous {
  reply: LocalVoiceReply;
  response: VoiceResponse;
  start: number;
  expiresAt: number;
  session: () => boolean;
  person: string;
}

type Input = { text: string } | { reply: LocalVoiceReply; index?: number };

async function respond(turn: VoiceTurn, input: Input, previous?: VoiceResponse): Promise<VoiceResponse> {
  const w = turn.words;
  if ('reply' in input) {
    const next = 'index' in input ? previous?.choices?.[input.index ?? -1] : previous?.confirm;
    return next ? next.run(turn) : problem(w.expired);
  }
  const last = previous?.context;
  const parsed = parseVoice(
    input.text,
    last?.request,
    !!(last?.charger || last?.chargers),
    !!previous?.choices?.length,
  );
  if (!parsed) return problem(w.help);
  switch (parsed.kind) {
    case 'cancel':
      return { kind: 'answer', text: w.cancelled };
    case 'spokenYes':
      return problem(w.noVoiceYes);
    case 'activate':
      return last?.activate ? last.activate(turn) : problem(w.noActivation);
    case 'prevent':
      return last?.prevent ? last.prevent(turn) : problem(w.incident.noIncident);
    case 'explain':
    case 'checks':
    case 'advisor':
      return voiceIncident(turn, parsed);
    case 'pick': {
      const choice = previous?.choices?.at(parsed.index);
      return choice ? choice.run(turn) : problem(w.noMatch);
    }
    case 'warmup': {
      if (turn.minor < HOME_WARMUP_MINOR) return problem(w.warmupUpdate);
      const { room, targetC, by } = parsed;
      const result = HomeWarmup.parse(
        await turn.api.call('energy.warmup', {
          room,
          targetC,
          by,
          language: resolveLanguage(turn.view.locale),
        }),
      );
      return result.state === 'planned' ? { kind: 'answer', text: result.message } : problem(result.message);
    }
    case 'charger':
      return voiceCharger(turn, parsed, last);
    case 'target':
      return voiceTargets(turn, parsed.request, last);
  }
}

export function createLocalVoice(
  api: HomeAppApi,
  minor: number,
  locale?: string | null,
  now = Date.now,
): LocalVoice {
  const words = voiceWords(locale);
  const view = { locale };
  let previous: Previous | undefined;
  let generation = 0;
  let busy = false;

  function reset() {
    generation++;
    busy = false;
    previous = undefined;
  }
  function show(response: VoiceResponse, expiresAt = now() + MEMORY_MS): LocalVoiceReply {
    const reply = {
      kind: response.kind,
      text: response.text,
      lines: response.lines ?? [],
      choices: response.choices?.map((choice) => choice.label) ?? [],
      confirm: response.confirm?.label ?? null,
      ...(response.advisor ? { advisor: true as const } : {}),
      expiresAt,
    };
    Object.freeze(reply.lines);
    Object.freeze(reply.choices);
    return Object.freeze(reply);
  }
  async function run(input: Input): Promise<LocalVoiceReply> {
    if (busy) return show(problem(words.changed));
    const turn = ++generation;
    const old = previous;
    previous = undefined;
    const start = now();
    const alive = old?.session() && old.start <= start && start < old.expiresAt;
    if ('reply' in input && (!alive || input.reply !== old?.reply)) return show(problem(words.expired));
    if (!Number.isSafeInteger(minor) || minor < HOME_NATIVE_CONTROL_MINOR)
      return show(problem(words.session));
    const session = api.reviewSession?.();
    if (!session) return show(problem(words.session));
    // A follow-up cannot carry authority over a reconnect or a changed role, even if the labels match.
    if (old && !alive) return show(problem(words.expired));
    const until = Math.min(start + MEMORY_MS, old?.expiresAt ?? Infinity);
    const current = () =>
      turn === generation && session() && (!old || old.session()) && now() >= start && now() < until;
    let sent = false;
    const guarded: HomeAppApi = {
      async call(name, body) {
        if (!current()) throw Error();
        if (
          name === 'targets.choose' ||
          name === 'rules.draft' ||
          name === 'rules.save' ||
          name === 'rules.prevent' ||
          name === 'rules.switch'
        )
          sent = true;
        const result = await api.call(name, body);
        if (!current()) throw Error();
        return result;
      },
    };
    busy = true;
    try {
      const me = You.parse(await guarded.call('me', {}));
      const ways = me.ways.filter((way) => way.thisOne);
      const way = ways[0];
      if (ways.length !== 1 || !way || (way.kind !== 'phone' && way.kind !== 'browser') || way.jobs.length)
        return show(problem(words.session));
      const person = JSON.stringify([me.person, me.role, way.way, way.kind]);
      if (old && old.person !== person) return show(problem(words.changed));
      const response = await respond(
        { api: guarded, role: me.role, name: me.name, minor, now, current, words, view },
        input,
        old?.response,
      );
      const expiresAt = Math.min(response.expiresAt ?? Infinity, start + MEMORY_MS);
      if (!current() || now() >= expiresAt) return show(problem(sent ? words.unknown : words.expired));
      const reply = show(response, expiresAt);
      if (response.context || response.confirm || response.choices)
        previous = { reply, response, start, expiresAt, session, person };
      return reply;
    } catch {
      return show(problem(sent ? words.unknown : current() ? words.unavailable : words.expired));
    } finally {
      if (generation === turn) busy = false;
    }
  }
  return {
    ask: (text) => run({ text }),
    choose: (reply, index) => run({ reply, index }),
    confirm: (reply) => run({ reply }),
    reset,
  };
}
