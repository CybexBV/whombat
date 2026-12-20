/**
 * Shared state for the two apps. Consent and pending reviews never enter the query cache, URL or outbox.
 *
 * The person's assistant choice for the home shapes the form (`homeAskGate`, docs/decisions/product-apps.md PAPP-18):
 * off means no Ask at all; a chosen Whombat is the only place a question goes, picked for the person and never swapped
 * for another while it is away; its rights narrow what the form helps with and whether readings may go along; nothing
 * chosen (or Skip for now) lets the person pick one of their own Whombats each time, as Ask always did. The form only
 * narrows: `askFromHome` and `reviewHomeOffer` read the choice again where it is kept, and that read decides.
 */
import type { HomeTopic } from '@whombat/core';
import { HOME_ASSISTANT_CHOICE_MINOR } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { clientTree } from '../i18n/catalog';
import { HOME_ASK_GATE_WORDS } from '../i18n/messages/homeAskGate';
import type { ApplianceSession } from '../session/types';
import type { HomeAgentRefusal } from './agentChoice';
import { type HomeAgentResolved, homeAskDestinations, homeAskGate } from './agentDiscovery';
import type { HomeAgentLinkStore } from './agentLink';
import { homeAgentLinkWords } from './agentLinkReact';
import type { HomeConnection } from './connection';
import { connectorQuestionSnapshot, connectorTopic } from './connectorQuestion';
import type { EnergyPeriod } from './energy';
import {
  askFromHome,
  HOME_REVIEW_MS,
  type HomeChatSource,
  HomeConsentRefused,
  HomeDeliveryUnknown,
  type HomeDestination,
  type HomeOffer,
  type HomeOutcome,
  type HomeReview,
  type HomeThread,
  homeAskTopics,
  homeConnectorOffer,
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
  homeRuleCanSet,
  homeSnapshot,
  safeConnectorQuestion,
  safeHomeQuestion,
} from './homeSnapshot';
import { useHomeConnectionState } from './reactBase';
import { fillWords } from './words';

export type { HomePicker } from './homeQuestionPickers';

/** The app may show the same card on either phone or web. It reads no Home until Open in Home is tapped.
 * A phone, another tab or an expired card can still navigate to Connectors, with no draft or selection. */
export function useHomeConnectorCard(thread: HomeThread, session?: ApplianceSession, locale?: string | null) {
  const card = thread.replies.at(-1)?.card;
  const proposal = card?.kind === 'pill' ? card.homeConnector : null;
  const offer = proposal && session ? homeConnectorOffer(session, thread) : null;
  const until = offer?.until;
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!until) return;
    let timer: ReturnType<typeof setTimeout>;
    function expire(deadline: number) {
      // The timer can wake before the wall clock reaches the card's deadline.
      const left = deadline - Date.now();
      if (left > 0 && left <= HOME_REVIEW_MS) timer = setTimeout(() => expire(deadline), left);
      else refresh((n) => n + 1);
    }
    expire(until);
    return () => clearTimeout(timer);
  }, [until]);
  if (!proposal) return null;
  const w = homeQuestionWords(locale).connector;
  return {
    title: w.intent[proposal.intent],
    open: w.open,
    note: offer ? w.scope : w.manual,
    chooseHome: w.chooseHome,
    chooseEquipment: w.chooseEquipment,
    offer,
  };
}

/** What Ask says about the person's assistant choice: where a question goes, and why nothing went or changed. */
export const homeAskGateWords = (locale?: string | null) => clientTree(locale, HOME_ASK_GATE_WORDS);

/** The person's assistant choice as the form needs it. */
export interface HomeAskAgent {
  /** `useHomeAgentLink`'s `resolved`: null while the choice isn't known, which allows nothing. */
  resolved: HomeAgentResolved | null;
  /** This device's own store, for where the Home box doesn't keep the choice (`HomeAskConsent`). */
  local: Pick<HomeAgentLinkStore, 'get'>;
}

/** Whether the choice as the screen has it now still lets `destination` hear about `topic`. */
function stillAllowed(agent: HomeAskAgent, destination: HomeDestination, topic: HomeAskTopic) {
  const gate = homeAskGate(agent.resolved);
  return (
    !gate.hidden &&
    !gate.blocked &&
    gate.topics([topic]).length === 1 &&
    homeAskDestinations(gate, [destination]).length === 1
  );
}

