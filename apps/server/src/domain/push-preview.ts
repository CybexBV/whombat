/**
 * What a notification's push says (docs/decisions/notifications.md NT-14…NT-15; contracts CT-286): the title and
 * the start of the text, as two plain lines the phone shows. Pure — `notify()` builds one per inbox row, unless the
 * recipient turned “Show message text in notifications” off; then the phone (and the self-hosted transports) show
 * the generic text for the kind.
 *
 * Every line passes `PushPreview` (`PUSH_PREVIEW_TITLE_RE` / `PUSH_PREVIEW_BODY_RE`): one line, no control, format
 * or surrogate code points, no separator but U+0020, at most 80 / 160 code points. The lines are made the way Whombat
 * Home makes its own (`@whombat/box-link/push`); what they say is Whombat's.
 */
import { GENERIC_PUSH_TITLE, previewBody, previewTitle } from '@whombat/box-link/push';
import type { PushKind, PushPreview } from '@whombat/control-contracts/device';
import type { PushPayload } from '@whombat/core';
import { isEnglish, type ServerMessageKey, tServer } from '../i18n/catalog';

// The lines' cleaning, and “Whombat” as the title when there is nothing else to say (previews off, or a title that
// cleaned to nothing).
export { GENERIC_PUSH_TITLE, previewBody, previewLine, previewTitle } from '@whombat/box-link/push';

/**
 * The phone's generic line per control `PushKind` (the app's `PUSH_TEXT`, `LiveNotifications.GENERIC_TEXT`): what a
 * push says without a preview. The self-hosted transports use the same words.
 */
export const GENERIC_PUSH_TEXT: Record<PushKind, string> = {
  message: 'An agent has an update for you',
  mention: 'Someone mentioned you',
  approval: 'Something is waiting for your approval',
  run: 'A run has news',
  update: 'Your Whombat has an update',
  backup: 'Your Whombat’s backups need a look',
  security: 'A security change on your Whombat',
  generic: 'Whombat needs you',
};

/** docs/local-ipc.md: the notification kinds as control's generic `PushKind`. */
export function pushKind(kind: PushPayload['kind']): PushKind {
  switch (kind) {
    case 'needs_you':
    case 'approval_updated':
      return 'approval';
    case 'mention':
      return 'mention';
    // A reply in a thread you're in is a message, not a mention (essentials-people.md EP-13).
    case 'agent_update':
    case 'direct':
    case 'reply':
    case 'message':
      return 'message';
    case 'run_progress':
      return 'run';
  }
}

/** The generic line for a notification kind (previews off), in the recipient's language. */
export function genericPushText(kind: PushPayload['kind'], locale?: string | null): string {
  const generic = pushKind(kind);
  if (isEnglish(locale)) return GENERIC_PUSH_TEXT[generic];
  return tServer(locale, `managed.push.generic.${generic}` as ServerMessageKey);
}

/** The notification kinds an inbox row has. */
export type NotificationPushKind = 'needs_you' | 'mention' | 'agent_update' | 'direct' | 'reply' | 'message';

/**
 * Who and where, before sanitizing: “Dusty mentioned you in #general”, “Dusty replied in #general”, “Dusty ·
 * #general” (an agent's update or someone's new message), an agent in its DM just “Dusty”, “Needs you · #general”.
 */
export function notificationPushTitle(
  kind: NotificationPushKind,
  actor: string,
  where: string,
  locale?: string | null,
  direct = false,
): string {
  // An agent's DM has no place name of its own: the reader's language names it (“Direct”).
  const place = direct ? tServer(locale, 'managed.push.direct') : where;
  switch (kind) {
    case 'needs_you':
      return tServer(locale, 'managed.push.needsYou', { where: place });
    case 'mention':
      return tServer(locale, 'managed.push.mention', { actor, where: place });
    case 'reply':
      return tServer(locale, 'managed.push.reply', { actor, where: place });
    case 'direct':
    case 'message':
      return `${actor} · ${place}`;
    case 'agent_update':
      return direct ? actor : `${actor} · ${place}`;
  }
}

/** A notification's preview: its title and the start of its text, both valid `PushPreview` lines. */
export function buildPushPreview(input: {
  kind: NotificationPushKind;
  actor: string;
  where: string;
  /** The agent's own DM with the person (the draft says so; never read from the stored words). */
  direct?: boolean;
  text: string;
  locale?: string | null;
}): PushPreview {
  return {
    title: previewTitle(
      notificationPushTitle(
        input.kind,
        input.actor.trim() || GENERIC_PUSH_TITLE,
        input.where,
        input.locale,
        input.direct === true,
      ),
    ),
    body: previewBody(input.text),
  };
}

/**
 * Message Markdown with every fenced code block (```…``` or ~~~…~~~, an unclosed one to the end) as “(code)”: a
 * preview never shows code.
 */
export function withoutCodeBlocks(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      // A backtick fence's info string has no backtick (CommonMark).
      if (open?.[1] && !(open[1].startsWith('`') && line.slice(open[0].length).includes('`'))) {
        fence = open[1];
        out.push('(code)');
        continue;
      }
      out.push(line);
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close?.[1] && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
  }
  return out.join('\n');
}

/** One notification per conversation thread on the phone (NT-15): a channel's main timeline is `main`. */
export function threadPushGroup(conversationId: string, threadRootId: string | null): string {
  return `thread:${conversationId}:${threadRootId ?? 'main'}`;
}

/** One notification per approval on the phone (NT-15); a decided approval's is cleared (NT-16). */
export function approvalPushGroup(approvalId: string): string {
  return `approval:${approvalId}`;
}
