/**
 * Mara's private Chat as a Whombat answers a question asked from Whombat Home (docs/decisions/product-apps.md), for the
 * managed fake world's journeys: off unless a journey turns it on (`window.__WHOMBAT_FAKE__.homeAsk.on()`), so every
 * other journey reads the world as before.
 *
 * It stands in for what the runtime does: `me.get` names the owner's role, `chats.list` names the assistant of the
 * owner's own Chat, `chats.start` with a `homeQuestion` checks it is that Chat and that assistant and marks the thread's
 * first message, and a made-up assistant answers in the thread at once: in words, or for a value or a rule with the
 * suggestion a journey set (`propose`), or for an automation question with the routine of several steps a journey set
 * (`suggestRoutine`). A connector answer can also start in ordinary private Chat (`suggestConnector`). These
 * threads are kept in `localStorage` like the box's own database, so a reload finds them again; nothing of a review is
 * kept, which is the app's alone.
 */

import type { FakeHandler } from '@whombat/client/fake';
import { homeQuestionWords } from '@whombat/client/home-box-app';
import {
  HomeConnectorProposal,
  type HomeConnectorRequest,
  HomeProposal,
  HomeQuestion,
  HomeRoutine,
  type HomeTopic,
  homeConnectorFits,
  type Message,
} from '@whombat/core';
import { dusty, mara } from '@whombat/fixtures';
import { currentLocale } from '../../i18n/provider';

const STORAGE = 'whombat:fake-world:home-ask';

interface Thread {
  device: string;
  topic: HomeTopic | null;
  root: Message;
  replies: Message[];
}

interface Kept {
  on: boolean;
  /** What the assistant suggests for the next value or rule question; null: it answers in words only. */
  proposal: HomeProposal | null;
  /** The routine it suggests for the next automation question, before `proposal`; absent in an older record. */
  routine?: HomeRoutine | null;
  /** One scripted reply, including a search from ordinary Chat. A Home question otherwise gets its own step. */
  connector?: HomeConnectorProposal | null;
  threads: Thread[];
}

/** One question as a journey reads it back: which Whombat, what it was about, its exact words, and the answer's. */
export interface FakeHomeAskThread {
  device: string;
  topic: HomeTopic | null;
  root: string;
  text: string;
  answer: string | null;
  proposal: HomeProposal | null;
  routine: HomeRoutine | null;
  request: HomeConnectorRequest | null;
  connector: HomeConnectorProposal | null;
}

export interface FakeHomeAskControls {
  /** Its Whombats answer questions from Whombat Home, from now and after a reload. */
  on(): void;
  /** What the assistant suggests for the next value or rule question (null: words only). */
  propose(proposal: HomeProposal | null): void;
  /**
   * The routine of several steps it suggests for the next automation question, naming the listed controls by their
   * place (`c1`…), before any `propose` (null: none).
   */
  suggestRoutine(routine: HomeRoutine | null): void;
  /** The next connector suggestion. A query is for ordinary private Chat, numbered choices for Home only. */
  suggestConnector(proposal: HomeConnectorProposal | null): void;
  /** The questions the Whombats were asked, oldest first. */
  threads(): FakeHomeAskThread[];
}

export interface FakeHomeAsk {
  controls: FakeHomeAskControls;
  /** The world's handler for one Whombat, with the private Chat's Home questions answered over it. */
  wrap(device: string, handler: FakeHandler): FakeHandler;
  reset(): void;
}

function load(): Kept {
  try {
    const raw = localStorage.getItem(STORAGE);
    if (raw) return JSON.parse(raw) as Kept;
  } catch {
    // A broken record starts over.
  }
  return { on: false, proposal: null, routine: null, threads: [] };
}

const ANSWERS: Record<HomeTopic, string> = {
  energy: 'Most of it went to the heat pump in the evening. Nothing needs changing.',
  device: 'It looks fine: it answered every time today.',
  control: 'I’d set it as below. Review it in Whombat Home before anything changes.',
  rule: 'A rule like this would do it. Review it in Whombat Home; it starts off.',
};
/** The answer with a routine: what it leaves out is said in words too, never dropped. */
const ROUTINE_ANSWER =
  'This routine does what it can. Home’s alarm is a rehearsal only, so it isn’t in it. Review it in Whombat Home; it saves switched off.';

const refuse = (status: number, code: string, message: string) => ({
  status,
  body: { error: { code, message } },
});

