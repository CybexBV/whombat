/**
 * Sends a reviewed move question to the person's own private Chat, the way every Home question goes: an advice-only
 * thread (the Chat's Home question restriction, so the assistant has no tools in it), checked again against the live
 * Chat and Home before anything leaves. A screenshot the person added goes up first, reserved for that Chat alone, and
 * is posted as their one reply in the same thread; if it can't go up, nothing is posted.
 */
import { canonicalJson } from '@whombat/core';
import { uploadFile } from '../uploads';
import type { HomeConnection } from './connection';
import { HOME_REVIEW_MS, HomeDeliveryUnknown, type HomeDestination, homePrivateChat } from './homeQuestion';
import { checkHomeQuestion as check, currentHome, type HomeIdentity, sameHome } from './homeSnapshot';
import {
  type MoveScreenshot,
  type MoveSnapshot,
  type MoveTopic,
  moveQuestionText,
  moveQuestionWords,
  moveScreenshotName,
  moveScreenshotProblem,
} from './moveQuestion';

/** The Chat's advice-only Home question: no proposal tool, no other tool, nothing the reply can make happen. */
const ADVICE_TOPIC = 'device';

export interface MoveShare {
  connection: HomeConnection;
  who: HomeIdentity;
  destination: HomeDestination;
  topic: MoveTopic;
  question: string;
  snapshot: MoveSnapshot;
  screenshot?: MoveScreenshot | null;
  locale?: string | null;
  /** When the snapshot was read: a review lasts `HOME_REVIEW_MS`. */
  made: number;
}

/** The screenshot couldn't go up, so nothing was posted: the person may try again or ask without it. */
export class MovePictureUnsent extends Error {}

/** The thread's first message, and whether the screenshot went with it (null: none was added). */
export interface MoveSent {
  root: string;
  picture: 'sent' | 'failed' | null;
}

export async function askMoveFromHome(share: MoveShare, active: () => boolean): Promise<MoveSent> {
  const { connection, who, destination, topic, question, snapshot, screenshot, locale, made } = share;
  const fresh = () => {
    const age = Date.now() - made;
    return age >= 0 && age < HOME_REVIEW_MS;
  };
  const text = moveQuestionText(topic, question, snapshot, !!screenshot, locale);
  check(text && fresh() && (!screenshot || !moveScreenshotProblem(screenshot)));
  const [{ client, chat }, session] = await Promise.all([
    homePrivateChat(destination.session),
    currentHome(connection, who),
  ]);
  check(canonicalJson(chat) === canonicalJson(destination.chat));
  const still = () => {
    try {
      return (
        active() &&
        fresh() &&
        sameHome(connection, who) === session &&
        canonicalJson(destination.chat) === canonicalJson(chat)
      );
    } catch {
      return false;
    }
  };
  check(still());
  let picture: string | null = null;
  // An upload that never reaches a message is removed again; nothing else of it stays.
  const unused = async () => {
    if (!picture) return;
    await client.uploads
      .discard({ params: { burrow: chat.burrow, attachmentId: picture } })
      .catch(() => undefined);
  };
  if (screenshot) {
    const up = await uploadFile(client, {
      burrow: chat.burrow,
      conversationId: chat.chat,
      file: {
        name: moveScreenshotName(screenshot),
        type: screenshot.type,
        size: screenshot.size,
        read: screenshot.read,
      },
      onReserved: (id) => {
        picture = id;
      },
    }).catch(async () => {
      await unused();
      throw new MovePictureUnsent();
    });
    picture = up.id;
    if (up.kind !== 'image' || !still()) {
      await unused();
      check(false);
    }
  }
  const sent = await client.chats
    .start({
      params: { burrow: chat.burrow },
      body: { text, homeQuestion: { topic: ADVICE_TOPIC, chat: chat.chat, assistant: chat.assistant } },
    })
    .catch(async () => {
      await unused();
      throw new HomeDeliveryUnknown();
    });
  if (sent.status !== 'ok') await unused();
  check(sent.status === 'ok');
  const { conversation, message } = sent.data;
  const posted =
    conversation.id === chat.chat &&
    conversation.kind === 'dm' &&
    !conversation.chat &&
    message.authorId === chat.owner &&
    message.conversationId === chat.chat &&
    message.text === text &&
    !message.threadRootId &&
    message.card?.kind === 'pill' &&
    message.card.homeQuestion === ADVICE_TOPIC;
  if (!posted) await unused();
  check(posted);
  if (!picture) return { root: message.id, picture: null };
  // The question is in Chat now: whatever happens to the picture, the person goes to the thread.
  if (!still()) {
    await unused();
    return { root: message.id, picture: 'failed' };
  }
  try {
    const reply = await client.messages.send({
      params: { burrow: chat.burrow, conversationId: chat.chat },
      body: {
        text: moveQuestionWords(locale).picture.caption,
        threadRootId: message.id,
        attachmentIds: [picture],
      },
    });
    if (reply.status !== 'ok') await unused();
    const ok =
      reply.status === 'ok' &&
      reply.data.message.threadRootId === message.id &&
      reply.data.message.authorId === chat.owner &&
      reply.data.message.attachments.some((a) => a.id === picture);
    return { root: message.id, picture: ok ? 'sent' : 'failed' };
  } catch {
    await unused();
    return { root: message.id, picture: 'failed' };
  }
}
