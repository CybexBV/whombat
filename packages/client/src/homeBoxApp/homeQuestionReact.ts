/** Shared state for the two apps. Consent and pending reviews never enter the query cache, URL or outbox. */
import type { HomeTopic } from '@whombat/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApplianceSession } from '../session/types';
import type { HomeConnection } from './connection';
import {
  askFromHome,
  type HomeChatSource,
  HomeDeliveryUnknown,
  type HomeDestination,
  type HomeOffer,
  type HomeOutcome,
  type HomeReview,
  homeDestinations,
  reviewHomeOffer,
} from './homeQuestion';
import {
  type HomeAskOption,
  type HomeAskStart,
  homeAskDevices,
  homeIdentity,
  homeMayAsk,
  homeQuestionText,
  homeQuestionWords,
  homeSnapshot,
  safeHomeQuestion,
} from './homeSnapshot';
import { useHomeConnectionState } from './react';

export interface HomePicker {
  label: string;
  choices: readonly HomeAskOption[];
  selected: string;
  select: (id: string) => void;
}
function usePick(label: string, choices: readonly HomeAskOption[], auto = false): HomePicker {
  const [picked, select] = useState('');
  return {
    label,
    choices,
    selected:
      choices.find((o) => o.id === picked)?.id ??
      (auto && !picked && choices.length === 1 ? (choices[0]?.id ?? '') : ''),
    select,
  };
}

/** Reachable assistants are read only while the person has the form open. */
function useDestinations(sources: readonly HomeChatSource[]) {
  const [options, set] = useState<HomeDestination[] | null>(null);
  const stamp = JSON.stringify(sources.map((s) => [s.device, s.name, s.owner, s.session?.state().status]));
  const current = useRef(sources);
  current.current = sources;
  // biome-ignore lint/correctness/useExhaustiveDependencies: changes in the available boxes restart the read
  useEffect(() => {
    let live = true;
    set(null);
    void homeDestinations(current.current).then((list) => {
      if (live) set(list);
    });
    return () => {
      live = false;
    };
  }, [stamp]);
  return options;
}

