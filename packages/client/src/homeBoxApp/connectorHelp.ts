/**
 * Help that stays on a connector's page: one conversation for as long as the person is there. Home's own answers come from
 * the page itself, at once and without a network. A question of the person's own goes to the private Chat of their
 * Whombat, and its answer is read back here. A plain state machine; `connectorHelpReact.ts` draws from it.
 *
 * - **What goes along.** The person's words, the connector's public name, the step, what Home found and why the last try
 *   failed in fixed words, and Home's own story of that step, which is the same in every home. The page can't add a line to
 *   it (`helpRequest`), so no address, key, name of something in the home or stranger's text comes in that way.
 * - **How it goes.** Through the same checks as every other question from Home (`askFromHome`): the choice of assistant is
 *   read again right before, and nothing is sent when it changed. A question that holds a key, a code or an address
 *   (`helpQuestion.ts`) isn't sent, and the person keeps their text.
 * - **One thread a step, one question at a time in it.** The next question at the same step is a reply in it, once this one was
 *   answered: an answer names no question, so two at once could swap theirs. One that takes too long is left behind and the
 *   next starts a thread of its own, as another step does: the assistant gets that step's facts with its first message. The
 *   panel keeps showing the whole visit.
 * - **Every wait ends.** With the answer, with why there is none, or with “it will also be in your Chat”. Whether the
 *   assistant is still at work the Whombat's own list of threads says, also when nobody heard its turn end.
 * - **It never leads away.** It opens nothing and returns no screen to go to, only the address of the thread for who wants it.
 */
import {
  chatThreadHref,
  type DispatchState,
  HOME_CONNECTOR_GUIDE_MAX,
  type HomeConnectorHelp,
  HomeConnectorLabel,
  HomeConnectorRequest,
  type HomeConnectorStep,
  isTurnLive,
  type Message,
  type ThreadView,
  type TurnFailureCode,
  topics,
} from '@whombat/core';
import type { HomeAppSession } from '../homeBox/v2/session';
import { whombatSpeaksBring } from '../homeBox/v2/whombat';
import { createClient } from '../http/client';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_HELP_WORDS } from '../i18n/messages/homeConnectorHelp';
import { createSessionRealtime } from '../session/realtime';
import type { HomeAgentRefusal } from './agentChoice';
import type { HomeConnection } from './connection';
import { connectionsWords } from './connectionsSetup';
import { type ConnectorStory, connectorStory, connectorStoryGuide } from './connectorStories';
import { HELP_QUESTION_MAX, type HelpHolds, helpQuestionHolds, helpWords } from './helpQuestion';
import {
  askFromHome,
  type HomeAskConsent,
  HomeConsentRefused,
  HomeDeliveryUnknown,
  type HomeDestination,
  replyFromHome,
} from './homeQuestion';
import { type HomeSnapshot, homeIdentity, homeQuestionText } from './homeSnapshot';
import { fillWords } from './words';

export const connectorHelpWords = (locale?: string | null) => clientTree(locale, HOME_CONNECTOR_HELP_WORDS);
export type ConnectorHelpWords = ReturnType<typeof connectorHelpWords>;

/* What the page brings ---------------------------------------------------------------------------------------------- */

/** One of Home's own questions with its answer. `action` is the page's own, handed back as it came. */
export interface HomeHelpAnswer<A = unknown> {
  q: string;
  a: string;
  action?: A | undefined;
}
/** Where the person is, in the page's own words. */
export interface ConnectorHelpPage<A = unknown> {
  /** Its id in the directory. */
  familyId: string;
  /** Its public title. One made for this home alone is only called that. */
  title: string;
  builtForHome?: boolean;
  step: HomeConnectorStep;
  found: HomeConnectorHelp['found'];
  /** Home's fixed word for why the last try failed (`ConnectionProblem`), or null. Any other word is left out. */
  problem: string | null;
  evidence?: HomeConnectorRequest['evidence'];
  requires?: HomeConnectorRequest['requires'];
  answers: readonly HomeHelpAnswer<A>[];
}

