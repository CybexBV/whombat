/**
 * The assistant's end of help on a connector's page, for the demos and the tests: the private Chat of a made-up Whombat
 * that takes a `help` question as the runtime does, writes for a moment and answers in words in that thread. A test decides
 * how it goes (`next`); the demo answers by the step the question was asked at.
 */
import { HomeQuestion, type Message, type TurnFailureCode } from '@whombat/core';
import type { OperationInput, SubscriptionHandlers } from '../session/types';

/** How the next question goes. Without `ms` it is answered by `answer()`. */
export interface FakeHelpTurn {
  text?: string;
  fail?: TurnFailureCode;
  reason?: string;
  /** Until its words are there. */
  ms?: number;
}
export interface FakeHelpChatOptions {
  /** The demo's: it answers by itself after this long. A test leaves it out and says when (`answer`). */
  ms?: number;
  now?: () => Date;
  lang?: () => 'en' | 'nl';
}

const CHAT = 'cnv_chat';
const PERSON = 'prn_mara';
const DUSTY = 'prn_dusty';
const SAYS: Record<'en' | 'nl', Record<string, string>> = {
  en: {
    find: 'Look in your router’s list of devices for its name, and fill in the address it shows. If it’s on another network, your router has to let Home through.',
    sign_in:
      'Open the key page on the device itself and sign in as an admin there. Make a new key, copy it at once, and paste it in the field here. The menu may be called something else in your version.',
    repair: 'It probably got a new login. Make one the same way as before, and fill it in here.',
    page: 'You only need the device to be on and connected to your network. The first step here finds it for you.',
  },
  nl: {
    find: 'Zoek in de apparatenlijst van je router naar de naam, en vul het adres in dat erbij staat. Staat het op een ander netwerk, dan moet je router Home doorlaten.',
    sign_in:
      'Open de sleutelpagina op het apparaat zelf en log daar in als beheerder. Maak een nieuwe sleutel, kopieer hem meteen en plak hem hier in het veld. Het menu kan in jouw versie anders heten.',
    repair:
      'Waarschijnlijk is de inlog veranderd. Maak er een op dezelfde manier als eerst, en vul hem hier in.',
    page: 'Het apparaat moet alleen aanstaan en op je netwerk zitten. De eerste stap hier zoekt het voor je.',
  },
};

