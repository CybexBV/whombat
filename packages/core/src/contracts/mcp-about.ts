/**
 * Whombat about itself, for its own assistant: what is new in the release this box runs (`whombat_whats_new`, from the
 * What’s new list built into the release) and how the person's notifications are set up (`notifications_status`), so
 * it can answer “what changed lately?” and “why didn't I get a notification?”. Spread into `MCP_TOOLS` (`./mcp`);
 * both only read, no key.
 */
import { z } from 'zod';
import { NotifyLevel } from '../domain/conversation.js';
import { EmailNotifications } from '../domain/notify.js';
import type { McpTool } from './mcp.js';

/** Days of What’s new without `days`. */
export const WHATS_NEW_DAYS_DEFAULT = 30;
export const WHATS_NEW_DAYS_MAX = 365;
/** Points in one answer, newest first; the rest are left out (`cut`). */
export const WHATS_NEW_POINTS_MAX = 60;
/** Characters of one point; a longer one ends in “…”. */
export const WHATS_NEW_POINT_MAX = 400;

export const WhombatWhatsNewInput = z.object({
  query: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .optional()
    .describe('Only points with all these words (“push”, “finance bank”), searched in the whole list'),
  days: z
    .number()
    .int()
    .min(1)
    .max(WHATS_NEW_DAYS_MAX)
    .optional()
    .describe(
      `How many days back without query: 1 to ${WHATS_NEW_DAYS_MAX} (default ${WHATS_NEW_DAYS_DEFAULT})`,
    ),
});
export type WhombatWhatsNewInput = z.input<typeof WhombatWhatsNewInput>;

export const WhatsNewDay = z.object({
  /** The day as the list writes it (“7 December 2026”). */
  day: z.string(),
  points: z.array(z.string()),
});
export type WhatsNewDay = z.infer<typeof WhatsNewDay>;

export const WhombatWhatsNewOutput = z.object({
  /** Whombat's version on this box (“0.350.1”). */
  version: z.string().optional(),
  /** The release this box runs (`whombat-20261207.3`), when it is a release; never needed in a reply. */
  release: z.string().optional(),
  /** Newest first. */
  days: z.array(WhatsNewDay),
  /** More points matched than the answer holds: narrow with query or fewer days. */
  cut: z.boolean().optional(),
  /** For you, when there is nothing or something to know. */
  note: z.string().optional(),
});
export type WhombatWhatsNewOutput = z.infer<typeof WhombatWhatsNewOutput>;

export const NotificationsStatusInput = z.object({});

/** One of the person's devices and whether Whombat can push to it. */
export const NotificationDevice = z.object({
  name: z.string(),
  /** What it is, in words (“Android app”, “web browser”). */
  platform: z.string(),
  /** Whether pushes can reach it. */
  pushes: z.boolean(),
  /** How a push reaches it, in words (“Whombat Link”, “Apple”), or why none does. */
  via: z.string(),
  /** Local time with its offset. */
  added: z.string(),
  lastSeen: z.string().optional(),
});
export type NotificationDevice = z.infer<typeof NotificationDevice>;

/** A chat or channel whose notification choice the person changed from its usual one. */
export const NotificationChatChoice = z.object({
  name: z.string(),
  kind: z.enum(['chat', 'channel', 'room']),
  /** all = every message, mentions = mentions and replies in threads they are in, none = only what needs them. */
  level: NotifyLevel,
  usual: NotifyLevel,
});
export type NotificationChatChoice = z.infer<typeof NotificationChatChoice>;

export const NotificationsStatusOutput = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    devices: z.array(NotificationDevice),
    /** What holds pushes back right now (the Inbox still fills). */
    heldNow: z.object({
      /** Do not disturb is on until then. */
      doNotDisturbUntil: z.string().optional(),
      /** Inside their quiet hours now. */
      quietHours: z.boolean(),
      /** Their quiet hours, when on: from, to, the days. */
      quietHoursSet: z.object({ from: z.string(), to: z.string(), days: z.array(z.string()) }).optional(),
      /**
       * What their devices show now: a message's push waits while one of their devices shows its chat or thread.
       */
      onScreen: z.array(z.object({ where: z.string(), thread: z.boolean() })),
      /** An older app that doesn't say what it shows was used in the last minute: pushes wait (needs-you never). */
      olderAppOpen: z.boolean(),
    }),
    /** Whether a push shows who wrote and the start of the text (else generic words). */
    previews: z.boolean(),
    /** Whether replies in threads they are in notify at level mentions. */
    threadReplies: z.boolean(),
    chats: z.array(NotificationChatChoice),
    email: z.object({
      /** Whether this Whombat can send email at all (its own mail server, or Whombat Link's email turned on). */
      available: z.boolean(),
      /** How often an email about what stayed unread goes out. */
      digest: EmailNotifications,
      /** Whombat Link's two email choices, when this box has them. */
      link: z.object({ offlineWarning: z.boolean(), notifications: z.boolean() }).optional(),
    }),
    note: z.string(),
  }),
  /** Not a turn for the person. */
  z.object({ status: z.literal('not_here'), message: z.string() }),
]);
export type NotificationsStatusOutput = z.infer<typeof NotificationsStatusOutput>;

export const ABOUT_MCP_TOOLS = {
  whombat_whats_new: {
    name: 'whombat_whats_new',
    title: 'What’s new in Whombat',
    description:
      'What changed in Whombat lately, from the What’s new list of the release this Whombat runs, newest day first. Use it when the person asks what is new, whether something was added or fixed, or why something works differently now; query searches the whole list.',
    input: WhombatWhatsNewInput,
    output: WhombatWhatsNewOutput,
    requiredKey: null,
    readOnly: true,
  } satisfies McpTool<typeof WhombatWhatsNewInput, typeof WhombatWhatsNewOutput>,
  notifications_status: {
    name: 'notifications_status',
    title: 'How the person’s notifications are set up',
    description:
      'The person’s notification setup: their devices and whether pushes reach them, what holds pushes back right now (Do not disturb, quiet hours, the chat open on another device), previews, chats and channels set to other than usual, and email. Use it when they ask why they didn’t get a notification or how to get fewer or more.',
    input: NotificationsStatusInput,
    output: NotificationsStatusOutput,
    requiredKey: null,
    readOnly: true,
    personal: true,
  } satisfies McpTool<typeof NotificationsStatusInput, typeof NotificationsStatusOutput> & { personal: true },
} as const;
