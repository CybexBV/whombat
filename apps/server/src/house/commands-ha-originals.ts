/**
 * Commit-pipeline commands for Home Assistant's own copies of brought-over automations, as Whombat follows them live
 * (`ha-automations-originals-watch.ts`):
 * - `house.haAutomations.original_seen`: an original was seen on or off; the record follows, as a fresh read would.
 * - `house.haAutomations.original_back_on`: Home Assistant turned one back on while Whombat's copy runs. Either Whombat
 *   switched it off there again, or both run now (a person turned it on there, it keeps coming back, or Home Assistant
 *   couldn't be asked). The record says so, and the automation tells its owner in its room, at most once a day for
 *   each of the two.
 */
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { automations, houseHaAutomationImports } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { thePerson } from '../domain/the-person';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { liveDefinitionOf, noticeRoom } from './automations-commands';
import { HouseHaWhombatIdInput } from './commands-ha-automations';
import {
  noticeDay,
  noticeKey,
  type RunsTwiceWhy,
  recordAfterSeen,
  type SwitchBackWhy,
} from './ha-automations-originals';

async function lockedRecord(tx: Tx, burrowId: string, whombatId: string) {
  const [row] = await tx
    .select()
    .from(houseHaAutomationImports)
    .where(and(eq(houseHaAutomationImports.id, whombatId), eq(houseHaAutomationImports.burrowId, burrowId)))
    .for('update');
  return row?.itemKind === 'automation' ? row : null;
}

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  if (!smartHomePrincipal.is(await loadPrincipalRow(tx, actorId)))
    throw forbidden('Only Whombat’s smart home signer follows Home Assistant’s automations.');
}

/** An original was seen on or off: the record follows it, as a fresh read of Home Assistant would. */
export const houseHaOriginalSeen = defineCommand({
  name: 'house.haAutomations.original_seen',
  schema: z.object({ whombatId: HouseHaWhombatIdInput, on: z.boolean() }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const row = await lockedRecord(tx, ctx.burrow.id, input.whombatId);
    if (!row) return { changed: false };
    const update = recordAfterSeen(row, input.on, ctx.now);
    if (!update) return { changed: false };
    await tx
      .update(houseHaAutomationImports)
      .set({ ...update, updatedAt: ctx.now })
      .where(eq(houseHaAutomationImports.id, row.id));
    await ctx.emit({
      type: 'house.ha_automation_original_seen',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId: row.houseId, whombatId: row.id, haEntityId: row.haEntityId, on: input.on },
    });
    return { changed: true };
  },
});

const NOTICE: Record<SwitchBackWhy | RunsTwiceWhy, ServerMessageKey> = {
  restart: 'automations.house.haBackOn.restart',
  itself: 'automations.house.haBackOn.itself',
  person: 'automations.house.haBackOn.person',
  keeps_coming_back: 'automations.house.haBackOn.keepsComingBack',
  unreachable: 'automations.house.haBackOn.couldNot',
  refused: 'automations.house.haBackOn.couldNot',
};

/**
 * Home Assistant turned an original back on while Whombat's copy is on. `switched_back`: Whombat switched it off there
 * again. `runs_twice`: it stays on, so both run. Committed as the brought-over automation, which says so in its room;
 * when its copy was turned off meanwhile, only the record changes.
 */
export const houseHaOriginalBackOn = defineCommand({
  name: 'house.haAutomations.original_back_on',
  schema: z.discriminatedUnion('outcome', [
    z.object({
      whombatId: HouseHaWhombatIdInput,
      outcome: z.literal('switched_back'),
      why: z.enum(['restart', 'itself']),
    }),
    z.object({
      whombatId: HouseHaWhombatIdInput,
      outcome: z.literal('runs_twice'),
      why: z.enum(['person', 'keeps_coming_back', 'unreachable', 'refused']),
    }),
  ]),
  async apply(tx, ctx, input) {
    const row = await lockedRecord(tx, ctx.burrow.id, input.whombatId);
    const [auto] = await tx
      .select({
        name: automations.name,
        principalId: automations.principalId,
        deletedAt: automations.deletedAt,
      })
      .from(automations)
      .where(and(eq(automations.id, input.whombatId), eq(automations.burrowId, ctx.burrow.id)));
    if (auto?.principalId !== ctx.actor.id) throw forbidden('Only the automation says this.');
    if (!row) return { told: false };

    const switchedBack = input.outcome === 'switched_back';
    const update = switchedBack
      ? { haEnabledLastSeen: false, haSwitchedOffAt: ctx.now, bothOnSince: null }
      : recordAfterSeen(row, true, ctx.now);
    if (update) {
      await tx
        .update(houseHaAutomationImports)
        .set({ ...update, updatedAt: ctx.now })
        .where(eq(houseHaAutomationImports.id, row.id));
    }
    const name = auto.name || row.name;
    await ctx.emit({
      type: switchedBack ? 'house.ha_automation_switched_back' : 'house.ha_automation_runs_twice',
      kind: 'System',
      text: switchedBack
        ? `Switched “${name}” off in Home Assistant again: Home Assistant turned it back on`
        : `“${name}” is on in Home Assistant again, beside Whombat’s`,
      where: 'House',
      payload: { houseId: row.houseId, whombatId: row.id, haEntityId: row.haEntityId, why: input.why },
    });
    // Its copy was turned off meanwhile: nothing runs twice, and the page shows what runs it.
    if (!row.enabled || auto.deletedAt) return { told: false };

    const definition = await liveDefinitionOf(tx, row.id);
    const conv = await noticeRoom(tx, ctx.burrow.id, definition?.conversationId ?? null);
    if (!conv) return { told: false };
    const locale = await burrowLocale(ctx.services, ctx.burrow.id);
    let text = tServer(locale, NOTICE[input.why], { name });
    // Home Assistant turns one with `initial_state: true` on at every restart; the translator named that change.
    if (input.why === 'restart' && row.changes.some((c) => c.code === 'ha_turns_it_back_on'))
      text = `${text} ${tServer(locale, 'automations.house.haBackOn.restartHint')}`;
    const owner = await thePerson(tx, ctx.burrow.id);
    const day = noticeDay(ctx.now, ctx.burrow.timeZone ?? null);
    const posted = await postMessage(ctx, {
      conversation: conv,
      text,
      // The same kind of notice about the same automation on the same day is the first one again.
      clientId: noticeKey(switchedBack ? 'switched_back' : 'runs_twice', row.id, day),
      // Both running needs the owner. One switched off again is only news, read in Chat without an Inbox row or a
      // push: a restart can bring many back at once.
      mentions: !switchedBack && owner ? [owner.id] : [],
      notifyDmPerson: !switchedBack,
      dispatch: false,
    });
    return { told: true, messageId: posted.id };
  },
});

export const HOUSE_HA_ORIGINAL_COMMANDS = [houseHaOriginalSeen, houseHaOriginalBackOn];
