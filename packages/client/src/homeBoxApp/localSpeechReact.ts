/** The same short-lived question, microphone and review on a phone and in a personal browser window. */
import { useQueryClient } from '@tanstack/react-query';
import { HOME_PREVENTION_MINOR } from '@whombat/home-api/v2';
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { QUERY_ROOT } from '../query/keys';
import { MicrophoneError, type VoiceRecorder } from '../voice/controller';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { contractAdvisorWords } from './contractAdvisorWords';
import { useHomeEnergyContract } from './energyContractReact';
import {
  checkLocalSpeech,
  HOME_SPEECH_TEXT_LIMIT,
  HOME_VOICE_MAX_SECONDS,
  homeSpeechWords,
  LocalSpeechError,
  type LocalSpeechProblem,
  localDialogueAllowed,
  localSpeechAllowed,
  transcribeLocalSpeech,
} from './localSpeech';
import { createLocalVoice, type LocalVoiceReply } from './localVoice';

interface SpeechOptions {
  box?: string;
  app: HomeAppApi;
  state: HomeConnectionState;
  locale?: string | null | undefined;
  recorder: VoiceRecorder | null;
}

type Phase = 'idle' | 'checking' | 'preparing' | 'recording' | 'transcribing' | 'asking' | 'confirming';

interface SpeechView {
  phase: Phase;
  problem: LocalSpeechProblem | null;
  seconds: number;
  level: number;
  draft: string;
  heard: boolean;
  question: string;
  reply: LocalVoiceReply | null;
}

const blank: SpeechView = {
  phase: 'idle',
  problem: null,
  seconds: HOME_VOICE_MAX_SECONDS,
  level: 0,
  draft: '',
  heard: false,
  question: '',
  reply: null,
};

/**
 * The sheet owns the only reference to this dialogue. Check the original session even between two React renders.
 * Changing the draft withdraws the visible review immediately, while keeping context for spoken refinements.
 */
function speechSession({ app, state, locale, recorder }: SpeechOptions, refresh: () => void) {
  const current = app.reviewSession?.() ?? (() => false);
  const local = { api: app, state, current };
  const dialogue = localDialogueAllowed(state) ? createLocalVoice(app, state.api.minor, locale) : null;
  const listeners = new Set<() => void>();
  let view = blank;
  let operation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let meter: ReturnType<typeof setInterval> | undefined;
  let abort: AbortController | null = null;
  const update = (patch: Partial<SpeechView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };
  const cancel = (problem: LocalSpeechProblem | null = null) => {
    operation++;
    clearTimeout(timer);
    clearInterval(meter);
    abort?.abort();
    abort = null;
    if (view.phase === 'preparing' || view.phase === 'recording' || view.phase === 'transcribing') {
      void recorder?.cancel().catch(() => {});
    }
    dialogue?.reset();
    update({ ...blank, problem });
  };
  const valid = (id: number) => {
    if (operation !== id) return false;
    if (current()) return true;
    cancel('offline');
    return false;
  };
  const deadline = (ms: number, problem: LocalSpeechProblem) => {
    clearTimeout(timer);
    timer = setTimeout(() => cancel(problem), ms);
  };
  const draftDeadline = () => deadline(120_000, 'expired');
  const edit = (text: string, heard = false, revise = false) => {
    if (view.phase !== 'idle' || !valid(operation)) return;
    // Truncating a transcript can drop a qualification or a negation at the end.
    if (text.length > HOME_SPEECH_TEXT_LIMIT) return cancel('invalid');
    if (text || view.question) draftDeadline();
    else clearTimeout(timer);
    update({
      question: revise ? '' : view.question,
      draft: text,
      heard: heard && !!text,
      problem: null,
      reply: null,
    });
  };
  const failMic = (id: number, error: unknown) => {
    if (!valid(id)) return;
    const problem =
      error instanceof LocalSpeechError
        ? error.problem
        : error instanceof MicrophoneError
          ? 'microphone'
          : 'interrupted';
    const { draft, heard } = view;
    cancel(problem);
    if (draft) draftDeadline();
    update({ draft, heard });
  };
  const stop = async () => {
    const id = operation;
    if (!recorder || view.phase !== 'recording' || !valid(id)) return;
    clearInterval(meter);
    deadline(10_000, 'timeout');
    update({ phase: 'transcribing' });
    abort = new AbortController();
    try {
      const wav = await recorder.stop();
      if (!valid(id)) {
        wav.fill(0);
        return;
      }
      clearTimeout(timer); // The upload and the transcription each have their own deadline.
      const text = await transcribeLocalSpeech({ ...local, locale, wav, signal: abort.signal });
      if (!valid(id)) return;
      abort = null;
      draftDeadline();
      update({ phase: 'idle', draft: text, heard: true });
    } catch (error) {
      failMic(id, error);
    }
  };
  const start = async () => {
    if (!recorder || !localSpeechAllowed(state) || view.phase !== 'idle' || !valid(operation)) return;
    const id = ++operation;
    deadline(10_000, 'timeout');
    update({ phase: 'checking', reply: null, problem: null });
    try {
      await checkLocalSpeech(local);
    } catch (error) {
      failMic(id, error instanceof LocalSpeechError ? error : new LocalSpeechError('offline'));
      return;
    }
    if (!valid(id)) return;
    deadline(30_000, 'timeout');
    update({ phase: 'preparing' });
    let level = 0;
    try {
      await recorder.start({
        maxSeconds: HOME_VOICE_MAX_SECONDS,
        onLevel: (value) => {
          level = value;
        },
        onEnd: (reason) => {
          if (!valid(id) || (view.phase !== 'recording' && view.phase !== 'preparing')) return;
          if (reason === 'limit' && view.phase === 'recording') void stop();
          else failMic(id, new LocalSpeechError('interrupted'));
        },
      });
    } catch (error) {
      failMic(id, error);
      return;
    }
    if (!valid(id)) return;
    const end = Date.now() + HOME_VOICE_MAX_SECONDS * 1000;
    clearTimeout(timer);
    timer = setTimeout(() => void stop(), HOME_VOICE_MAX_SECONDS * 1000);
    update({ phase: 'recording', seconds: HOME_VOICE_MAX_SECONDS, level: 0 });
    meter = setInterval(() => {
      if (valid(id)) update({ seconds: Math.max(0, Math.ceil((end - Date.now()) / 1000)), level });
    }, 100);
  };

  const run = async (action: 'ask' | 'choose' | 'confirm', reply?: LocalVoiceReply, index = -1) => {
    if (!dialogue || view.phase !== 'idle' || !valid(operation)) return;
    const text = view.draft.trim();
    if (action === 'ask' && !text) return;
    if (reply) {
      if (reply !== view.reply || text) return;
      if (Date.now() >= reply.expiresAt) return cancel('expired');
      if (action === 'confirm' && (reply.kind !== 'preview' || !reply.confirm)) return;
      if (action === 'choose' && (reply.kind !== 'clarify' || !reply.choices[index])) return;
    }
    const id = ++operation;
    const confirming = action === 'confirm';
    deadline(30_000, confirming ? 'uncertain' : 'timeout');
    update({
      phase: confirming ? 'confirming' : 'asking',
      problem: null,
      question: text || view.question,
      reply: null,
      draft: '',
      heard: false,
    });
    try {
      const answer = !reply
        ? await dialogue.ask(text)
        : confirming
          ? await dialogue.confirm(reply)
          : await dialogue.choose(reply, index);
      if (!valid(id)) return;
      if (answer.kind === 'done') refresh();
      const left = answer.expiresAt - Date.now();
      if (left <= 0) return cancel('expired');
      deadline(left, 'expired');
      update({ phase: 'idle', reply: answer });
    } catch {
      if (valid(id)) cancel(confirming ? 'uncertain' : 'offline');
    }
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => view,
    start,
    stop,
    cancel: () => cancel(),
    edit: (text: string) => edit(text, view.heard),
    revise: () => edit(view.question, false, true),
    transcript: (text: string) => {
      if (!view.draft && !view.reply?.confirm && localSpeechAllowed(state)) edit(text, true);
    },
    ask: () => run('ask'),
    choose: (reply: LocalVoiceReply, index: number) => run('choose', reply, index),
    confirm: (reply: LocalVoiceReply) => run('confirm', reply),
  };
}

