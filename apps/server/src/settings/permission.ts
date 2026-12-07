/**
 * A change to what the assistant may do, as its card shows it (docs/decisions/assistant-settings.md): the person reads
 * exactly which permission moves from what to what, in the words of What the assistant may do (“Send email for you: Ask
 * me first → Go ahead”), never the op's JSON. The op takes its keys as a whole set, so the assistant names only those
 * that change: the card keeps just those, and they are put onto the keys it holds when the change runs, so a key the
 * person changed while the card waited stays as they set it.
 */
import { type Grant, isKeyId, type KeyScope, keyLabel, type Tier, tierLabel } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { catalogConnections } from '../db/schema/index';
import { loadGrants } from '../read/principals';

/** Most lines a card shows; the last one says how many more change. */
const LINES_MAX = 6;

/** A connection tool's three choices, as Connections shows them. */
const TOOL_TIER: Record<string, Record<'en' | 'nl', string>> = {
  can: { en: 'Allowed', nl: 'Toegestaan' },
  ask: { en: 'Asks', nl: 'Vraagt' },
  off: { en: 'Off', nl: 'Uit' },
};

const dutch = (locale?: string | null) => (locale ?? '').toLowerCase().startsWith('nl');

type GrantIn = { keyId: string; tier: Tier; scope?: KeyScope | undefined };
type Held = { tier: Tier; scope?: KeyScope | undefined };

function grantsOf(input: Record<string, unknown>): GrantIn[] | null {
  const body = input.body as { grants?: unknown } | undefined;
  return Array.isArray(body?.grants) ? (body.grants as GrantIn[]) : null;
}

/** A scope in a stable form, to tell whether two are the same. */
function scopeKey(scope: KeyScope | undefined): string {
  if (!scope) return '';
  return JSON.stringify(
    Object.entries(scope)
      .filter(([, v]) => Array.isArray(v) && v.length)
      .map(([k, v]) => [k, [...(v as string[])].sort()])
      .sort(),
  );
}

/** “ (only web, docs)”: where a key holds, in the line's words; nothing when it holds everywhere. */
function scopeWords(scope: KeyScope | undefined, locale?: string | null): string {
  if (!scope) return '';
  const named = [...(scope.repos ?? []), ...(scope.branches ?? []), ...(scope.environments ?? [])];
  const links = scope.connections?.length ?? 0;
  const parts = [...named.slice(0, 3), ...(named.length > 3 ? ['…'] : [])];
  if (links)
    parts.push(
      dutch(locale)
        ? `${links} koppeling${links === 1 ? '' : 'en'}`
        : `${links} connection${links === 1 ? '' : 's'}`,
    );
  if (!parts.length) return '';
  return dutch(locale) ? ` (alleen ${parts.join(', ')})` : ` (only ${parts.join(', ')})`;
}

/** Lines for the keys whose tier or scope differs, capped, with “and N more” when there are more. */
function diffLines(
  before: ReadonlyMap<string, Held>,
  after: ReadonlyMap<string, Held>,
  locale?: string | null,
): string[] {
  const lines: string[] = [];
  for (const keyId of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(keyId) ?? { tier: 'cannot' as const };
    const now = after.get(keyId) ?? { tier: 'cannot' as const };
    if ((was.tier === now.tier && scopeKey(was.scope) === scopeKey(now.scope)) || !isKeyId(keyId)) continue;
    lines.push(
      `${keyLabel(keyId, locale)}: ${tierLabel(was.tier, locale)}${scopeWords(was.scope, locale)} → ${tierLabel(now.tier, locale)}${scopeWords(now.scope, locale)}`,
    );
  }
  if (lines.length === 0) return [dutch(locale) ? 'Er verandert niets.' : 'Nothing changes.'];
  if (lines.length <= LINES_MAX) return lines;
  const more = lines.length - (LINES_MAX - 1);
  return [...lines.slice(0, LINES_MAX - 1), dutch(locale) ? `en nog ${more}` : `and ${more} more`];
}

/** The assistant's keys as they are now, with the ones `given` names put on top: what the op is sent. */
async function mergedOntoHeld(
  db: Db,
  agentId: string,
  given: readonly GrantIn[],
): Promise<{ held: Grant[]; merged: GrantIn[] }> {
  const held: Grant[] = await loadGrants(db, agentId, { asStored: true });
  const merged = new Map<string, GrantIn>(
    held.map((g) => [g.keyId, { keyId: g.keyId, tier: g.tier, ...(g.scope ? { scope: g.scope } : {}) }]),
  );
  for (const g of given) merged.set(g.keyId, { ...merged.get(g.keyId), ...g });
  return { held, merged: [...merged.values()] };
}

/**
 * `agent.setKeys` as it runs for the assistant: the keys its card named, put onto the keys the assistant holds at that
 * moment, so every other key stays as it is now. Any other op is returned as it is.
 */
export async function inputWhenRun(db: Db, agentId: string, op: string, input: unknown): Promise<unknown> {
  if (op !== 'agent.setKeys' || !input || typeof input !== 'object') return input;
  const given = grantsOf(input as Record<string, unknown>);
  if (!given) return input;
  const { merged } = await mergedOntoHeld(db, agentId, given);
  const body = { ...((input as { body?: Record<string, unknown> }).body ?? {}), grants: merged };
  return { ...(input as Record<string, unknown>), body };
}

/**
 * What the settings tool sends and shows for a change to what the assistant may do: the keys it names, and the card's
 * lines in the person's words (each key that moves, from its tier and scope now to the new ones). Null for every other
 * change.
 */
export async function permissionChange(
  db: Db,
  args: {
    burrowId: string;
    agentId: string;
    op: string;
    input: Record<string, unknown>;
    locale?: string | null;
  },
): Promise<{ input: Record<string, unknown>; lines: string[] } | null> {
  const { op, input, locale } = args;
  if (op === 'agent.setKeys') {
    const given = grantsOf(input);
    if (!given) return null;
    const { held, merged } = await mergedOntoHeld(db, args.agentId, given);
    const before = new Map<string, Held>(held.map((g) => [g.keyId, g]));
    const after = new Map<string, Held>(merged.map((g) => [g.keyId, g]));
    return { input, lines: diffLines(before, after, locale) };
  }
  if (op === 'automations.setKeys') {
    // An automation's few keys are its whole list: the card shows the list it will have.
    const given = grantsOf(input);
    if (!given) return null;
    const lines = given
      .filter((g) => isKeyId(g.keyId))
      .map(
        (g) =>
          `${keyLabel(g.keyId as never, locale)}: ${tierLabel(g.tier, locale)}${scopeWords(g.scope, locale)}`,
      );
    return { input, lines: lines.length ? lines.slice(0, LINES_MAX) : [dutch(locale) ? 'Geen' : 'None'] };
  }
  if (op === 'connections.setTool') {
    const params = input.params as { connectionId?: string; tool?: string } | undefined;
    const tier = (input.body as { tier?: string } | undefined)?.tier;
    if (!params?.connectionId || !params.tool || !tier) return null;
    const [row] = await db
      .select({ label: catalogConnections.label })
      .from(catalogConnections)
      .where(
        and(eq(catalogConnections.id, params.connectionId), eq(catalogConnections.burrowId, args.burrowId)),
      );
    const words = TOOL_TIER[tier]?.[dutch(locale) ? 'nl' : 'en'] ?? tier;
    return { input, lines: [`${row?.label ?? params.connectionId} · ${params.tool}: ${words}`] };
  }
  return null;
}
