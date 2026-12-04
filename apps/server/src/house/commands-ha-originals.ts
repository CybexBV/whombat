/**
 * Commit-pipeline commands for Home Assistant's own copies of brought-over automations, as Whombat follows them live
 * (`ha-automations-originals-watch.ts`):
 * - `house.haAutomations.original_seen`: an original was seen on or off; the record follows, as a fresh read would.
 * - `house.haAutomations.originals_back_on`: what one look at a Home Assistant found turned back on while Whombat's
 *   copies run. Whombat switched them off there again, or both run now (a person turned it on there, nobody can tell
 *   who did, it keeps coming back, or Home Assistant couldn't be asked). The records say so, and the assistant tells
 *   the owner in their Chat: one message for each kind, naming each automation at most once a day in each.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { automations, events, houseHaAutomationImports } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { personalDmId } from '../domain/personal-dm';
import { thePerson } from '../domain/the-person';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { forbidden } from '../lib/errors';
import { loadAgentRow, loadPrincipalRow } from '../read/principals';
import { noticeRoom } from './automations-commands';
import { HouseHaWhombatIdInput } from './commands-ha-automations';
import {
  namesToShow,
  noticeDay,
  type OriginalNoticeKind,
  type RunsTwiceWhy,
  recordAfterSeen,
  type SwitchBackWhy,
  stillToTell,
} from './ha-automations-originals';

type ImportRow = typeof houseHaAutomationImports.$inferSelect;

const SWITCHED_BACK = 'house.ha_automation_switched_back';
const RUNS_TWICE = 'house.ha_automation_runs_twice';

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

const BackOnItem = z.discriminatedUnion('outcome', [
  z.object({
    whombatId: HouseHaWhombatIdInput,
    outcome: z.literal('switched_back'),
    why: z.enum(['restart', 'itself']),
  }),
  z.object({
    whombatId: HouseHaWhombatIdInput,
    outcome: z.literal('runs_twice'),
    why: z.enum(['person', 'keeps_coming_back', 'unreachable', 'refused', 'unknown']),
  }),
]);
type BackOnItem = z.infer<typeof BackOnItem>;

/** One automation the owner may be told about. */
interface Told {
  whombatId: string;
  principalId: string;
  name: string;
  why: SwitchBackWhy | RunsTwiceWhy;
  /** Home Assistant turns it on at every start (`initial_state: true`): the translator named that change. */
  turnsBackOn: boolean;
}

const ONE: Record<OriginalNoticeKind, (why: Told['why']) => ServerMessageKey> = {
  switched_back: (why) =>
    why === 'restart' ? 'automations.house.haBackOn.restart' : 'automations.house.haBackOn.itself',
  nothing_runs: () => 'automations.house.haBackOn.nothingRuns',
  runs_twice: (why) =>
    why === 'person'
      ? 'automations.house.haBackOn.person'
      : why === 'keeps_coming_back'
        ? 'automations.house.haBackOn.keepsComingBack'
        : why === 'unknown'
          ? 'automations.house.haBackOn.unknown'
          : 'automations.house.haBackOn.couldNot',
};

function manyKey(kind: OriginalNoticeKind, told: readonly Told[]): ServerMessageKey {
  const all = (...whys: Told['why'][]) => told.every((t) => whys.includes(t.why));
  if (kind === 'switched_back')
    return all('restart')
      ? 'automations.house.haBackOn.restartMany'
      : 'automations.house.haBackOn.itselfMany';
  if (kind === 'nothing_runs') return 'automations.house.haBackOn.nothingRunsMany';
  if (all('person')) return 'automations.house.haBackOn.personMany';
  if (all('unreachable', 'refused')) return 'automations.house.haBackOn.couldNotMany';
  return 'automations.house.haBackOn.twiceMany';
}