export function useLocalSpeech({ app, state, locale, recorder, box }: SpeechOptions) {
  const qc = useQueryClient();
  const speech = useMemo(
    () =>
      speechSession({ app, state, locale, recorder }, () => {
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      }),
    [app, state, locale, recorder, qc],
  );
  useLayoutEffect(() => speech.cancel, [speech]);
  const view = useSyncExternalStore(speech.subscribe, speech.snapshot, speech.snapshot);
  const w = homeSpeechWords(locale);
  const personal = localDialogueAllowed(state) ? state : null;
  const examples =
    personal && personal.api.minor >= HOME_PREVENTION_MINOR
      ? [w.whyExample, ...(personal.you.role === 'owner' ? [w.savedChecks] : [])]
      : [];
  // Only an explicit question opens the private supplier picker. Once it opens the
  // form has its own lifecycle, independent of the two-minute conversation.
  const [picked, setPicked] = useState<typeof speech | null>(null);
  const openAdvisor = () => {
    if (!view.reply?.advisor || !box || !personal || Date.now() >= view.reply.expiresAt) return;
    setPicked(speech);
    speech.cancel();
  };
  const status =
    view.phase === 'idle' ? (view.problem ? w.problem[view.problem] : null) : w.phase[view.phase];
  const field = view.heard
    ? w.transcript
    : view.reply?.kind === 'clarify'
      ? w.clarify
      : view.question
        ? w.followUp
        : w.question;
  // A multi-device preview can repeat a detail (e.g. the same duration) beneath different targets.
  const occurrences = new Map<string, number>();
  const lines =
    view.reply?.lines.map((text) => {
      const n = (occurrences.get(text) ?? 0) + 1;
      occurrences.set(text, n);
      return { key: `${text}#${n}`, text };
    }) ?? [];
  return {
    ...speech,
    words: w,
    examples,
    compare:
      view.reply?.advisor && box && personal
        ? { label: contractAdvisorWords(locale).title, open: openAdvisor }
        : null,
    advisor:
      picked === speech && personal && box
        ? { app, box, personal, locale, close: () => setPicked(null) }
        : null,
    status,
    field,
    preview: view.reply?.kind === 'preview' ? view.reply.confirm : null,
    lines,
    ...view,
    busy: view.phase !== 'idle',
    microphone: !!recorder && localSpeechAllowed(state),
  };
}

// Mount only after a tap, so ordinary conversations never create a private energy query.
export type SpeechAdvisor = NonNullable<ReturnType<typeof useLocalSpeech>['advisor']>;
export function useSpeechAdvisor({ app, box, personal, locale, close }: SpeechAdvisor) {
  const { advisor, error, words } = useHomeEnergyContract(app, {
    box,
    connected: true,
    role: personal.you.role,
    version: personal.api,
    locale: locale ?? null,
  });
  const back = homeSpeechWords(locale).back;
  useLayoutEffect(() => {
    if (advisor.supported && !advisor.open) advisor.begin();
  }, [advisor]);
  return {
    message: error ?? words.load,
    back,
    form: advisor.open ? { ...advisor, words: { ...advisor.words, close: back }, close } : null,
  };
}
