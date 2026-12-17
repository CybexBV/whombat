/**
 * The move question's form for both apps: what the person asks about, the thing or dashboard it is about, their words,
 * an optional screenshot the app made and holds, and exactly what goes. Nothing is read from Home until the form is
 * open, nothing leaves until the person shares, and the review never enters the query cache, the URL or the outbox.
 */
import type { MigrationStatus, MoveInRow } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HomeAppSession } from '../homeBox/v2/session';
import type { HomeConnection } from './connection';
import { type HomeChatSource, HomeDeliveryUnknown } from './homeQuestion';
import { type HomePicker, useDestinations, usePick } from './homeQuestionPickers';
import {
  type HomeIdentity,
  homeIdentity,
  homeMayAsk,
  homeQuestionWords,
  safeHomeQuestion,
} from './homeSnapshot';
import {
  MOVE_TOPICS,
  type MoveAskStart,
  type MoveLayout,
  type MoveScreenshot,
  type MoveSnapshot,
  type MoveTopic,
  moveAskSpoken,
  moveGapRows,
  moveLayoutFacts,
  moveQuestionText,
  moveRowChoice,
  moveRowFacts,
  moveRowHasReading,
  moveScreenshotProblem,
  moveStatusFacts,
  moveStatusRead,
} from './moveQuestion';
import { askMoveFromHome, MovePictureUnsent, type MoveSent } from './moveQuestionSend';
import { useHomeConnectionState } from './reactBase';

export interface MoveAskProps {
  start: MoveAskStart;
  connection: HomeConnection;
  sources: readonly HomeChatSource[];
  locale: string | undefined;
  /** Home's dashboard made from the old one: offers “Make this dashboard more familiar” with its shape. */
  layout?: MoveLayout | null;
  /** A screenshot the person added on this device; the app makes it, shows it and lets it go. */
  screenshot?: MoveScreenshot | null;
  sent: (device: string, result: MoveSent) => void;
  /** Keep the enclosing dialog open until delivery has a result. */
  busy: boolean;
  working: (sending: boolean) => void;
}

interface Read {
  session: HomeAppSession;
  status: MigrationStatus;
  who: HomeIdentity;
  made: number;
}