export function createFakeHelpChat(options: FakeHelpChatOptions = {}) {
  const now = options.now ?? (() => new Date());
  const threads = new Map<string, { root: Message; replies: Message[]; step: string }>();
  const followers = new Set<{ handlers: SubscriptionHandlers; open: () => boolean }>();
  const turns: { root: string; id: string; how: FakeHelpTurn }[] = [];
  /** The turns that ended, for a late word about one. */
  const over: { root: string; id: string }[] = [];
  let plan: FakeHelpTurn[] = [];
  let refuse: number | null = null;
  let n = 0;
  const id = (prefix: string) => `${prefix}_help${++n}`;

  const message = (over: Partial<Message> & Pick<Message, 'authorId' | 'text'>): Message =>
    ({
      id: id('msg'),
      conversationId: CHAT,
      createdAt: now().toISOString(),
      editedAt: null,
      mentions: [],
      card: null,
      suggestions: [],
      more: null,
      attachments: [],
      reactions: [],
      threadRootId: null,
      replyCount: 0,
      lastReplyAt: null,
      threadParticipantIds: [],
      clientId: null,
      ...over,
    }) as Message;
  function tell(event: object) {
    for (const f of [...followers])
      if (f.open())
        f.handlers.onEvent({ topic: `conv:${CHAT}`, event, at: now().toISOString(), cursor: `c${++n}` });
  }
  const dispatch = (turn: { root: string; id: string }, state: string, failure: object | null = null) =>
    tell({
      type: 'dispatch.updated',
      dispatch: {
        id: turn.id,
        agentId: DUSTY,
        conversationId: CHAT,
        threadRootId: turn.root,
        trigger: 'dm',
        state,
        runId: null,
        createdAt: now().toISOString(),
        claimedAt: null,
        heartbeatAt: null,
        finishedAt: null,
        reason: null,
        failure,
      },
    });
  function put(root: string, reply: Message) {
    threads.get(root)?.replies.push(reply);
    tell({ type: 'message.created', message: reply });
  }

  /** The turn's end: its words in the thread, or the runtime's own card that says why there are none. */
  function finish(how: FakeHelpTurn = {}) {
    const turn = turns.shift();
    if (!turn) return;
    over.push(turn);
    const { root } = turn;
    const step = threads.get(root)?.step ?? 'page';
    const {
      fail,
      reason = '',
      text = SAYS[options.lang?.() ?? 'en'][step] ?? SAYS.en.page,
    } = { ...turn.how, ...how };
    if (fail) {
      const said = reason || 'The turn failed.';
      put(
        root,
        message({
          authorId: DUSTY,
          text: '',
          threadRootId: root,
          card: {
            kind: 'turn_failed',
            dispatchId: turn.id,
            agentId: DUSTY,
            code: fail,
            reason: said,
            retriedAt: null,
            retryDispatchId: null,
          },
        }),
      );
      return dispatch(turn, 'failed', { code: fail, reason: said });
    }
    if (text) put(root, message({ authorId: DUSTY, text, threadRootId: root }));
    dispatch(turn, 'done');
  }
  function wake(root: string) {
    const how = plan.shift() ?? {};
    const turn = { root, id: id('dsp'), how };
    turns.push(turn);
    // After the answer to the question itself, as over a real session.
    setTimeout(() => turns.includes(turn) && dispatch(turn, 'running'), 0);
    const ms = how.ms ?? options.ms;
    if (ms !== undefined) setTimeout(() => finish(), ms);
    return turn;
  }

  return {
    answer(call: string, input: OperationInput): { status: number; body: unknown } | null {
      const no = (status: number, code: string) => ({ status, body: { error: { code, message: 'No.' } } });
      if (refuse !== null && call !== 'messages.thread') {
        const status = refuse;
        refuse = null;
        return no(status, status === 409 ? 'conflict' : 'internal');
      }
      switch (call) {
        case 'chats.start': {
          const { text, homeQuestion } = input.body as { text: string; homeQuestion: unknown };
          const question = HomeQuestion.safeParse(homeQuestion);
          if (!question.success || question.data.connector?.intent !== 'help') return no(400, 'bad_request');
          if (question.data.chat !== CHAT || question.data.assistant !== DUSTY) return no(403, 'forbidden');
          const root = message({
            authorId: PERSON,
            text,
            card: {
              kind: 'pill',
              text: 'Whombat Home',
              tone: 'neutral',
              homeQuestion: 'device',
              homeConnectorRequest: question.data.connector,
            } as Message['card'],
          });
          threads.set(root.id, { root, replies: [], step: question.data.connector.help?.step ?? 'page' });
          wake(root.id);
          return {
            status: 201,
            body: {
              message: root,
              conversation: {
                id: CHAT,
                burrowId: 'bur_home',
                kind: 'dm',
                slug: 'chat',
                title: 'Chat',
                topic: '',
                actions: [],
                prNumber: null,
                repoId: null,
                createdAt: now().toISOString(),
                lastMessageAt: null,
              },
            },
          };
        }
        case 'messages.send': {
          const { text, threadRootId } = input.body as { text: string; threadRootId?: string };
          const thread = threadRootId ? threads.get(threadRootId) : null;
          if (!thread) return no(404, 'not_found');
          const reply = message({ authorId: PERSON, text, threadRootId: thread.root.id });
          put(thread.root.id, reply);
          const { id: dispatchId } = wake(thread.root.id);
          return { status: 201, body: { message: reply, dispatches: [{ dispatchId }] } };
        }
        case 'chats.threads':
          // Newest activity first, each with whether the assistant is at work in it.
          return {
            status: 200,
            body: {
              threads: [...threads.values()].reverse().map(({ root, replies }) => ({
                conversationId: CHAT,
                room: 'chat',
                rootId: root.id,
                authorId: PERSON,
                text: root.text.slice(0, 80),
                createdAt: root.createdAt,
                replyCount: replies.length,
                lastAt: replies.at(-1)?.createdAt ?? root.createdAt,
                working: turns.some((t) => t.root === root.id),
              })),
              next: null,
            },
          };
        case 'messages.thread': {
          const thread = threads.get(String(input.params.messageId));
          if (!thread) return no(404, 'not_found');
          const { root, replies } = thread;
          return {
            status: 200,
            body: {
              root,
              replies: [...replies],
              conversationId: CHAT,
              where: 'Chat',
              topic: null,
              more: null,
            },
          };
        }
        default:
          return null;
      }
    },
    follow(topics: readonly string[], handlers: SubscriptionHandlers, open: () => boolean) {
      const follower = { handlers, open };
      if (topics.includes(`conv:${CHAT}`)) followers.add(follower);
      setTimeout(() => handlers.onReady?.({ resumed: false, topics, denied: [] }), 0);
      return () => {
        followers.delete(follower);
      };
    },
    /** The connection came back: whoever follows reads again, as events may have been missed. */
    back() {
      for (const f of [...followers])
        f.handlers.onSnapshotRequired({ topics: [`conv:${CHAT}`], reason: 'restart' });
    },
    /** How the next questions go, in order. */
    next(...how: FakeHelpTurn[]) {
      plan = [...plan, ...how];
    },
    /** The next request gets this status instead of its answer. */
    refuseNext(status: number) {
      refuse = status;
    },
    /** The assistant is done with the oldest open question. */
    finish,
    /** A late word that the turn before ended, when another one is under way. */
    endedBefore() {
      const turn = over.at(-1);
      if (turn) dispatch(turn, 'done');
    },
    /** What was asked: each thread's first message, its card, and everything said after. */
    threads: () => [...threads.values()],
    following: () => followers.size,
  };
}
export type FakeHelpChat = ReturnType<typeof createFakeHelpChat>;