/** A name the assistant may hear: the connector's public one, without what a name can't have. */
export function helpFamilyName(
  page: Pick<ConnectorHelpPage, 'title' | 'builtForHome'>,
  w: ConnectorHelpWords,
) {
  const name = page.title
    .replace(/[^\p{L}\p{M}\p{N} ’'(),–-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return !page.builtForHome && HomeConnectorLabel.safeParse(name).success ? name : w.family;
}

/** Home's own sentence for why a try failed. Null for a word Home doesn't have. */
function problemWords(problem: string | null, locale?: string | null): string | null {
  const known: Readonly<Record<string, string>> = connectionsWords(locale).problem;
  return problem && Object.hasOwn(known, problem) ? (known[problem] ?? null) : null;
}

/** An example of an address in a story. It is nobody's, and an assistant could take it for this home's. */
const EXAMPLE = /(?:https?:\/\/)?\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g;
/** What Home's own page of a connector says at a step, as an assistant may read it. */
export const helpLines = (story: ConnectorStory, step: HomeConnectorStep): string[] =>
  connectorStoryGuide(story, step)
    .map((line) => line.replace(EXAMPLE, '…'))
    .slice(0, HOME_CONNECTOR_GUIDE_MAX);

/** The facts that go along with a question, all of them in Home's own words. `locale`: the language of the page. */
export function helpRequest(
  page: ConnectorHelpPage,
  w: ConnectorHelpWords,
  locale?: string | null,
): HomeConnectorRequest {
  const story = page.builtForHome ? null : connectorStory(page.familyId, locale);
  return HomeConnectorRequest.parse({
    intent: 'help',
    family: helpFamilyName(page, w),
    evidence: page.evidence ?? 'family',
    requires: (page.requires ?? []).slice(0, 6),
    // Words only: this question never lets anything be set up.
    allowed: false,
    help: {
      step: page.step,
      guide: story ? helpLines(story, page.step) : [],
      found: page.found,
      problem: problemWords(page.problem, locale) ? page.problem : null,
    },
  } satisfies HomeConnectorRequest);
}

function problemLine(problem: string | null, family: string, w: ConnectorHelpWords, locale?: string | null) {
  const words = problemWords(problem, locale);
  return words ? fillWords(w.problem, { problem: fillWords(words, { family }) }) : null;
}

/** The lines below the person's words in the message, as they read them in Chat too. */
function factLines(request: HomeConnectorRequest, w: ConnectorHelpWords, locale?: string | null): string[] {
  const { help, family } = request;
  if (!help) return [];
  return [
    fillWords(w.text.where, { family, step: w.step[help.step] }),
    help.found && w.found[help.found],
    problemLine(help.problem, family, w, locale),
  ].filter((line) => !!line) as string[];
}

/** Everything that goes along, for the person who opens it before they ask: the message, then the page's lines. */
export function helpGoesAlong(
  page: ConnectorHelpPage,
  question: string,
  w: ConnectorHelpWords,
  locale?: string | null,
): string {
  const request = helpRequest(page, w, locale);
  const guide = request.help?.guide ?? [];
  return [
    helpWords(question),
    factLines(request, w, locale).join('\n'),
    guide.length ? [w.text.page, ...guide.map((g) => `· ${g}`)].join('\n') : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** As `connectorQuestionSnapshot` makes one for the other questions: who asks, and the facts, read once more when it goes. */
export async function connectorHelpSnapshot(
  session: HomeAppSession,
  page: ConnectorHelpPage,
  locale?: string | null,
): Promise<HomeSnapshot> {
  const w = connectorHelpWords(locale);
  const request = helpRequest(page, w, locale);
  const info = factLines(request, w, locale).join('\n');
  return {
    title: request.family,
    info,
    extra: info,
    targets: [],
    connector: {
      who: homeIdentity(session),
      request,
      familyId: page.familyId,
      equipment: [],
      devices: [],
      rooms: [],
      revision: null,
      read: async () => ({
        familyId: page.familyId,
        family: request.family,
        evidence: request.evidence,
        allowed: false,
      }),
    },
    again: (now) => connectorHelpSnapshot(now, page, locale),
  };
}

/** Why these words can't go as they are: too `long`, or what they hold that stays at home. Null: they may. */
export function helpQuestionProblem(question: string): 'long' | HelpHolds | null {
  const text = helpWords(question);
  return text.length > HELP_QUESTION_MAX ? 'long' : helpQuestionHolds(text);
}

/** Whether this Whombat answers help on a page: new enough, with an assistant that may hear about connectors. */
export const helpsOnPage = (d: Pick<HomeDestination, 'session' | 'chat'>) => {
  const state = d.session.state();
  return state.status === 'open' && whombatSpeaksBring(state.info.protocol) && !!d.chat.homeConnectors;
};

/* The thread, read back --------------------------------------------------------------------------------------------- */

/** One thread as this page needs it. */
export interface HelpThread {
  replies: readonly Message[];
  /** A turn of the assistant is under way. */
  live: boolean;
  /** Why the last turn ended without an answer. */
  failure: { code: TurnFailureCode; reason: string } | null;
}
export interface HelpWatch {
  /** Another question goes into the thread: what became of the turns before says nothing about this one. */
  expect(): void;
  /** It has gone: the message it is, and the turn it started when the Whombat said which. */
  asked(message: string, turn: string | null): void;
  /** It didn't go after all: everything is as it was before `expect`. */
  release(): void;
  close(): void;
}
/** Read again while an answer is awaited, in case an event never came. */
const READ_AGAIN_MS = 25_000;
/** So often without anybody saying that the assistant is at work: then it isn't asked about any more. */
const READS_IN_THE_DARK = 8;
/** A question's thread is among the newest ones. */
const THREADS = 20;

/**
 * Follows one thread over the session the page already holds: one read when the subscription stands, then its live events.
 * It is read again when the connection came back, and now and then while an answer is awaited. `root` is the first question.
 */
export function watchHelpThread(
  destination: Pick<HomeDestination, 'session' | 'chat'>,
  root: string,
  listener: (seen: { thread?: HelpThread; open: boolean }) => void,
): HelpWatch {
  const { session, chat } = destination;
  const client = createClient({ session, validateResponses: false });
  const realtime = createSessionRealtime(session);
  let thread: HelpThread = { replies: [], live: true, failure: null };
  /** The question whose answer is awaited. Null: it is on its way, and nothing that is read says anything about it yet. */
  let question: string | null = root;
  /** Its turn, once known, and the turns of the questions before it. */
  let turn: string | null = null;
  const seenTurns = new Set<string>();
  let oldTurns: ReadonlySet<string> = new Set();
  /** The turns that ended, each with why it failed. */
  const over = new Map<string, HelpThread['failure']>();
  let before: Pick<HelpThread, 'live' | 'failure'> = thread;
  let closed = false;
  let reading = false;
  let dark = 0;
  const isOpen = () => session.state().status === 'open';
  const tell = () => {
    if (!closed) listener({ thread, open: isOpen() });
  };
  const put = (message: Message) => {
    const known = thread.replies.some((r) => r.id === message.id);
    const replies = known
      ? thread.replies.map((r) => (r.id === message.id ? message : r))
      : [...thread.replies, message];
    thread = { ...thread, replies };
    tell();
  };
  /** Whether this turn is one of an earlier question. */
  const isOld = (id: string) => oldTurns.has(id) || (turn !== null && id !== turn && thread.live);

  async function read() {
    if (reading || closed || !isOpen()) return;
    reading = true;
    const about = question;
    try {
      const params = { burrow: chat.burrow, messageId: root };
      const view: ThreadView = await client.messages.thread({ params, query: { limit: 50 } });
      if (view.root.id !== root) return;
      // What came as an event while this was read stays.
      const read = new Set(view.replies.map((r) => r.id));
      thread = { ...thread, replies: [...view.replies, ...thread.replies.filter((r) => !read.has(r.id))] };
      // It says how the question went only when it has the question itself.
      const from = about === root ? 0 : view.replies.findIndex((r) => r.id === about) + 1;
      if (thread.live && about !== null && (about === root || from > 0)) {
        const answered = view.replies.slice(from).some((r) => r.authorId === chat.assistant && endsTurn(r));
        const working = answered ? false : await atWork();
        dark = working === null ? dark + 1 : 0;
        if (working === false && question === about) thread = { ...thread, live: false };
      }
      tell();
    } catch {
      // The next event, the connection's return or the slow read below tries again.
    } finally {
      reading = false;
    }
  }
  /** Whether the assistant has a turn in this thread now, by the Whombat's own list. Null: the list doesn't say. */
  async function atWork(): Promise<boolean | null> {
    const list = await client.chats
      .threads({ params: { burrow: chat.burrow }, query: { limit: THREADS } })
      .catch(() => null);
    return list?.threads.find((t) => t.rootId === root)?.working ?? null;
  }
  const offs = [
    realtime.onEvent((event) => {
      switch (event.type) {
        case 'message.created':
        case 'message.updated':
          if (event.message.threadRootId === root) put(event.message);
          return;
        case 'dispatch.updated': {
          const { dispatch } = event;
          if (dispatch.threadRootId !== root) return;
          const { id } = dispatch;
          seenTurns.add(id);
          const now = turnSeen(thread, dispatch.state, dispatch.failure ?? null);
          if (now.live) over.delete(id);
          else over.set(id, now.failure);
          if (isOld(id)) return;
          thread = now;
          tell();
          return;
        }
        case 'typing':
          // Only a turn that is still on. A last sign of one that ended wakes nothing.
          if (event.threadRootId === root && event.active) dark = 0;
      }
    }),
    realtime.onResync(() => void read()),
    realtime.onStatus(tell),
    realtime.subscribe(topics.conversation(chat.chat)),
  ];
  realtime.connect();
  const timer = setInterval(() => {
    if (thread.live && question !== null && dark < READS_IN_THE_DARK) void read();
  }, READ_AGAIN_MS);
  // The connection may have dropped already, right after the question went.
  tell();
  return {
    expect() {
      before = { live: thread.live, failure: thread.failure };
      question = null;
      turn = null;
      oldTurns = new Set(seenTurns);
      thread = { ...thread, live: true, failure: null };
      dark = 0;
    },
    asked(message, its) {
      question = message;
      turn = its;
      // Its answer, or its end, may have been here before the Whombat said that the question was.
      if (its) thread = { ...thread, live: !over.has(its), failure: over.get(its) ?? null };
      tell();
    },
    release() {
      question = thread.replies.findLast((r) => r.authorId === chat.owner)?.id ?? root;
      thread = { ...thread, ...before };
      tell();
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const off of offs) off();
      realtime.disconnect();
    },
  };
}
/** Words of the assistant, or the runtime's own card that there are none: that turn is over. */
const endsTurn = (reply: Message) =>
  !reply.deletedAt &&
  (reply.text.trim() !== '' || (reply.card?.kind === 'turn_failed' && !reply.card.retriedAt));
export function turnSeen(
  thread: HelpThread,
  state: DispatchState,
  failure: HelpThread['failure'],
): HelpThread {
  if (isTurnLive(state)) return { ...thread, live: true, failure: null };
  return {
    ...thread,
    live: false,
    failure: state === 'failed' ? (failure ?? { code: 'internal', reason: '' }) : null,
  };
}

/** The assistant's words after one of the person's messages, up to their next. */
export function helpAnswerTo(
  thread: Pick<HelpThread, 'replies'>,
  asked: { root: string; message: string },
  assistant: string,
): { text: string; failed: HelpThread['failure'] } {
  const from = asked.message === asked.root ? 0 : thread.replies.findIndex((r) => r.id === asked.message) + 1;
  // A reply that isn't in what was read yet has no answer yet either.
  if (asked.message !== asked.root && from === 0) return { text: '', failed: null };
  const words: string[] = [];
  let failed: HelpThread['failure'] = null;
  for (const reply of thread.replies.slice(from)) {
    if (reply.authorId !== assistant) break;
    if (reply.deletedAt) continue;
    if (reply.card?.kind === 'turn_failed') {
      failed = { code: reply.card.code, reason: reply.card.reason };
      continue;
    }
    if (reply.text.trim()) {
      words.push(reply.text.trim());
      failed = null;
    }
  }
  return { text: words.join('\n\n'), failed };
}

/* The conversation ------------------------------------------------------------------------------------------------- */

export type HelpFailure = 'signin' | 'usage_limit' | 'refused' | 'silent' | 'other' | 'changed' | 'unknown';
export type HelpSaid<A = unknown> =
  | { id: string; by: 'person'; text: string }
  | { id: string; by: 'home'; text: string; action?: A | undefined }
  | {
      id: string;
      by: 'assistant';
      /** The assistant's name. */
      name: string;
      /**
       * `sending`: it is on its way. `writing`: it arrived, no words yet. `said`: there are words (`more`: and more may come).
       * `failed`: nothing came, and `failed` or `refusal` says why.
       */
      is: 'sending' | 'writing' | 'said' | 'failed';
      text: string;
      more: boolean;
      /** Waited for longer than usual (`slow`), or so long that the person had better go on (`late`). */
      wait: 'slow' | 'late' | null;
      /** The Whombat isn't connected: what comes, comes once it is back. */
      away: boolean;
      failed: HelpFailure | null;
      refusal: HomeAgentRefusal | null;
      /** The server's own safe sentence, such as when a limit ends. */
      reason: string;
      question: string;
      chat: { device: string; href: string } | null;
    };
type Assisted = Extract<HelpSaid, { by: 'assistant' }>;

export interface HelpAsk {
  destination: HomeDestination;
  /** The assistant's own name. */
  name: string;
  homeName: string;
  consent: HomeAskConsent;
}
export interface ConnectorHelpOptions {
  connection: HomeConnection;
  locale?: () => string | null | undefined;
  onState: () => void;
  slowMs?: number;
  lateMs?: number;
}
const failureOf = (code: TurnFailureCode): HelpFailure =>
  code === 'signin' || code === 'usage_limit' || code === 'refused' ? code : 'other';
const SLOW_MS = 20_000;
const LATE_MS = 3 * 60_000;

/** One visit to one connector's page. */
export function createConnectorHelp<A = unknown>(options: ConnectorHelpOptions) {
  interface Open {
    step: HomeConnectorStep;
    device: string;
    key: string;
    root: string;
    assistant: string;
    problem: string | null;
    found: HomeConnectorHelp['found'];
    watch: HelpWatch;
    asked: { id: string; message: string }[];
    /** Whether a question arrived in it nobody could tell, so its answer could pass for the next one's. No more go in. */
    left: boolean;
    /** The next question is on its way: what the thread says now isn't about the ones before it. */
    sending: boolean;
    /** As it was last seen, for the pause after a turn that ended without words. */
    live: boolean;
  }
  let log: HelpSaid<A>[] = [];
  let open: Open[] = [];
  let closed = false;
  let sending = false;
  let n = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const newId = () => `h${++n}`;
  const put = (next: HelpSaid<A>[]) => {
    log = next;
    if (!closed) options.onState();
  };
  const edit = (id: string, patch: Partial<Assisted>) =>
    put(log.map((s) => (s.id === id && s.by === 'assistant' ? { ...s, ...patch } : s)));
  const said = (id: string) =>
    log.find((s): s is Extract<HelpSaid<A>, { by: 'assistant' }> => s.id === id && s.by === 'assistant');
  const later = (id: string, ms: number, wait: Assisted['wait']) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      const s = said(id);
      if (s && (s.is === 'sending' || s.is === 'writing')) edit(id, { wait });
    }, ms);
    timers.add(timer);
  };

  /** What the thread says now, for every question asked in it. */
  function seen(t: Open, { thread, open: connected }: { thread?: HelpThread; open: boolean }) {
    if (!thread) return;
    t.live = thread.live;
    for (const [i, { id, message }] of t.asked.entries()) {
      const was = said(id);
      if (!was) continue;
      const last = i === t.asked.length - 1 && !t.sending && !t.left;
      const { text, failed } = helpAnswerTo(thread, { root: t.root, message }, t.assistant);
      const why = failed ?? (last && !thread.live ? thread.failure : null);
      if (text)
        edit(id, { is: 'said', text, more: last && thread.live, wait: null, away: false, failed: null });
      else if (why)
        edit(id, { is: 'failed', failed: failureOf(why.code), reason: why.reason, away: false, wait: null });
      else {
        edit(id, { away: !connected });
        // The turn ended and its words may still be on their way: only a while later is it silence.
        if (last && !thread.live && was.is === 'writing') hush(t, id);
      }
    }
  }
  const hushed = new Set<string>();
  function hush(t: Open, id: string) {
    if (hushed.has(id)) return;
    hushed.add(id);
    const timer = setTimeout(() => {
      timers.delete(timer);
      hushed.delete(id);
      // Another turn may have begun meanwhile, as when the person tried again in Chat.
      if (said(id)?.is === 'writing' && !t.live) edit(id, { is: 'failed', failed: 'silent', wait: null });
    }, 4_000);
    timers.add(timer);
  }

  /** The question of a thread that has no answer yet. */
  const awaited = (t: Open): Assisted | null => {
    const s = said(t.asked.at(-1)?.id ?? '');
    return s && (s.is === 'sending' || s.is === 'writing' || (s.is === 'said' && s.more)) ? s : null;
  };
  /** Whether the question before this one, at this step, is still being answered. Not once that takes too long. */
  const holds = (step: HomeConnectorStep, device?: string) =>
    open.some((t) => {
      const one = t.step === step && (!device || t.device === device) ? awaited(t) : null;
      return one !== null && one.wait !== 'late';
    });

  async function ask(page: ConnectorHelpPage, question: string, to: HelpAsk): Promise<boolean> {
    const text = helpWords(question);
    if (closed || sending || !text || helpQuestionProblem(text) || holds(page.step, to.destination.id))
      return false;
    sending = true;
    const locale = options.locale?.();
    const w = connectorHelpWords(locale);
    const id = newId();
    const { destination, consent, homeName } = to;
    put([
      ...log,
      { id: newId(), by: 'person', text },
      {
        id,
        by: 'assistant',
        name: to.name,
        is: 'sending',
        text: '',
        more: false,
        wait: null,
        away: false,
        failed: null,
        refusal: null,
        reason: '',
        question: text,
        chat: null,
      },
    ]);
    later(id, options.slowMs ?? SLOW_MS, 'slow');
    later(id, options.lateMs ?? LATE_MS, 'late');
    const active = () => !closed;
    try {
      const session = options.connection.session();
      if (!session) throw new Error('No Home session');
      const who = homeIdentity(session);
      let thread = open.find(
        (t) =>
          t.step === page.step &&
          t.device === destination.id &&
          t.key === destination.chat.key &&
          !t.left &&
          !awaited(t),
      );
      if (thread) {
        const { help, family } = helpRequest(page, w, locale);
        // The thread has the facts of its first question. What became of the page since goes with this one.
        const news =
          help && (help.problem !== thread.problem || help.found !== thread.found)
            ? [help.found && w.found[help.found], problemLine(help.problem, family, w, locale)].filter(
                Boolean,
              )
            : [];
        thread.sending = true;
        thread.watch.expect();
        try {
          const { message, turn } = await replyFromHome(
            {
              connection: options.connection,
              who,
              destination,
              consent,
              root: thread.root,
              question: text,
              facts: news.join('\n'),
            },
            active,
          );
          thread.problem = help?.problem ?? null;
          thread.found = help?.found ?? null;
          thread.asked.push({ id, message });
          thread.sending = false;
          arrived(id, thread);
          thread.watch.asked(message, turn);
        } catch (error) {
          thread.sending = false;
          thread.left = error instanceof HomeDeliveryUnknown;
          thread.watch.release();
          throw error;
        }
      } else {
        const snapshot = await connectorHelpSnapshot(session, page, locale);
        const root = await askFromHome(
          {
            connection: options.connection,
            who,
            homeName,
            destination,
            topic: 'device',
            snapshot,
            question: text,
            extra: false,
            locale: locale ?? null,
            made: Date.now(),
            consent,
          },
          active,
        );
        const { help } = helpRequest(page, w, locale);
        const mine: Open = {
          step: page.step,
          device: destination.id,
          key: destination.chat.key,
          root,
          assistant: destination.chat.assistant,
          problem: help?.problem ?? null,
          found: help?.found ?? null,
          watch: { expect() {}, asked() {}, release() {}, close() {} },
          asked: [{ id, message: root }],
          left: false,
          sending: false,
          live: true,
        };
        thread = mine;
        open.push(mine);
        arrived(id, mine);
        if (!closed) mine.watch = watchHelpThread(destination, root, (now) => seen(mine, now));
      }
      return true;
    } catch (error) {
      edit(id, {
        is: 'failed',
        wait: null,
        ...(error instanceof HomeConsentRefused
          ? { refusal: error.why }
          : { failed: error instanceof HomeDeliveryUnknown ? 'unknown' : 'changed' }),
      });
      return false;
    } finally {
      sending = false;
      if (!closed) options.onState();
    }
  }

  /** It is in the thread now. An answer that was quicker than the word of that is shown right after. */
  function arrived(id: string, { device, root }: Open) {
    const { is } = said(id) ?? {};
    edit(id, {
      ...(is === 'sending' && { is: 'writing' }),
      chat: { device, href: chatThreadHref('chat', root) },
    });
  }

  return {
    log: (): readonly HelpSaid<A>[] => log,
    sending: () => sending,
    /** The question before is still being answered at this step, so the next one waits. */
    holds: (step: HomeConnectorStep) => holds(step),
    /** Whether something already went to an assistant in this visit, so the line about what goes along was read. */
    asked: () => log.some((s) => s.by === 'assistant'),
    /** One of Home's own questions: the answer is there at once. */
    answer(one: HomeHelpAnswer<A>) {
      put([
        ...log,
        { id: newId(), by: 'person', text: one.q },
        { id: newId(), by: 'home', text: one.a, ...(one.action !== undefined && { action: one.action }) },
      ]);
    },
    ask,
    /** The person left the page. What was asked stays in their Chat; nothing is read or shown here any more. */
    close() {
      closed = true;
      for (const t of open) t.watch.close();
      open = [];
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
export type ConnectorHelpTalk<A = unknown> = ReturnType<typeof createConnectorHelp<A>>;

/** What the message will be, for a test and for the fold: the person's words and the facts, or null when it can't go. */
export async function helpMessage(
  session: HomeAppSession,
  page: ConnectorHelpPage,
  question: string,
  locale?: string | null,
): Promise<string | null> {
  return homeQuestionText('device', question, await connectorHelpSnapshot(session, page, locale), false);
}