export function useMoveAsk({
  start,
  connection,
  sources,
  locale,
  layout,
  screenshot,
  sent,
  busy,
  working,
}: MoveAskProps) {
  const w = homeQuestionWords(locale);
  const m = w.move;
  const topics = MOVE_TOPICS.filter((t) => t !== 'dashboard' || !!layout);
  const first: MoveTopic = start.kind === 'dashboard' && !layout ? 'needs' : start.kind;
  const [topic, choose] = useState<MoveTopic>(first);
  const [question, write] = useState<string>(m.prompt[first]);
  const [reading, include] = useState(false);
  const [failed, fail] = useState<'changed' | 'notSent' | 'unsent' | null>(null);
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
  const spoken = state.phase === 'open' && moveAskSpoken(state.api);
  const session =
    state.phase === 'open' && spoken && homeMayAsk(state.you.role) ? connection.session() : null;
  const destinations = useDestinations(sources);
  // Never pick a different Whombat for the person when a box drops out while they are writing.
  const [sole] = useState(() => (sources.length === 1 ? sources[0]?.device : undefined));
  const destination = usePick(w.destination, destinations ?? [], !!sole && destinations?.[0]?.id === sole);
  const dest = destinations?.find((d) => d.id === destination.selected);

  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let live = true;
    setProblem(false);
    setRead(null);
    if (!session) return;
    const made = Date.now();
    void Promise.resolve()
      .then(async () => {
        const who = homeIdentity(session);
        return { who, status: await moveStatusRead(session) };
      })
      .then(
        ({ who, status }) => {
          if (live) setRead({ session, status, who, made });
        },
        () => {
          if (live) setProblem(true);
        },
      );
    return () => {
      live = false;
    };
  }, [session]);
  const ready = read?.session === session ? read : null;

  const needsRows = topic === 'gap';
  const selectedKey = start.kind === 'gap' ? start.key : undefined;
  const [rows, setRows] = useState<{ session: HomeAppSession; rows: MoveInRow[] } | null>(null);
  const [rowsFailed, setRowsFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setRowsFailed(false);
    if (!session || !needsRows) return;
    void moveGapRows(session, selectedKey).then(
      (list) => {
        if (live) setRows({ session, rows: list });
      },
      () => {
        if (live) setRowsFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [session, needsRows, selectedKey]);
  const gapRows = rows?.session === session ? rows.rows : null;
  const choices = useMemo(() => (gapRows ?? []).map((r) => moveRowChoice(r, locale)), [gapRows, locale]);
  const thing = usePick(m.thing, choices, false, start.kind === 'gap' ? (start.key ?? '') : '');
  const row = needsRows ? gapRows?.find((r) => r.key === thing.selected) : undefined;

  const snapshot = useMemo<MoveSnapshot | null>(
    () =>
      ready
        ? {
            status: moveStatusFacts(ready.status, locale),
            ...(row ? { row: moveRowFacts(row, reading, locale) } : {}),
            ...(layout ? { layout: moveLayoutFacts(layout, locale) } : {}),
          }
        : null,
    [ready, row, reading, layout, locale],
  );

  const pickTopic: HomePicker = {
    label: w.topic,
    choices: topics.map((id) => ({ id, name: m.topics[id] })),
    selected: topic,
    select: (id) => {
      const next = topics.find((t) => t === id);
      if (next && next !== topic) {
        choose(next);
        write(m.prompt[next]);
        include(false);
      }
    },
  };
  const pickers: HomePicker[] = [
    destination,
    ...(topics.length > 1 ? [pickTopic] : []),
    ...(needsRows && gapRows?.length
      ? [
          {
            ...thing,
            select: (id: string) => {
              thing.select(id);
              include(false);
            },
          },
        ]
      : []),
  ];

  const pictureProblem = screenshot ? moveScreenshotProblem(screenshot) : null;
  // A new or removed screenshot is a new try after one that couldn't go up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the screenshot itself clears the note
  useEffect(() => {
    fail((f) => (f === 'unsent' ? null : f));
  }, [screenshot]);
  const invalid = !!question.trim() && !safeHomeQuestion(question);
  const preview = snapshot ? moveQuestionText(topic, question, snapshot, !!screenshot, locale) : null;
  const loading =
    state.phase === 'connecting' ||
    !destinations ||
    (!!session && ((!ready && !problem) || (needsRows && !gapRows && !rowsFailed)));
  const blocking =
    failed && failed !== 'unsent'
      ? w[failed]
      : loading
        ? null
        : state.phase === 'open' && !spoken
          ? m.older
          : !session || !destinations?.length || problem || (needsRows && rowsFailed)
            ? w.unavailable
            : needsRows && !gapRows?.length
              ? m.noGaps
              : invalid
                ? w.safe
                : pictureProblem
                  ? m.picture[pictureProblem]
                  : null;
  const error = blocking ?? (failed === 'unsent' ? m.picture.unsent : null);
  const canSend = !!(preview && dest && !busy && !loading && !blocking);

  async function send() {
    if (!canSend || !ready || !dest || !snapshot || lock.current) return;
    lock.current = true;
    working(true);
    try {
      const result = await askMoveFromHome(
        {
          connection,
          who: ready.who,
          destination: dest,
          topic,
          question,
          snapshot,
          screenshot: screenshot ?? null,
          locale,
          made: ready.made,
        },
        () =>
          active.current &&
          currentSources.current.some((s) => s.owner && s.device === dest.id && s.session === dest.session),
      );
      if (active.current) sent(dest.id, result);
    } catch (error) {
      if (!active.current) return;
      if (error instanceof MovePictureUnsent) {
        // Nothing was posted: the person may try again.
        lock.current = false;
        fail('unsent');
      } else fail(error instanceof HomeDeliveryUnknown ? 'notSent' : 'changed');
    } finally {
      working(false);
    }
  }

  return {
    w,
    m,
    topic,
    pickers,
    question,
    write,
    /** Include the selected thing's reading: offered only for a figure, on or off, open or closed. */
    toggle: row && moveRowHasReading(row) ? m.reading : null,
    extra: reading,
    include,
    scope: topic === 'dashboard' ? m.layoutScope : m.scope,
    picture: m.picture,
    pictureProblem: pictureProblem ? m.picture[pictureProblem] : null,
    preview,
    previewTitle: dest ? `${w.preview} · ${dest.name}` : w.preview,
    privacy: m.privacy,
    loading,
    error,
    canSend,
    busy,
    send,
  };
}
export type MoveAskForm = ReturnType<typeof useMoveAsk>;
export type { MoveSent } from './moveQuestionSend';