export interface HomeAskProps {
  start: HomeAskStart;
  connection: HomeConnection;
  homeName: string;
  sources: readonly HomeChatSource[];
  locale: string | undefined;
  sent: (device: string, root: string) => void;
  /** Keep the enclosing dialog open until delivery has a result. */
  busy: boolean;
  working: (sending: boolean) => void;
}
export function useHomeAsk({
  start,
  connection,
  homeName,
  sources,
  locale,
  sent,
  busy,
  working,
}: HomeAskProps) {
  const w = homeQuestionWords(locale);
  const [topic, choose] = useState<HomeTopic>(start.kind === 'chat' ? 'energy' : start.kind);
  const prompt = (kind: HomeTopic) => (kind === 'energy' || kind === 'device' ? w.prompt[kind] : '');
  const [question, write] = useState(prompt(topic));
  const [extra, include] = useState(false);
  const [failed, fail] = useState<'changed' | 'notSent' | null>(null);
  const currentSources = useRef(sources);
  currentSources.current = sources;
  const lock = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const state = useHomeConnectionState(connection);
  const session = state.phase === 'open' && homeMayAsk(state.you.role) ? connection.session() : null;
  const destinations = useDestinations(sources);
  // Never pick a different Whombat for the person when a box drops out while they are writing.
  const [sole] = useState(() => (sources.length === 1 ? sources[0]?.device : undefined));
  const destination = usePick(w.destination, destinations ?? [], !!sole && destinations?.[0]?.id === sole);
  const dest = destinations?.find((d) => d.id === destination.selected);
  const needsDevice = start.kind !== 'device' && topic !== 'energy';
  const [rows, setRows] = useState<HomeAskOption[] | null>(null);
  useEffect(() => {
    setRows(null);
    if (!session || !needsDevice) return;
    let live = true;
    void homeAskDevices(session).then(
      (data) => {
        if (live) setRows(data);
      },
      () => {
        if (live) setRows([]);
      },
    );
    return () => {
      live = false;
    };
  }, [session, needsDevice]);
  const device = usePick(w.device, rows ?? []);
  const id = start.kind === 'device' ? start.device : device.selected;
  const period = start.kind === 'energy' ? start.period : 'day';
  const day = start.kind === 'energy' ? start.day : undefined;
  const input = useMemo(
    () => (topic === 'energy' ? { period, ...(day ? { day } : {}) } : id ? { device: id } : null),
    [topic, id, period, day],
  );
  const [read, setRead] = useState<{
    input: typeof input;
    session: typeof session;
    snapshot: Awaited<ReturnType<typeof homeSnapshot>>;
    made: number;
    who: ReturnType<typeof homeIdentity>;
  } | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let live = true;
    setProblem(false);
    setRead(null);
    if (!session || !input) return;
    const made = Date.now();
    void Promise.resolve()
      .then(async () => {
        const who = homeIdentity(session);
        const snapshot = await homeSnapshot(session, input, locale);
        return { snapshot, who };
      })
      .then(
        ({ snapshot, who }) => {
          if (live) setRead({ input, session, snapshot, made, who });
        },
        () => {
          if (live) setProblem(true);
        },
      );
    return () => {
      live = false;
    };
  }, [input, session, locale]);
  const ready = read && read.session === session && read.input === input ? read : null;
  const view = ready?.snapshot;
  const action = topic === 'rule' || topic === 'control';
  const target = usePick(w.target, view?.targets ?? [], true);
  const selected = action ? view?.targets.find((t) => t.id === target.selected) : undefined;
  const topics: HomeTopic[] =
    start.kind === 'chat'
      ? ['energy', 'device', 'control', 'rule']
      : start.kind === 'device'
        ? ['device', 'control']
        : [start.kind];
  const pickTopic: HomePicker = {
    label: w.topic,
    choices: topics.map((id) => ({ id, name: w.topics[id] })),
    selected: topic,
    select: (id) => {
      const next = topics.find((t) => t === id);
      if (next && next !== topic) {
        choose(next);
        write(prompt(next));
        include(false);
        target.select('');
      }
    },
  };
  const pickers = [
    destination,
    ...(topics.length > 1 ? [pickTopic] : []),
    ...(needsDevice
      ? [
          {
            ...device,
            select: (id: string) => {
              device.select(id);
              target.select('');
              include(false);
            },
          },
        ]
      : []),
    ...(view && action ? [target] : []),
  ];
  const invalid = !!question.trim() && !safeHomeQuestion(question);
  const preview = view ? homeQuestionText(topic, question, view, extra, selected, locale) : null;
  const loading =
    state.phase === 'connecting' ||
    !destinations ||
    (!!session && ((needsDevice && !rows) || (!!input && !ready && !problem)));
  const error = failed
    ? w[failed]
    : loading
      ? null
      : !session || !destinations?.length || problem
        ? w.unavailable
        : (needsDevice && !rows?.length) || (action && view && !view.targets.length)
          ? w.empty
          : invalid
            ? w.safe
            : null;
  const canSend = !!(preview && dest && !busy && !loading && !error);
  async function send() {
    if (!canSend || !ready || !dest || lock.current) return;
    lock.current = true;
    working(true);
    try {
      const root = await askFromHome(
        {
          destination: dest,
          homeName,
          connection,
          who: ready.who,
          topic,
          target: selected,
          snapshot: ready.snapshot,
          extra,
          question,
          locale,
          made: ready.made,
        },
        () =>
          active.current &&
          currentSources.current.some((s) => s.owner && s.device === dest.id && s.session === dest.session),
      );
      if (active.current) sent(dest.id, root);
    } catch (error) {
      if (active.current) {
        fail(error instanceof HomeDeliveryUnknown ? 'notSent' : 'changed');
      }
    } finally {
      working(false);
    }
  }
  return {
    w,
    pickers,
    question,
    write,
    extra,
    include,
    scope: topic === 'rule' ? w.draftScope : action ? w.scope : null,
    hint: topic === 'rule' || topic === 'control' ? w.hint[topic] : undefined,
    toggle: !action && view && view.info !== view.extra ? (topic === 'energy' ? w.cost : w.readings) : null,
    preview,
    previewTitle: dest ? `${w.preview} · ${dest.name}` : w.preview,
    loading,
    error,
    canSend,
    busy,
    send,
    title: !needsDevice && topic !== 'energy' ? view?.title : null,
  };
}

export function useHomeReview(
  offer: HomeOffer,
  session: ApplianceSession,
  connection: HomeConnection | null,
  locale: string | undefined,
) {
  const w = homeQuestionWords(locale);
  const [review, set] = useState<HomeReview | null>(null);
  const [outcome, done] = useState<HomeOutcome | null>(null);
  const [busy, working] = useState(false);
  const submitted = useRef(false);
  const state = useHomeConnectionState(connection);
  useEffect(() => {
    // Once tapped, only the operation can say what happened. Reconnecting cannot spend the offer again.
    if (submitted.current) return;
    if (!connection || state.phase === 'closed' || state.phase === 'refused') {
      done('changed');
      return;
    }
    if (state.phase !== 'open') return;
    let live = true;
    // A render that disappears before the tap is handled must not consume the request.
    void Promise.resolve().then(async () => {
      if (!live) return;
      try {
        const result = await reviewHomeOffer(offer, session, connection, () => live, locale);
        if (live) set(result);
      } catch {
        if (live) done('changed');
      }
    });
    return () => {
      live = false;
    };
  }, [offer, session, connection, locale, state]);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        if (!submitted.current) done('changed');
      },
      Math.max(0, offer.until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [offer]);
  async function confirm() {
    if (!review || submitted.current || outcome) return;
    submitted.current = true;
    working(true);
    done(await review.confirm());
    working(false);
  }
  return { w, review, busy, confirm, result: outcome ? w[outcome] : null };
}