export function createFakeHomeAsk(): FakeHomeAsk {
  let kept = load();
  const save = () => {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(kept));
    } catch {
      // Storage off: the threads last this page only.
    }
  };
  let seq = 0;
  const newId = () => `msg_home-ask-${Date.now().toString(36)}-${(seq++).toString(36)}`;
  const own = (device: string, root: unknown) =>
    kept.threads.find((t) => t.device === device && t.root.id === root) ?? null;

  const message = (over: Partial<Message> & Pick<Message, 'id' | 'authorId' | 'createdAt'>): Message =>
    ({
      conversationId: '',
      editedAt: null,
      text: '',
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

  const rootOf = (t: Thread): Message => ({
    ...t.root,
    replyCount: t.replies.length,
    lastReplyAt: t.replies.at(-1)?.createdAt ?? null,
    threadParticipantIds: [...new Set(t.replies.map((r) => r.authorId))],
  });

  /** The owner's one Chat as the world lists it, with its assistant, as the runtime names it. */
  const defaultChat = (body: unknown) =>
    (
      body as { chats?: { id: string; default?: boolean; room?: string; archivedAt?: string | null }[] }
    )?.chats?.find((c) => c.default && c.room === 'chat' && !c.archivedAt) ?? null;

  return {
    controls: {
      on() {
        kept.on = true;
        save();
      },
      propose(proposal) {
        // As a real assistant's card must be: the contract decides, so a journey can't set what Chat never carries.
        kept.proposal = proposal === null ? null : HomeProposal.parse(proposal);
        save();
      },
      suggestRoutine(routine) {
        kept.routine = routine === null ? null : HomeRoutine.parse(routine);
        save();
      },
      suggestConnector(proposal) {
        kept.connector = proposal === null ? null : HomeConnectorProposal.parse(proposal);
        save();
      },
      threads: () =>
        kept.threads.map((t) => {
          const answer = t.replies.at(-1);
          const card = answer?.card;
          return {
            device: t.device,
            topic: t.topic,
            root: t.root.id,
            text: t.root.text,
            answer: answer?.text ?? null,
            proposal: card?.kind === 'pill' ? (card.homeProposal ?? null) : null,
            routine: card?.kind === 'pill' ? (card.homeRoutine ?? null) : null,
            request: t.root.card?.kind === 'pill' ? (t.root.card.homeConnectorRequest ?? null) : null,
            connector: card?.kind === 'pill' ? (card.homeConnector ?? null) : null,
          };
        }),
    },
    reset() {
      kept = { on: false, proposal: null, routine: null, threads: [] };
      try {
        localStorage.removeItem(STORAGE);
      } catch {
        // Nothing kept.
      }
    },
    wrap(device, handler) {
      return async (op, raw, context) => {
        if (!kept.on) return handler(op, raw, context);
        const input = (raw ?? {}) as {
          params?: Record<string, string>;
          query?: Record<string, unknown>;
          body?: Record<string, unknown>;
        };
        const fromHome = op === 'chats.start' && !!input.body?.homeQuestion;
        const fromChat =
          (op === 'chats.start' || op === 'messages.send') &&
          !fromHome &&
          kept.connector &&
          homeConnectorFits(null, kept.connector) &&
          !input.body?.threadRootId &&
          !input.body?.subject &&
          !input.body?.finance &&
          !input.body?.reuseThread &&
          (!input.body?.attachmentIds ||
            (Array.isArray(input.body.attachmentIds) && input.body.attachmentIds.length === 0));
        if (fromHome || fromChat) {
          const body = input.body ?? {};
          const parsed = fromHome ? HomeQuestion.safeParse(body.homeQuestion) : null;
          if (parsed && !parsed.success) return refuse(400, 'bad_request', 'Invalid Home question.');
          const question = parsed?.data;
          const params = input.params ?? {};
          const [me, chats] = await Promise.all([
            handler('me.get', {}, context),
            handler('chats.list', { params, query: {} }, context),
          ]);
          const member = (me.body as { memberships?: { principalId: string }[] })?.memberships;
          const chat = defaultChat(chats.body);
          if (op === 'messages.send' && input.params?.conversationId !== chat?.id)
            return handler(op, raw, context);
          // As the runtime refuses: another Chat or assistant, a subject, a reused thread, a chosen runtime, no owner.
          if (
            me.status !== 200 ||
            member?.length !== 1 ||
            member[0]?.principalId !== mara.id ||
            !chat ||
            (question &&
              (question.chat !== chat.id ||
                question.assistant !== dusty.id ||
                body.subject ||
                body.finance ||
                body.reuseThread ||
                body.runtime))
          )
            return refuse(403, 'forbidden', 'Ask in your own private Chat.');
          if (typeof body.text !== 'string' || !body.text.trim())
            return refuse(400, 'bad_request', 'Say something first.');
          const detail = await handler(
            'conversations.get',
            { params: { burrow: params.burrow ?? '', conversationId: chat.id } },
            context,
          );
          if (detail.status !== 200) return detail;
          const conversation = (detail.body as { conversation: Record<string, unknown> }).conversation;
          const at = Date.now();
          const topic = question?.topic ?? null;
          const request = question?.connector;
          const scripted = kept.connector;
          if (request || fromChat) delete kept.connector;
          const candidate = scripted === undefined && request ? { intent: request.intent } : scripted;
          const connector =
            (request || fromChat) && candidate && homeConnectorFits(request ?? null, candidate)
              ? candidate
              : null;
          const root = message({
            id: newId() as Message['id'],
            conversationId: chat.id as Message['conversationId'],
            authorId: mara.id as Message['authorId'],
            createdAt: new Date(at).toISOString(),
            text: body.text,
            clientId: typeof body.clientId === 'string' ? body.clientId : null,
            card: topic
              ? {
                  kind: 'pill',
                  text: 'Whombat Home',
                  tone: 'neutral',
                  homeQuestion: topic,
                  ...(request && { homeConnectorRequest: request }),
                }
              : null,
          });
          // An automation question gets the routine a journey set, else the one-value suggestion, never both.
          const routine = topic === 'rule' ? (kept.routine ?? null) : null;
          const proposal =
            !routine && (topic === 'control' || topic === 'rule') && kept.proposal?.kind === topic
              ? kept.proposal
              : null;
          const suggestion = connector
            ? { homeConnector: connector }
            : routine
              ? { homeRoutine: routine }
              : proposal
                ? { homeProposal: proposal }
                : null;
          const words = homeQuestionWords(currentLocale()).connector;
          const reply = message({
            id: newId() as Message['id'],
            conversationId: chat.id as Message['conversationId'],
            authorId: dusty.id as Message['authorId'],
            createdAt: new Date(at).toISOString(),
            threadRootId: root.id,
            text: connector
              ? words.reply
              : request
                ? words.evidence[request.evidence]
                : routine
                  ? ROUTINE_ANSWER
                  : ANSWERS[topic ?? 'device'],
            ...(suggestion && {
              card: {
                kind: 'pill',
                text: connector ? 'Whombat Home' : 'Suggestion for Whombat Home',
                tone: 'neutral',
                ...suggestion,
              },
            }),
          });
          kept.threads.push({ device, topic, root, replies: [reply] });
          save();
          if (op === 'messages.send') return { status: 201, body: { message: root, dispatches: [] } };
          return {
            status: 201,
            body: { conversation: { ...conversation, lastMessageAt: root.createdAt }, message: root },
          };
        }
        const thread = own(device, input.params?.messageId ?? input.params?.rootId);
        if (thread && op === 'messages.thread')
          return {
            status: 200,
            body: {
              root: rootOf(thread),
              replies: thread.replies,
              conversationId: thread.root.conversationId,
              where: 'Chat',
              topic: null,
              more: null,
            },
          };
        if (thread && (op === 'chats.readThread' || op === 'chats.markUnread'))
          return {
            status: 200,
            body: {
              conversationId: thread.root.conversationId,
              rootId: thread.root.id,
              unread: 0,
              roomUnread: 0,
            },
          };
        const r = await handler(op, raw, context);
        if (r.status !== 200) return r;
        // A runtime from session minor 24 names the owner's role; the fixtures' person is this Whombat's owner.
        if (op === 'me.get') {
          const me = r.body as { memberships?: { principalId: string; role?: string }[] };
          if (me?.memberships?.length === 1 && me.memberships[0]?.principalId === mara.id)
            return { ...r, body: { ...me, memberships: [{ ...me.memberships[0], role: 'owner' }] } };
        }
        // The owner's own Chat names its assistant, so Whombat Home's question can go there and nowhere else.
        if (op === 'chats.list' && !input.query?.archived) {
          const chat = defaultChat(r.body);
          if (chat) {
            const list = r.body as { chats: unknown[] };
            return {
              ...r,
              body: {
                ...list,
                chats: list.chats.map((item) =>
                  item === chat ? { ...chat, homeAssistantId: dusty.id, homeConnectors: true } : item,
                ),
              },
            };
          }
        }
        return r;
      };
    },
  };
}