/** “A”, “B” and “C”; past five, “A”, “B”, “C”, “D”, “E” and 13 more: one style for both, no comma before “and”. */
function nameList(locale: string, names: readonly string[]): string {
  const sorted = [...names].sort((a, b) => a.localeCompare(b, locale, { numeric: true }));
  const { shown, more } = namesToShow(sorted.map((n) => `“${n}”`));
  if (more > 0)
    return tServer(locale, 'automations.house.haBackOn.andMore', { names: shown.join(', '), count: more });
  const lastName = shown.at(-1) ?? '';
  if (shown.length < 2) return lastName;
  return tServer(locale, 'automations.house.haBackOn.andLast', {
    names: shown.slice(0, -1).join(', '),
    last: lastName,
  });
}

/** What the assistant says about one kind: the automation by name when it is one, else how many and which. */
export function originalsNoticeText(locale: string, kind: OriginalNoticeKind, told: readonly Told[]): string {
  const [first] = told;
  let text =
    told.length === 1 && first
      ? tServer(locale, ONE[kind](first.why), { name: first.name })
      : tServer(locale, manyKey(kind, told), {
          count: told.length,
          names: nameList(
            locale,
            told.map((t) => t.name),
          ),
        });
  if (kind === 'switched_back' && told.some((t) => t.turnsBackOn))
    text = `${text} ${tServer(locale, 'automations.house.haBackOn.restartHint')}`;
  return text;
}

/** The message's own client id: the same check posted twice (two server processes) is one message. */
function noticeClientId(
  kind: OriginalNoticeKind,
  sourceId: string,
  day: string,
  told: readonly Told[],
): string {
  const ids = told.map((t) => t.whombatId).sort();
  const hash = createHash('sha256')
    .update(`${sourceId}|${ids.join(',')}`)
    .digest('hex')
    .slice(0, 16);
  return `ha-back-on:${kind}:${day}:${hash}`;
}

/** `kind:whombatId` for each automation of this source named today in a notice of that kind. */
async function toldToday(tx: Tx, burrowId: string, sourceId: string, day: string, principalIds: string[]) {
  if (principalIds.length === 0) return new Set<string>();
  const rows = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.burrowId, burrowId),
        inArray(events.aboutId, principalIds),
        inArray(events.type, [SWITCHED_BACK, RUNS_TWICE]),
        sql`${events.payload}->>'toldOn' = ${day}`,
        sql`${events.payload}->>'sourceId' = ${sourceId}`,
      ),
    );
  return new Set(rows.map((r) => `${String(r.payload.told)}:${String(r.payload.whombatId)}`));
}

function eventText(kind: OriginalNoticeKind | 'switched_back' | 'runs_twice', name: string): string {
  if (kind === 'nothing_runs')
    return `Switched “${name}” off in Home Assistant again as Whombat’s copy was turned off: nothing runs it now`;
  return kind === 'switched_back'
    ? `Switched “${name}” off in Home Assistant again: Home Assistant turned it back on`
    : `“${name}” is on in Home Assistant again, beside Whombat’s`;
}

/**
 * What one look at a Home Assistant found turned back on while Whombat's copies run. `switched_back`: Whombat switched
 * it off there again. `runs_twice`: it stays on, so both run. Committed as the assistant, who says so in the owner's
 * Chat. One whose copy was turned off meanwhile changes only its record, except one Whombat switched off just then:
 * nothing runs that one now, and the owner hears that instead.
 */