type Failed = { kind: 'changed' | 'notSent' } | { kind: 'refused'; why: HomeAgentRefusal };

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
  /** Required: the person's assistant choice for this home. */
  agent: HomeAskAgent;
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
  agent,
}: HomeAskProps) {
  const w = homeQuestionWords(locale);
  const g = homeAskGateWords(locale);
  const l = homeAgentLinkWords(locale);
  const gate = homeAskGate(agent.resolved);
  const pin = agent.resolved && 'pin' in agent.resolved ? agent.resolved.pin : null;
  const names = { name: pin?.name ?? '', assistant: pin?.assistantName ?? pin?.name ?? '' };
  const currentAgent = useRef(agent);
  currentAgent.current = agent;
  // What the choice lets the form help with; a topic its rights don't allow is never offered.
  const topics = gate.topics(homeAskTopics(start));
  // An automation starts as a routine in the person's own words; one control on a schedule is the other choice.
  const connector = start.kind === 'connector' ? start : null;
  const [picked, choose] = useState<HomeAskTopic>(
    start.kind === 'connector'
      ? connectorTopic(start.intent)
      : start.kind === 'rule'
        ? 'routine'
        : start.kind,
  );
  const topic: HomeAskTopic = connector
    ? connectorTopic(connector.intent)
    : topics.includes(picked)
      ? picked
      : (topics[0] ?? picked);
  const wire: HomeTopic =
    topic === 'routine' ? 'rule' : topic === 'connector' || topic === 'connectorSetup' ? 'device' : topic;
  const prompt = (kind: HomeAskTopic) =>
    connector
      ? (connector.question ?? w.connector.prompt[connector.intent])
      : kind === 'energy' || kind === 'device'
        ? w.prompt[kind]
        : '';
  const [question, write] = useState(prompt(topic));
  const [chosenExtra, include] = useState(false);
  // Readings, cost and room names go along only where the choice lets the assistant read.
  const extra = chosenExtra && gate.extra;
  const [failed, fail] = useState<Failed | null>(null);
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
  const needsUpdate =
    wire === 'rule' && state.phase === 'open' && state.api.minor < HOME_ASSISTANT_CHOICE_MINOR;
  const session =
    state.phase === 'open' && homeMayAsk(state.you.role) && !needsUpdate ? connection.session() : null;
  // Only the Whombats the choice allows are read: none while it is off or away, else the chosen one, else all of them.
  const only = gate.only;
  const asking =
    gate.hidden || gate.blocked ? [] : only ? sources.filter((s) => s.device === only.device) : sources;
  const destinations = useDestinations(asking);
  const allowed = destinations ? homeAskDestinations(gate, destinations) : null;
  // Never pick a different Whombat for the person when a box drops out while they are writing. The chosen one is picked
  // for them, and only while it is the very Whombat and assistant they chose.
  const [sole] = useState(() => (sources.length === 1 ? sources[0]?.device : undefined));
  const destination = usePick(
    w.destination,
    allowed ?? [],
    only ? true : !!sole && allowed?.[0]?.id === sole,
  );
  const dest = allowed?.find((d) => d.id === destination.selected);
  const routine = topic === 'routine';
  const needsDevice = !connector && start.kind !== 'device' && topic !== 'energy' && !routine;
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
    ():
      | { period: EnergyPeriod; day?: string }
      | { device: string }
      | { routine: string }
      | { connector: NonNullable<typeof connector> }
      | null =>
      connector
        ? { connector }
        : topic === 'energy'
          ? { period, ...(day ? { day } : {}) }
          : topic === 'routine'
            ? room
              ? { routine: room }
              : null
            : id
              ? { device: id }
              : null,
    [topic, id, period, day, room, connector],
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
          'connector' in input
            ? await connectorQuestionSnapshot(session, input.connector, locale)
            : 'routine' in input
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
  const targets = topic === 'rule' ? (view?.targets ?? []).filter(homeRuleCanSet) : (view?.targets ?? []);
  const target = usePick(w.target, routine ? [] : targets, true);
  const selected = action && !routine ? targets.find((t) => t.id === target.selected) : undefined;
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
  const invalid =
    !!question.trim() && !(connector ? safeConnectorQuestion(question) : safeHomeQuestion(question));
  const allowedTopic = topics.includes(topic);
  const preview =
    view && allowedTopic ? homeQuestionText(wire, question, view, extra, selected, locale) : null;
  // The choice isn't known yet, or the chosen Whombat is still being read.
  const checking = !gate.hidden && (agent.resolved === null || gate.blocked === 'waiting');
  const loading =
    checking ||
    state.phase === 'connecting' ||
    (!gate.hidden && !gate.blocked && !destinations) ||
    (!!session && ((needsDevice && !rows) || (routine && !rooms) || (!!input && !ready && !problem)));
  // Why the choice lets nothing go now: off, or the chosen Whombat away, changed or gone. Never another one instead.
  const away = gate.hidden
    ? l.resolved.off
    : gate.blocked && gate.blocked !== 'waiting'
      ? fillWords(l.resolved[gate.blocked], names)
      : null;
  const unavailable = needsUpdate ? w.updateForDrafts : w.unavailable;
  const error =
    failed?.kind === 'notSent'
      ? w.notSent
      : (away ??
        (failed
          ? failed.kind === 'refused'
            ? g.refused[failed.why]
            : w[failed.kind]
          : loading
            ? null
            : !topics.length
              ? fillWords(g.notAllowed, names)
              : !session || problem
                ? unavailable
                : only && !allowed?.length
                  ? fillWords(l.resolved.unreachable, names)
                  : !allowed?.length
                    ? w.unavailable
                    : connector && dest && !dest.chat.homeConnectors
                      ? w.connector.update
                      : (needsDevice && !rows?.length) || (action && view && !targets.length)
                        ? w.empty
                        : invalid
                          ? w.safe
                          : null));
  const canSend = !!(preview && dest && allowedTopic && !busy && !loading && !error);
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
          consent: { local: agent.local },
        },
        () =>
          active.current &&
          stillAllowed(currentAgent.current, dest, topic) &&
          currentSources.current.some((s) => s.owner && s.device === dest.id && s.session === dest.session),
      );
      if (active.current) sent(dest.id, root);
    } catch (error) {
      if (active.current) {
        fail(
          error instanceof HomeConsentRefused
            ? { kind: 'refused', why: error.why }
            : { kind: error instanceof HomeDeliveryUnknown ? 'notSent' : 'changed' },
        );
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
    scope: connector
      ? w.connector.scope
      : routine
        ? w.routineScope
        : topic === 'rule'
          ? w.draftScope
          : action
            ? w.scope
            : null,
    hint: topic === 'rule' || topic === 'control' || topic === 'routine' ? w.hint[topic] : undefined,
    toggle:
      gate.extra && view && view.info !== view.extra && (routine || !action)
        ? connector
          ? w.connector.names
          : routine
            ? w.roomNames
            : topic === 'energy'
              ? w.cost
              : w.readings
        : null,
    preview,
    previewTitle: dest ? `${w.preview} · ${dest.name}` : w.preview,
    /**
     * The choice lets nothing go now (off, the chosen Whombat away, or nothing here it may help with): `error` says
     * why, and there is nothing to fill in.
     */
    blocked: away !== null || (!loading && !topics.length),
    /** Where a question goes when the person chose an assistant for this home. */
    assistant: only && pin ? fillWords(g.pinned, names) : null,
    /** What the form waits for: the chosen Whombat being read, or anything else. */
    waiting: checking && pin ? fillWords(l.resolved.waiting, names) : w.loading,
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
  const g = homeAskGateWords(locale);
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
      } catch (error) {
        if (live) done(error instanceof HomeConsentRefused ? 'refused' : 'changed');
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
    const result = await review.confirm();
    done(result);
    working(false);
    return result;
  }
  return {
    w,
    review,
    busy,
    confirm,
    outcome,
    result: outcome ? (outcome === 'refused' ? g.review.refused : w[outcome]) : null,
  };
}
