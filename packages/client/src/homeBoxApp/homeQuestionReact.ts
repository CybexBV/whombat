/** Shared state for the two apps. Consent and pending reviews never enter the query cache, URL or outbox. */
import type { HomeTopic } from '@whombat/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApplianceSession } from '../session/types';
import type { HomeConnection } from './connection';
import type { EnergyPeriod } from './energy';
import {
  askFromHome,
  type HomeChatSource,
  HomeDeliveryUnknown,
  type HomeOffer,
  type HomeOutcome,
  type HomeReview,
  reviewHomeOffer,
} from './homeQuestion';
import { type HomePicker, useDestinations, usePick } from './homeQuestionPickers';
import { HOME_ROUTINE_WHOLE_HOME, homeRoutineRooms, homeRoutineSnapshot } from './homeRoutine';
import {
  type HomeAskOption,
  type HomeAskStart,
  type HomeAskTopic,
  homeAskDevices,
  homeIdentity,
  homeMayAsk,
  homeQuestionText,
  homeQuestionWords,
  homeSnapshot,
  safeHomeQuestion,
} from './homeSnapshot';
import { useHomeConnectionState } from './reactBase';

export type { HomePicker } from './homeQuestionPickers';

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
  // An automation starts as a routine in the person's own words; one control on a schedule is the other choice.
  const [topic, choose] = useState<HomeAskTopic>(start.kind === 'rule' ? 'routine' : start.kind);
  const wire: HomeTopic = topic === 'routine' ? 'rule' : topic;
  const prompt = (kind: HomeAskTopic) => (kind === 'energy' || kind === 'device' ? w.prompt[kind] : '');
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
  const routine = topic === 'routine';
  const needsDevice = start.kind !== 'device' && topic !== 'energy' && !routine;
  const [rooms, setRooms] = useState<HomeAskOption[] | null>(null);
  useEffect(() => {
    setRooms(null);
    if (!session || !routine) return;
    let live = true;
    void homeRoutineRooms(session, locale).then(
      (data) => {
        if (live) setRooms(data);
      },
      () => {
        if (live) setRooms([]);
      },
    );
    return () => {
      live = false;
    };
  }, [session, routine, locale]);
  const where = usePick(w.rooms, rooms ?? [], false, HOME_ROUTINE_WHOLE_HOME);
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
  const room = where.selected;
  const input = useMemo(
    (): { period: EnergyPeriod; day?: string } | { device: string } | { routine: string } | null =>
      topic === 'energy'
        ? { period, ...(day ? { day } : {}) }
        : topic === 'routine'
          ? room
            ? { routine: room }
            : null
          : id
            ? { device: id }
            : null,
    [topic, id, period, day, room],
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
        const snapshot =
          'routine' in input
            ? await homeRoutineSnapshot(session, input.routine, locale)
            : await homeSnapshot(session, input, locale);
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
  const action = wire === 'rule' || wire === 'control';
  const target = usePick(w.target, routine ? [] : (view?.targets ?? []), true);
  const selected = action && !routine ? view?.targets.find((t) => t.id === target.selected) : undefined;
  const topics: HomeAskTopic[] =
    start.kind === 'device'
      ? ['device', 'control']
      : start.kind === 'rule'
        ? ['routine', 'rule']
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
    ...(routine ? [where] : []),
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
    ...(view && action && !routine ? [target] : []),
  ];
  const invalid = !!question.trim() && !safeHomeQuestion(question);
  const preview = view ? homeQuestionText(wire, question, view, extra, selected, locale) : null;
  const loading =
    state.phase === 'connecting' ||
    !destinations ||
    (!!session && ((needsDevice && !rows) || (routine && !rooms) || (!!input && !ready && !problem)));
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
          topic: wire,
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
    scope: routine ? w.routineScope : topic === 'rule' ? w.draftScope : action ? w.scope : null,
    hint: topic === 'rule' || topic === 'control' || topic === 'routine' ? w.hint[topic] : undefined,
    toggle:
      view && view.info !== view.extra && (routine || !action)
        ? routine
          ? w.roomNames
          : topic === 'energy'
            ? w.cost
            : w.readings
        : null,
    preview,
    previewTitle: dest ? `${w.preview} · ${dest.name}` : w.preview,
    loading,
    error,
    canSend,
    busy,
    send,
    title: !needsDevice && topic !== 'energy' && !routine ? view?.title : null,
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
