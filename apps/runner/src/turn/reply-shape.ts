/**
 * The shape of a reply, without its words (Whombat dusty-replies.md): how long it is, whether it reads like a report
 * (headings, lists, tables) or a chat message, whether it asks with buttons, which language it is in and how many ids
 * it shows. The runner logs it as `reply.shape` after each answer so the replies can be measured over time; the same
 * numbers per day come from `apps/server/scripts/reply-shape.sql`. Pure.
 */
import type { DispatchContext } from '@whombat/core';
import { messageLanguage } from '@whombat/core/i18n';

/** What a reply says and the buttons under it. */
export type Answer = { text: string; replies: string[]; more: string | null };

export interface ReplyShape {
  trigger: string;
  words: number;
  chars: number;
  heading: boolean;
  list: boolean;
  table: boolean;
  /** It ends with a question. */
  question: boolean;
  /** How many quick replies it offers. */
  replies: number;
  more: boolean;
  /** Whombat counts it as asking (a message with quick replies is one). */
  asks: boolean;
  /** The language it is written in, `''` when it can't tell. */
  language: string;
  /** The language of the person's message that started the turn, `''` when there is none or it can't tell. */
  personLanguage: string;
  /** The language the turn was asked to answer in. */
  turnLanguage: string;
  /** Commit hashes and entity ids in the visible text. */
  idTokens: number;
  /** Messages the turn has posted so far, this one included. */
  messages: number;
}

const HEADING = /^(?:#{1,6}\s+\S|\*\*[^*\n]+\*\*:?[ \t]*$)/m;
const LIST = /^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+\S/m;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|/m;
const QUESTION = /\?[\s"”’)\]]*$/;
/** A commit hash or other hex id: seven or more hex digits with at least one digit and one letter. */
const HEX_ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi;
/** An entity id in backticks, the way Home Assistant names things (`sensor.living_room`). */
const ENTITY_ID = /`[a-z_][a-z0-9_]*\.[a-z0-9_]+`/gi;

export function replyShape(ctx: DispatchContext, answer: Answer, messages: number): ReplyShape {
  const text = answer.text;
  const trigger = ctx.trigger;
  const byPerson = !!trigger && ctx.principals.some((p) => p.id === trigger.authorId && p.kind === 'person');
  return {
    trigger: ctx.dispatch.trigger,
    words: text.split(/\s+/).filter(Boolean).length,
    chars: text.length,
    heading: HEADING.test(text),
    list: LIST.test(text),
    table: TABLE_RULE.test(text),
    question: QUESTION.test(text),
    replies: answer.replies.length,
    more: answer.more !== null,
    asks: answer.replies.length > 0,
    language: messageLanguage(text) ?? '',
    personLanguage: (byPerson && trigger ? messageLanguage(trigger.text) : null) ?? '',
    turnLanguage: ctx.replyLanguage ?? '',
    idTokens: (text.match(HEX_ID)?.length ?? 0) + (text.match(ENTITY_ID)?.length ?? 0),
    messages,
  };
}
