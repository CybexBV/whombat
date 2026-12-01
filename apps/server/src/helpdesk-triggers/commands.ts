/**
 * Signs the new tickets and customers' answers a help desk automation listens to (docs/decisions/freshworks.md): each
 * is mirrored once into `helpdesk_items` (deduplicated on the connection and its key, so a ticket read again after a
 * restart never fires twice) and only a new row gets its content-free signed event.
 */
import { ConnectionId, HelpdeskTriggerEvent, isHelpdeskProduct, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { catalogConnections, helpdeskItems } from '../db/schema/index';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { HELPDESK_NAME_MAX, HELPDESK_SUBJECT_MAX } from './items';
import { helpdeskPrincipal } from './principal';

/** Items one command signs at most: a cycle's worth. */
export const HELPDESK_ITEMS_PER_COMMIT = 20;
/** The longest customer text kept until the scan reads it. */
export const HELPDESK_EXCERPT_MAX = 2500;

export const HelpdeskNewItem = z.object({
  /** `created:<ticket>` or `reply:<conversation>`. */
  key: z.string().min(1).max(100),
  event: HelpdeskTriggerEvent,
  ticketId: z.string().regex(/^[0-9]{1,20}$/),
  subject: z.string().max(HELPDESK_SUBJECT_MAX),
  requester: z.string().max(HELPDESK_NAME_MAX),
  priority: z.number().int().nullable(),
  status: z.number().int().nullable(),
  ticketType: z.string().max(200).nullable(),
  groupId: z.string().max(40).nullable(),
  groupName: z.string().max(200).nullable(),
  excerpt: z.string().max(HELPDESK_EXCERPT_MAX),
  url: z.string().url().max(500),
  happenedAt: z.string().datetime(),
});
export type HelpdeskNewItem = z.infer<typeof HelpdeskNewItem>;

async function requireSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!helpdeskPrincipal.is(row)) throw forbidden('Only Whombat’s help desk signer notes these.');
}

export const noteHelpdeskItems = defineCommand({
  name: 'helpdesk.noted',
  schema: z.object({
    connectionId: ConnectionId,
    items: z.array(HelpdeskNewItem).max(HELPDESK_ITEMS_PER_COMMIT),
  }),
  async apply(tx, ctx, input) {
    await requireSigner(tx, ctx.actor.id);
    const [row] = await tx
      .select({ catalogId: catalogConnections.catalogId })
      .from(catalogConnections)
      .where(
        and(eq(catalogConnections.id, input.connectionId), eq(catalogConnections.burrowId, ctx.burrow.id)),
      );
    // A connection removed meanwhile, or one that is no help desk: nothing to sign.
    if (!row || !isHelpdeskProduct(row.catalogId)) return { signed: 0 };
    let signed = 0;
    for (const item of input.items) {
      const id = newId('helpdeskItem');
      const inserted = await tx
        .insert(helpdeskItems)
        .values({
          id,
          burrowId: ctx.burrow.id,
          connectionId: input.connectionId,
          key: item.key,
          event: item.event,
          product: row.catalogId,
          ticketId: item.ticketId,
          subject: item.subject,
          requester: item.requester,
          priority: item.priority,
          status: item.status,
          ticketType: item.ticketType,
          groupId: item.groupId,
          groupName: item.groupName,
          excerpt: item.excerpt,
          url: item.url,
          happenedAt: new Date(item.happenedAt),
          mirroredAt: ctx.now,
        })
        .onConflictDoNothing()
        .returning({ id: helpdeskItems.id });
      if (!inserted.length) continue;
      // Content-free: no subject, name or text of the customer's enters the signed log.
      await ctx.emit({
        type: `helpdesk.${item.event}`,
        kind: 'System',
        text: null,
        where: null,
        payload: { rowId: id, connectionId: input.connectionId, ticketId: item.ticketId },
      });
      signed++;
    }
    const services = ctx.services;
    if (signed) ctx.after(async () => services.automations.nudge());
    return { signed };
  },
});

export const HELPDESK_COMMANDS = [noteHelpdeskItems];
