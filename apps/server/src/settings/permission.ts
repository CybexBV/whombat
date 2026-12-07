/**
 * A change to what the assistant may do, as its card shows it (docs/decisions/assistant-settings.md): the person reads
 * exactly which permission moves from what to what, in the words of What the assistant may do (“Send email for you: Ask
 * me first → Go ahead”), never the op's JSON. Its keys are a whole set in the op, so the assistant names only those
 * that change and Whombat keeps every other one as it is.
 */
import { type Grant, isKeyId, keyLabel, type Tier, tierLabel } from '@whombat/core';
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

type GrantIn = { keyId: string; tier: Tier; scope?: unknown };

function grantsOf(input: Record<string, unknown>): GrantIn[] | null {
  const body = input.body as { grants?: unknown } | undefined;
  return Array.isArray(body?.grants) ? (body.grants as GrantIn[]) : null;
}

/** Lines for the keys whose tier differs, capped, with “and N more” when there are more. */
function diffLines(
  before: ReadonlyMap<string, Tier>,
  after: ReadonlyMap<string, Tier>,
  locale?: string | null,
): string[] {
  const lines: string[] = [];
  for (const keyId of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(keyId) ?? 'cannot';
    const now = after.get(keyId) ?? 'cannot';
    if (was === now || !isKeyId(keyId)) continue;
    lines.push(`${keyLabel(keyId, locale)}: ${tierLabel(was, locale)} → ${tierLabel(now, locale)}`);
  }
  if (lines.length === 0) return [dutch(locale) ? 'Er verandert niets.' : 'Nothing changes.'];
  if (lines.length <= LINES_MAX) return lines;
  const more = lines.length - (LINES_MAX - 1);
  return [...lines.slice(0, LINES_MAX - 1), dutch(locale) ? `en nog ${more}` : `and ${more} more`];
}

/**
 * What the settings tool sends and shows for a change to what the assistant may do: its own keys merged onto the ones
 * it holds (only the named keys change), and the card's lines in the person's words. Null for every other change.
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
    const held: Grant[] = await loadGrants(db, args.agentId, { asStored: true });
    const merged = new Map<string, GrantIn>(held.map((g) => [g.keyId, g]));
    for (const g of given) merged.set(g.keyId, { ...merged.get(g.keyId), ...g });
    const before = new Map(held.map((g) => [g.keyId, g.tier] as const));
    const after = new Map([...merged.values()].map((g) => [g.keyId, g.tier] as const));
    const body = { ...(input.body as Record<string, unknown>), grants: [...merged.values()] };
    return { input: { ...input, body }, lines: diffLines(before, after, locale) };
  }
  if (op === 'automations.setKeys') {
    // An automation's few keys are its whole list: the card shows the list it will have.
    const given = grantsOf(input);
    if (!given) return null;
    const lines = given
      .filter((g) => isKeyId(g.keyId))
      .map((g) => `${keyLabel(g.keyId as never, locale)}: ${tierLabel(g.tier, locale)}`);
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
