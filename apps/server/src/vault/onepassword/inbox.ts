/**
 * The 1Password sync in the Inbox (docs/decisions/onepassword-sync.md): “1Password says 4 items are gone” with “Remove
 * them here too” and “Keep them here” while the guard holds removals, a card titled by what went wrong (“Whombat can’t
 * reach 1Password”, …) from the second pass in a row that can't finish, a token that can only read, and (off unless the
 * person turns it on) the limit's wait. Each is read from the stored state, follows What Whombat watches for the
 * connection (its checks), and goes by itself when the state moves on. All are the person's: the assistant doesn't use
 * this connection, so none asks it to look.
 */
import {
  type NeedsYouItem,
  ONEPASSWORD_WORDS,
  type OnePasswordRemovalAnswer,
  onePasswordGoneTitle,
  onePasswordRemovalsBody,
  onePasswordWaitingLine,
  thingHref,
  thingId,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { burrows, catalogConnections, vaultOnePasswordState } from '../../db/schema/index';
import { registerNeedsYouSource, type SourceCtx } from '../../home/registry';
import { loadPrincipalRow } from '../../read/principals';
import { quietNow } from '../../things/quiet/defaults';
import { quietBook } from '../../things/quiet/store';
import { ONEPASSWORD_CATALOG_ID } from './store';
import {
  ONEPASSWORD_FAILING_AFTER,
  ONEPASSWORD_READ_ONLY_SUBJECT,
  onePasswordFailingTitle,
  onePasswordProblemText,
} from './words';

type Row = typeof catalogConnections.$inferSelect;
type State = typeof vaultOnePasswordState.$inferSelect;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Each card's part of the sync and the line it goes by (What Whombat watches; `things.quiet`): its check, and for the
 * read-only token an item of its own under the guard's check, so each card settles and snoozes alone.
 */
const PART_LINES = {
  removals: { check: 'onepassword.paused' },
  failing: { check: 'onepassword.unreachable' },
  limit: { check: 'onepassword.limit' },
  'read-only': { check: 'onepassword.paused', subject: ONEPASSWORD_READ_ONLY_SUBJECT },
} as const satisfies Record<string, { check: string; subject?: { id: string; name: string } }>;
type Part = keyof typeof PART_LINES;

/**
 * A card's own ref: one per card, so settling, snoozing or talking about one never takes another with it. The guard's
 * question keeps the connection's ref, which its answers name the connection by in every app; nothing else in the
 * Inbox has that ref, as 1Password is none of Home's connections.
 */
function partRef(connectionId: string, part: Part): NeedsYouItem['ref'] {
  return part === 'removals'
    ? { kind: 'connection', id: connectionId }
    : { kind: 'onepassword', id: `${connectionId}:${part}` };
}

/**
 * The line a 1Password card settles, from its ref's id (`<connection>:<part>`; the guard's question is `removals`): its
 * connection, its check and the item it is about.
 */
export function onePasswordRefLine(
  id: string,
): { thing: string; notice: { check: string; subject?: string } } | null {
  const at = id.lastIndexOf(':');
  const part = id.slice(at + 1);
  if (at <= 0 || !(part in PART_LINES)) return null;
  const line: { check: string; subject?: { id: string } } = PART_LINES[part as Part];
  return {
    thing: thingId('connection', id.slice(0, at)),
    notice: { check: line.check, ...(line.subject ? { subject: line.subject.id } : {}) },
  };
}

/** What Stop watching and Settle address on a card: its line on the connection (`NeedsYouWatch`). */
function partWatch(thing: string, label: string, part: Part): NonNullable<NeedsYouItem['watch']> {
  const line: { check: string; subject?: { id: string; name: string } } = PART_LINES[part];
  return {
    thing,
    check: line.check,
    ...(line.subject ? { subject: { ...line.subject } } : {}),
    name: label.slice(0, 220),
  };
}

/** The items for one connection's state (pure). */
export function onePasswordItems(
  connection: Pick<Row, 'id' | 'label'>,
  state: Pick<
    State,
    'outcome' | 'problem' | 'readOnly' | 'removals' | 'nextTryAt' | 'checkedAt' | 'updatedAt' | 'failures'
  >,
  timeZone: string,
): NeedsYouItem[] {
  const href = thingHref('connection', connection.id);
  const thing = thingId('connection', connection.id);
  const subject = { kind: 'connection' as const, id: connection.id, name: clip(connection.label, 120) };
  const at = (state.checkedAt ?? state.updatedAt).toISOString();
  // It opens the connection's page in Whombat, not 1Password, as the other connections' cards say.
  const open = {
    id: 'open',
    label: 'Open it',
    style: 'primary' as const,
    kind: 'open' as const,
    href,
  };
  const items: NeedsYouItem[] = [];
  const removals = state.removals;
  if (state.outcome === 'paused' && removals) {
    const answer = (a: OnePasswordRemovalAnswer) => ({ answer: a, token: removals.token });
    items.push({
      id: `onepassword:${connection.id}:removals`,
      ref: partRef(connection.id, 'removals'),
      kind: 'connection',
      severity: 'warn',
      nature: 'you',
      title: onePasswordGoneTitle(removals.entries.length),
      body: clip(onePasswordRemovalsBody(removals.entries.map((e) => e.name)), 600),
      at: removals.since,
      subject,
      href,
      actions: [
        {
          id: 'remove',
          label: ONEPASSWORD_WORDS.removeHere,
          // Neither is the recommended one, and removing can't be undone: both alike, as on the page.
          style: 'secondary',
          kind: 'onepassword_removals',
          removals: answer('remove'),
        },
        {
          id: 'keep',
          label: ONEPASSWORD_WORDS.keepHere,
          style: 'secondary',
          kind: 'onepassword_removals',
          removals: answer('keep'),
        },
      ],
      watch: partWatch(thing, connection.label, 'removals'),
    });
  }
  // A single pass that couldn't finish is usually a blip: the card waits for the second in a row. Only the person can
  // mend it (a token, a vault, the network), so it opens the connection and asks the assistant nothing.
  if (state.outcome === 'failing' && state.failures >= ONEPASSWORD_FAILING_AFTER)
    items.push({
      id: `onepassword:${connection.id}:failing`,
      ref: partRef(connection.id, 'failing'),
      kind: 'connection',
      severity: 'bad',
      nature: 'you',
      title: onePasswordFailingTitle(state.problem),
      body: clip(onePasswordProblemText(state.problem), 600),
      at,
      subject,
      href,
      actions: [open],
      watch: partWatch(thing, connection.label, 'failing'),
    });
  if (state.outcome === 'waiting' && state.nextTryAt)
    items.push({
      id: `onepassword:${connection.id}:limit`,
      ref: partRef(connection.id, 'limit'),
      kind: 'connection',
      severity: 'info',
      nature: 'fyi',
      title: 'Waiting for 1Password’s limit',
      body: onePasswordWaitingLine(state.nextTryAt.toISOString(), timeZone),
      at,
      subject,
      href,
      actions: [open],
      watch: partWatch(thing, connection.label, 'limit'),
    });
  if (state.readOnly)
    items.push({
      id: `onepassword:${connection.id}:read-only`,
      ref: partRef(connection.id, 'read-only'),
      kind: 'connection',
      severity: 'warn',
      nature: 'you',
      title: 'Your 1Password token can only read',
      body: ONEPASSWORD_WORDS.readOnly,
      at,
      subject,
      href,
      actions: [open],
      watch: partWatch(thing, connection.label, 'read-only'),
    });
  return items;
}

/** Registers the source with Home (idempotent; at load of the connection's kind). */
export function registerOnePasswordSource(): void {
  registerNeedsYouSource('onepassword', onePasswordNeedsYou);
}

/**
 * The source: the person's, for the burrow's 1Password connection, minus what they switched off; a card whose line is
 * settled stays, marked so, under Settled with its Undo until the line goes.
 */
export async function onePasswordNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  // The state alone first: Home reads its connections once for all its parts, and a Whombat whose sync has nothing to
  // say (or no 1Password at all) costs it no second read of them.
  const [state] = await ctx.db
    .select()
    .from(vaultOnePasswordState)
    .where(eq(vaultOnePasswordState.burrowId, ctx.burrowId))
    .limit(1);
  if (
    !state ||
    (!state.readOnly &&
      !(state.outcome === 'failing' && state.failures >= ONEPASSWORD_FAILING_AFTER) &&
      state.outcome !== 'paused' &&
      state.outcome !== 'waiting')
  )
    return [];
  const [row] = await ctx.db
    .select({ id: catalogConnections.id, label: catalogConnections.label, timeZone: burrows.timeZone })
    .from(catalogConnections)
    .innerJoin(burrows, eq(burrows.id, catalogConnections.burrowId))
    .where(
      and(
        eq(catalogConnections.id, state.connectionId),
        eq(catalogConnections.catalogId, ONEPASSWORD_CATALOG_ID),
      ),
    );
  if (!row) return [];
  const person = ctx.reads?.person ?? (await loadPrincipalRow(ctx.db, ctx.personId));
  if (person?.kind !== 'person') return [];
  const items = onePasswordItems(row, state, row.timeZone || 'UTC');
  if (!items.length) return [];
  const book = ctx.reads ? await ctx.reads.quiet() : await quietBook(ctx.db, [ctx.burrowId]);
  const shared = book.of(thingId('connection', row.id));
  // A settled set of removals stays settled only for that set: a new one (another token) is a new question, as the
  // next check of the connection's lines would find, so the Inbox doesn't wait for that check.
  const episode = state.outcome === 'paused' ? state.removals?.token : undefined;
  const quiet = {
    ...shared,
    quiets: shared.quiets.filter(
      (q) =>
        !(
          q.checkId === PART_LINES.removals.check &&
          q.subject === '' &&
          q.state === 'ignored' &&
          q.episode != null &&
          episode != null &&
          q.episode !== episode
        ),
    ),
  };
  return items.flatMap((i): NeedsYouItem[] => {
    if (!i.watch) return [i];
    const { check } = i.watch;
    const subject = i.watch.subject?.id ?? '';
    if (!quietNow(quiet, check, subject, ctx.now)) return [i];
    // Switched off, or the whole connection kept quiet: gone, as before.
    if (quietNow({ ...quiet, quiets: [] }, check, subject, ctx.now)) return [];
    const row = quiet.quiets.find((q) => q.checkId === check && q.subject === subject);
    return [
      row?.state === 'snoozed' && row.until
        ? { ...i, state: 'snoozed', snoozedUntil: row.until.toISOString() }
        : { ...i, state: 'acknowledged' },
    ];
  });
}