export const houseHaOriginalsBackOn = defineCommand({
  name: 'house.haAutomations.originals_back_on',
  schema: z.object({ sourceId: z.string().min(1).max(64), items: z.array(BackOnItem).min(1).max(500) }),
  async apply(tx, ctx, input) {
    const agent = await loadAgentRow(tx, ctx.burrow.id);
    if (agent?.id !== ctx.actor.id) throw forbidden('Only the assistant says this.');
    const day = noticeDay(ctx.now, ctx.burrow.timeZone ?? null);
    const found: { item: BackOnItem; row: ImportRow; kind: OriginalNoticeKind | null; told: Told | null }[] =
      [];
    for (const item of input.items) {
      const row = await lockedRecord(tx, ctx.burrow.id, item.whombatId);
      if (!row || row.sourceId !== input.sourceId) continue;
      const [auto] = await tx
        .select({
          name: automations.name,
          principalId: automations.principalId,
          deletedAt: automations.deletedAt,
        })
        .from(automations)
        .where(and(eq(automations.id, row.id), eq(automations.burrowId, ctx.burrow.id)));
      const switchedBack = item.outcome === 'switched_back';
      const update = switchedBack
        ? { haEnabledLastSeen: false, haSwitchedOffAt: ctx.now, bothOnSince: null }
        : recordAfterSeen(row, true, ctx.now);
      if (update) {
        await tx
          .update(houseHaAutomationImports)
          .set({ ...update, updatedAt: ctx.now })
          .where(eq(houseHaAutomationImports.id, row.id));
      }
      // Its copy was turned off meanwhile: after a switch-off nothing runs it, and one left on doesn't run twice.
      const kind: OriginalNoticeKind | null =
        !auto || auto.deletedAt
          ? null
          : switchedBack
            ? row.enabled
              ? 'switched_back'
              : 'nothing_runs'
            : row.enabled
              ? 'runs_twice'
              : null;
      const told: Told | null =
        auto && kind
          ? {
              whombatId: row.id,
              principalId: auto.principalId,
              name: auto.name || row.name,
              why: item.why,
              turnsBackOn: row.changes.some((c) => c.code === 'ha_turns_it_back_on'),
            }
          : null;
      found.push({ item, row, kind, told });
    }

    const owner = await thePerson(tx, ctx.burrow.id);
    const conv = await noticeRoom(
      tx,
      ctx.burrow.id,
      owner ? await personalDmId(tx, agent.id, owner.id) : null,
    );
    const already = await toldToday(
      tx,
      ctx.burrow.id,
      input.sourceId,
      day,
      found.flatMap((f) => (f.told ? [f.told.principalId] : [])),
    );
    const kinds: OriginalNoticeKind[] = ['switched_back', 'runs_twice', 'nothing_runs'];
    const named = new Map<OriginalNoticeKind, Told[]>(
      kinds.map((kind) => [
        kind,
        conv
          ? stillToTell(
              kind,
              found.flatMap((f) => (f.kind === kind && f.told ? [f.told] : [])),
              already,
            )
          : [],
      ]),
    );

    for (const f of found) {
      const isNamed = f.kind !== null && (named.get(f.kind) ?? []).some((t) => t.whombatId === f.row.id);
      const name = f.told?.name ?? f.row.name;
      const quiet = f.item.outcome === 'runs_twice' && f.kind === null;
      await ctx.emit({
        type: quiet
          ? 'house.ha_automation_original_seen'
          : f.item.outcome === 'switched_back'
            ? SWITCHED_BACK
            : RUNS_TWICE,
        kind: 'System',
        text: quiet ? null : eventText(f.kind ?? f.item.outcome, name),
        where: 'House',
        ...(f.told ? { aboutId: f.told.principalId } : {}),
        payload: {
          houseId: f.row.houseId,
          sourceId: input.sourceId,
          whombatId: f.row.id,
          haEntityId: f.row.haEntityId,
          ...(quiet ? { on: true } : { why: f.item.why, nothingRunsIt: f.kind === 'nothing_runs' }),
          told: isNamed ? f.kind : null,
          toldOn: isNamed ? day : null,
        },
      });
    }

    const posted: string[] = [];
    if (conv) {
      const locale = await burrowLocale(ctx.services, ctx.burrow.id);
      for (const kind of kinds) {
        const told = named.get(kind) ?? [];
        if (told.length === 0) continue;
        // Both running needs the owner: one mention, so one Inbox row and one push for the whole check. The others are
        // news, read in Chat without either: a restart can bring many back at once.
        const needsOwner = kind === 'runs_twice' && owner !== null;
        const message = await postMessage(ctx, {
          conversation: conv,
          text: originalsNoticeText(locale, kind, told),
          clientId: noticeClientId(kind, input.sourceId, day, told),
          mentions: needsOwner && owner ? [owner.id] : [],
          notifyDmPerson: needsOwner,
          dispatch: false,
        });
        posted.push(message.id);
      }
    }
    return { messageIds: posted };
  },
});

export const HOUSE_HA_ORIGINAL_COMMANDS = [houseHaOriginalSeen, houseHaOriginalsBackOn];
