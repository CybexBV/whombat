/**
 * Session-minor filtering and reply-text guards for connector `help` questions.
 */
import type { Message, PillCard, RealtimeEvent } from '@whombat/core';
import { HomeConnectorLabel, HomeTopic } from '@whombat/core';
import { decodeTolerant, HOME_CONNECTOR_HELP_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { answerFor, eventFor } from '../automations/older-apps';
import {
  hasConnectorReplyWords,
  hasHomeReplyText,
  knowsHomeConnectorHelp,
  messageForMinor,
  pillCardForMinor,
} from './home-help';

/**
 * Minor-144 shape of `HomeConnectorRequest` and `PillCard`: strict object without `help` in the intent enum or as a
 * field. An older app decodes messages against this schema.
 */
const Minor144ConnectorRequest = z.strictObject({
  intent: z.enum(['compatibility', 'find', 'start', 'resume', 'place']),
  family: HomeConnectorLabel,
  evidence: z.enum(['verified', 'family', 'unverified', 'unsupported', 'unknown']),
  requires: z.array(z.enum(['bridge', 'interface', 'button', 'local', 'account', 'code'])).max(6),
  allowed: z.boolean(),
  matches: z.number().int().min(0).max(999).optional(),
  devices: z.number().int().min(0).max(32).optional(),
  rooms: z.number().int().min(0).max(32).optional(),
});

const Minor144PillCard = z.object({
  kind: z.literal('pill'),
  text: z.string().min(1).max(200),
  tone: z.enum(['neutral', 'ok', 'warn', 'danger', 'accent']),
  homeQuestion: HomeTopic.optional(),
  homeConnectorRequest: Minor144ConnectorRequest.optional(),
});

const helpPill: PillCard = {
  kind: 'pill',
  text: 'Whombat Home',
  tone: 'neutral',
  homeQuestion: 'device',
  homeConnectorRequest: {
    intent: 'help',
    family: 'UniFi Protect',
    evidence: 'family',
    requires: [],
    allowed: false,
    help: {
      step: 'sign_in',
      guide: ['Open Protect settings and create an API key.'],
      found: 'none',
      problem: 'login_refused',
    },
  },
};

const startPill: PillCard = {
  kind: 'pill',
  text: 'Whombat Home',
  tone: 'neutral',
  homeQuestion: 'device',
  homeConnectorRequest: {
    intent: 'start',
    family: 'Philips Hue',
    evidence: 'verified',
    requires: ['bridge'],
    allowed: true,
  },
};

function sampleMessage(card: PillCard): Message {
  return {
    id: 'msg_root',
    conversationId: 'cnv_dm',
    authorId: 'prn_mara',
    createdAt: '2026-12-23T09:00:00.000Z',
    editedAt: null,
    text: 'Where do I create the API key?',
    mentions: [],
    card,
    suggestions: [],
    more: null,
    attachments: [],
    reactions: [],
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    threadParticipantIds: ['prn_mara'],
    clientId: null,
  };
}

describe('connector help compatibility for older apps', () => {
  it('gates connector help at session minor 145', () => {
    expect(knowsHomeConnectorHelp(undefined)).toBe(true);
    expect(knowsHomeConnectorHelp(HOME_CONNECTOR_HELP_MINOR)).toBe(true);
    expect(knowsHomeConnectorHelp(HOME_CONNECTOR_HELP_MINOR + 1)).toBe(true);
    expect(knowsHomeConnectorHelp(HOME_CONNECTOR_HELP_MINOR - 1)).toBe(false);
    expect(knowsHomeConnectorHelp(100)).toBe(false);
  });

  it('strips help homeConnectorRequest below minor 145 so an older app still decodes and draws the pill', () => {
    // Unfiltered, minor 144 fails even under tolerant decoding because `help` is an unrecognized key on a strict object.
    expect(decodeTolerant(Minor144PillCard, helpPill).ok).toBe(false);

    const filteredCard = pillCardForMinor(helpPill, HOME_CONNECTOR_HELP_MINOR - 1);
    expect(filteredCard).toEqual({
      kind: 'pill',
      text: 'Whombat Home',
      tone: 'neutral',
      homeQuestion: 'device',
    });
    expect(decodeTolerant(Minor144PillCard, filteredCard).ok).toBe(true);

    // Newer apps keep the full help request on the root pill.
    expect(pillCardForMinor(helpPill, HOME_CONNECTOR_HELP_MINOR)).toEqual(helpPill);
    expect(pillCardForMinor(helpPill, undefined)).toEqual(helpPill);

    // Other connector intents stay intact for older apps.
    expect(pillCardForMinor(startPill, HOME_CONNECTOR_HELP_MINOR - 1)).toEqual(startPill);
    expect(decodeTolerant(Minor144PillCard, startPill).ok).toBe(true);
  });

  it('reaches every answer and live event that carries the question', () => {
    const older = HOME_CONNECTOR_HELP_MINOR - 1;
    const asked = sampleMessage(helpPill);
    const other = sampleMessage(startPill);
    const plain = { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeQuestion: 'device' };
    expect(messageForMinor(asked, older).card).toEqual(plain);

    const answers: [op: string, body: Record<string, unknown>][] = [
      ['messages.thread', { root: asked, replies: [other] }],
      ['messages.list', { messages: [asked, other] }],
      ['conversations.pins', { messages: [asked, other] }],
      ['messages.get', { message: asked }],
      ['messages.pin', { message: asked }],
    ];
    for (const [op, body] of answers) {
      const read = answerFor(op, body, older) as {
        root?: Message;
        replies?: Message[];
        message?: Message;
        messages?: Message[];
      };
      expect((read.root ?? read.message ?? read.messages?.[0])?.card, op).toEqual(plain);
      const beside = read.replies?.[0] ?? read.messages?.[1];
      if (beside) expect(beside.card, op).toEqual(startPill);
      expect(answerFor(op, body, HOME_CONNECTOR_HELP_MINOR), op).toBe(body);
    }

    for (const type of ['message.created', 'message.updated'] as const) {
      const event: RealtimeEvent = { type, message: asked };
      expect(eventFor(event, older)).toEqual({ type, message: { ...asked, card: plain } });
      expect(eventFor(event, HOME_CONNECTOR_HELP_MINOR)).toBe(event);
      const untouched: RealtimeEvent = { type, message: other };
      expect(eventFor(untouched, older)).toBe(untouched);
    }
  });
});

describe('reply text guards', () => {
  it('requires real words alongside a connector card and non-empty text in Home threads', () => {
    for (const bad of ['', '   ', '…', '...', 'MORE: details', 'REPLIES: Yes | No', 'Hue']) {
      expect(hasConnectorReplyWords(bad), JSON.stringify(bad)).toBe(false);
    }
    for (const good of [
      'Open Home to start.',
      'Kies de bridge in Home.',
      'Check the room in Home.\nMORE: extra detail',
    ]) {
      expect(hasConnectorReplyWords(good), JSON.stringify(good)).toBe(true);
    }

    expect(hasHomeReplyText('')).toBe(false);
    expect(hasHomeReplyText('   ')).toBe(false);
    expect(hasHomeReplyText('MORE: details')).toBe(false);
    expect(hasHomeReplyText('Open Instellingen → Integraties.')).toBe(true);
  });
});
