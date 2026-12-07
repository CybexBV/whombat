/**
 * `notifications_status` (docs/decisions/notifications.md): the person's notification setup, read for their assistant
 * in their own turn only. It reads what the box keeps already: their enrolled devices and push devices, their
 * notification preferences, the chats and channels they set to other than usual, what their devices show now (kept in
 * memory, `PresenceTracker`) and the email choices. Shaped in `./status.ts`.
 */
import {
  type ConversationKind,
  defaultNotifyLevel,
  type NotificationChatChoice,
  type NotificationsStatusOutput,
  type NotifyLevel,
  notificationPreferencesOf,
  type Preferences,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import {
  accounts,
  applianceEndpoints,
  burrows,
  channelNotify,
  conversations,
  devices,
} from '../db/schema/index';
import { PUSH_HOLD_ACTIVE_MS, zoneOf } from '../domain/notify';
import { thePerson } from '../domain/the-person';
import { notificationCapabilities } from '../mail/digest';
import { linkEmailOf } from '../managed/link/mail';
import { linkOf } from '../managed/link/service';
import type { ToolContext } from '../mcp/tools';
import { presenceFor } from '../realtime/presence-tracker';
import { askedByMember } from '../runtime/asker';
import { ownTurn } from '../vault/self-serve';
import { NOTIFICATION_CHATS_MAX, NOTIFICATIONS_STATUS_TEXT, notificationsAnswer } from './status';

type Conversation = Pick<typeof conversations.$inferSelect, 'id' | 'kind' | 'title' | 'chatTitle' | 'notify'>;

const CHAT_KIND: Record<ConversationKind, NotificationChatChoice['kind']> = {
  dm: 'chat',
  channel: 'channel',
  branch: 'room',
};

/** A chat or channel as the person knows it: `#general`, a task chat's title, else its own. */
function chatName(c: Pick<Conversation, 'kind' | 'title' | 'chatTitle'>): string {
  if (c.kind === 'channel') return `#${c.title}`;
  return c.chatTitle?.trim() || c.title;
}

const conversationColumns = {
  id: conversations.id,
  kind: conversations.kind,
  title: conversations.title,
  chatTitle: conversations.chatTitle,
  notify: conversations.notify,
};

/**
 * The chats and channels whose level the person set to other than usual: their own choice on a channel
 * (`channel_notify`), else the level kept on the conversation, which is theirs on their own chats and the owner's
 * everywhere else.
 */
async function chatChoices(
  ctx: ToolContext,
  personId: string,
  isOwner: boolean,
): Promise<NotificationChatChoice[]> {
  const db = ctx.services.db;
  const [kept, own] = await Promise.all([
    db
      .select({ ...conversationColumns, dmPersonId: conversations.dmPersonId })
      .from(conversations)
      .where(
        and(
          eq(conversations.burrowId, ctx.burrowId),
          isNotNull(conversations.notify),
          isNull(conversations.chatArchivedAt),
        ),
      ),
    db
      .select({ ...conversationColumns, level: channelNotify.notify })
      .from(channelNotify)
      .innerJoin(conversations, eq(conversations.id, channelNotify.conversationId))
      .where(
        and(
          eq(channelNotify.principalId, personId),
          eq(conversations.burrowId, ctx.burrowId),
          isNull(conversations.chatArchivedAt),
        ),
      ),
  ]);
  const levels = new Map<string, { c: Conversation; level: NotifyLevel }>();
  for (const c of kept) {
    // A chat's level is its person's; any other conversation's is the owner's.
    const theirs = c.kind === 'dm' ? c.dmPersonId === personId : isOwner;
    if (c.notify && theirs) levels.set(c.id, { c, level: c.notify });
  }
  for (const r of own) levels.set(r.id, { c: r, level: r.level });
  return [...levels.values()]
    .filter(({ c, level }) => level !== defaultNotifyLevel(c.kind))
    .map(({ c, level }) => ({
      name: chatName(c),
      kind: CHAT_KIND[c.kind],
      level,
      usual: defaultNotifyLevel(c.kind),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, NOTIFICATION_CHATS_MAX);
}

/** What the person's devices show now, named. */
async function onScreen(ctx: ToolContext, personId: string) {
  const views = presenceFor(ctx.services).viewsOf(personId);
  if (!views.length) return [];
  const rows = await ctx.services.db
    .select(conversationColumns)
    .from(conversations)
    .where(
      inArray(
        conversations.id,
        views.map((v) => v.conversationId),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return views.flatMap((v) => {
    const c = byId.get(v.conversationId);
    return c ? [{ where: chatName(c), thread: v.threadRootId !== null }] : [];
  });
}

export async function notificationsStatusTool(ctx: ToolContext): Promise<NotificationsStatusOutput> {
  const { services } = ctx;
  const db = services.db;
  // Only the owner's own turn, outside a channel: a member's turn runs as the owner, and this names the owner's chats
  // and channels, which nobody else in a channel should read.
  const turn = (await askedByMember(db, ctx.dispatch)) ? null : await ownTurn(db, ctx);
  const accountId = turn?.person.accountId;
  if (!turn || !accountId || turn.conversation.kind === 'channel')
    return { status: 'not_here', message: NOTIFICATIONS_STATUS_TEXT.notHere };
  const personId = turn.person.id;
  const [[account], [burrow], owner, endpoints, ownDevices, screens] = await Promise.all([
    db.select({ preferences: accounts.preferences }).from(accounts).where(eq(accounts.id, accountId)),
    db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, ctx.burrowId)),
    thePerson(db, ctx.burrowId),
    db
      .select({
        label: applianceEndpoints.label,
        platform: applianceEndpoints.platform,
        createdAt: applianceEndpoints.createdAt,
        lastSeenAt: applianceEndpoints.lastSeenAt,
        pushHandle: applianceEndpoints.pushHandle,
        pushToken: applianceEndpoints.pushToken,
        pushTokenHandle: applianceEndpoints.pushTokenHandle,
      })
      .from(applianceEndpoints)
      .where(
        and(
          eq(applianceEndpoints.accountId, accountId),
          isNull(applianceEndpoints.revokedAt),
          // A screen is nobody's phone: it never gets a push.
          ne(applianceEndpoints.enrolledVia, 'display'),
        ),
      ),
    db
      .select({
        name: devices.name,
        platform: devices.platform,
        provider: devices.provider,
        createdAt: devices.createdAt,
        lastSeenAt: devices.lastSeenAt,
      })
      .from(devices)
      .where(eq(devices.accountId, accountId)),
    onScreen(ctx, personId),
  ]);
  const preferences = (account?.preferences ?? null) as Preferences | null;
  const chats = await chatChoices(ctx, personId, owner?.id === personId);
  return notificationsAnswer({
    now: services.clock(),
    timeZone: zoneOf(preferences?.timeZone, burrow?.timeZone),
    prefs: notificationPreferencesOf(preferences ?? {}),
    endpoints: endpoints.map((e) => ({
      label: e.label,
      platform: e.platform,
      createdAt: e.createdAt,
      lastSeenAt: e.lastSeenAt,
      accountPush: e.pushHandle !== null,
      boxToken: e.pushToken !== null,
      boxPush: e.pushTokenHandle !== null,
    })),
    devices: ownDevices,
    chats,
    onScreen: screens,
    olderAppOpen: presenceFor(services).activeWithin(personId, PUSH_HOLD_ACTIVE_MS),
    // Phones get pushes through Link while it is on or in its grace days; after that only security ones.
    linkOn: linkOf(services)?.active() ?? false,
    email: {
      available: notificationCapabilities(services).emailNotifications,
      link: linkEmailOf(services)?.choices() ?? null,
    },
  });
}
