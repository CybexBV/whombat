/**
 * The inbox as the clients read it (web-efficiency.md WE-11; the mobile inbox's AP-704 rule): a mention or a reply
 * leaves the inbox once read; NEEDS YOU and the agent's updates stay, read or not. Pure.
 */
import type { NotificationKind } from '@whombat/core';

/** Rows that leave the inbox once read: the viewer has seen where they happened. */
export const INBOX_GONE_WHEN_READ: ReadonlySet<NotificationKind> = new Set(['mention', 'reply']);
