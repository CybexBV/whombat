/**
 * A change to what the assistant may do, as its card shows it (docs/decisions/assistant-settings.md): the person reads
 * exactly which permission moves from what to what, in the words of What the assistant may do (“Send email for you: Ask
 * me first → Go ahead”), never the op's JSON. The op takes its keys as a whole set, so the assistant names only those
 * that change: the card keeps just those, each as it shows it, and they replace those keys on the ones it holds when the
 * change runs, so a key the person changed while the card waited stays as they set it.
 */
import {
  clampGrants,
  type Grant,
  isKeyId,
  type KeyId,
  type KeyScope,
  keyLabel,
  type Tier,
  tierLabel,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { automations, catalogConnections, vaultEntries } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { loadGrants } from '../read/principals';
import { previewLines } from './command';

/** Most lines a card shows: a change it couldn't show whole is asked for in parts. */
const LINES_MAX = 6;

/** A connection tool's three choices, as Connections shows them. */
const TOOL_TIER: Record<string, string> = {
  can: 'settings.permission.tool.can',
  ask: 'settings.permission.tool.ask',
  off: 'settings.permission.tool.off',
};

type GrantIn = { keyId: string; tier: Tier; scope?: KeyScope | undefined };
type Held = { tier: Tier; scope?: KeyScope | undefined };

function grantsOf(input: Record<string, unknown>): GrantIn[] | null {
  const body = input.body as { grants?: unknown } | undefined;
  return Array.isArray(body?.grants) ? (body.grants as GrantIn[]) : null;
}

/** A scope in a stable form, to tell whether two are the same. */
function scopeKey(scope: KeyScope | undefined): string {
  if (!scope) return '';
  const parts = Object.entries(scope)
    .filter(([, v]) => Array.isArray(v) && v.length)
    .map(([k, v]) => [k, [...(v as string[])].sort()])
    .sort();
  // Holding everywhere reads the same with no scope at all or an empty one.
  return parts.length ? JSON.stringify(parts) : '';
}

/** “ (only web, docs)”: where a key holds, in the line's words; nothing when it holds everywhere. */
function scopeWords(scope: KeyScope | undefined, locale?: string | null): string {
  if (!scope) return '';
  const named = [...(scope.repos ?? []), ...(scope.branches ?? []), ...(scope.environments ?? [])];
  const links = scope.connections?.length ?? 0;
  const parts = [...named.slice(0, 3), ...(named.length > 3 ? ['…'] : [])];
  if (links)
    parts.push(
      tServer(locale, links === 1 ? 'settings.permission.connection' : 'settings.permission.connections', {
        n: links,
      }),
    );
  if (!parts.length) return '';
  return ` ${tServer(locale, 'settings.permission.only', { list: parts.join(', ') })}`;
}

/** Lines for the keys whose tier or scope differs, every one of them. */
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
  return lines;
}

/**
 * The assistant's keys as they are now, with the ones `given` names put on top: what the op is sent. Asked for, a key
 * named by its tier alone keeps where it holds now (`inherit`); when the yes runs, each named key is exactly what its
 * card showed, where it holds included.
 */
async function mergedOntoHeld(
  db: Db,
  agentId: string,
  given: readonly GrantIn[],
  inherit: boolean,
): Promise<{ held: Grant[]; merged: GrantIn[] }> {
  const held: Grant[] = await loadGrants(db, agentId, { asStored: true });
  const merged = new Map<string, GrantIn>(
    held.map((g) => [g.keyId, { keyId: g.keyId, tier: g.tier, ...(g.scope ? { scope: g.scope } : {}) }]),
  );
  for (const g of given) merged.set(g.keyId, inherit ? { ...merged.get(g.keyId), ...g } : g);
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
  const { merged } = await mergedOntoHeld(db, agentId, given, false);
  const body = { ...((input as { body?: Record<string, unknown> }).body ?? {}), grants: merged };
  return { ...(input as Record<string, unknown>), body };
}

/** Why the tool asks the assistant again instead of posting a card the person couldn't read whole. */
export const PERMISSION_TEXT = {
  nothing: 'Nothing would change: those keys are like that already. No card was posted.',
  tooMany: (most: number) =>
    `That changes more than ${most} keys at once, more than one card shows. Ask for at most ${most} at a time.`,
  noAutomation: 'There is no such automation here. Read automations.list for its id.',
  twice: 'Name each key once. No card was posted.',
} as const;

/** Whether a key is named twice: the card would show one and the op could keep the other. */
function named(grants: readonly { keyId: string }[]): boolean {
  return new Set(grants.map((g) => g.keyId)).size !== grants.length;
}

type Change = { input: Record<string, unknown>; lines: string[] } | { refused: string } | null;

/**
 * What the settings tool sends and shows for a change to what the assistant or an automation may do: the keys it
 * names, and the card's lines in the person's words (each key that moves, from its tier and scope now to the new ones;
 * the Vault entry, automation or connection by its name). A change the card couldn't show whole is refused, so a yes
 * never grants more than the person read. Null for every other change.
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
): Promise<Change> {
  const { op, input, locale } = args;
  const params = (input.params ?? {}) as {
    connectionId?: string;
    tool?: string;
    entryId?: string;
    id?: string;
  };
  if (op === 'agent.setKeys') {
    const given = grantsOf(input);
    if (!given) return null;
    if (named(given)) return { refused: PERMISSION_TEXT.twice };
    const { held, merged } = await mergedOntoHeld(db, args.agentId, given, true);
    const before = new Map<string, Held>(held.map((g) => [g.keyId, g]));
    // As it is stored: a key that can't go above Ask me first shows Ask me first.
    const after = new Map<string, Held>(
      clampGrants(merged as (GrantIn & { keyId: KeyId })[]).grants.map((g) => [g.keyId, g]),
    );
    const lines = diffLines(before, after, locale);
    if (!lines.length) return { refused: PERMISSION_TEXT.nothing };
    if (lines.length > LINES_MAX) return { refused: PERMISSION_TEXT.tooMany(LINES_MAX) };
    // Only the keys the card shows are kept, each exactly as it shows it (its tier and where it holds): one named as it
    // is now would be put back on the yes though the person changed it while the card waited, and one named by its tier
    // alone would take wherever it holds by then.
    const unset: Held = { tier: 'cannot' };
    const moved: GrantIn[] = [];
    for (const g of given) {
      const was = before.get(g.keyId) ?? unset;
      const now = after.get(g.keyId) ?? unset;
      if (!isKeyId(g.keyId) || (was.tier === now.tier && scopeKey(was.scope) === scopeKey(now.scope)))
        continue;
      moved.push({ keyId: g.keyId, tier: now.tier, ...(scopeKey(now.scope) ? { scope: now.scope } : {}) });
    }
    const body = { ...(input.body as Record<string, unknown>), grants: moved };
    return { input: { ...input, body }, lines };
  }
  if (op === 'automations.setKeys') {
    // An automation's few keys are its whole list: the card names it and says each key that moves, a key left out
    // going to Just watch. Its keys hold where `repos` and `connections` say, as the op reads them.
    const given = (input.body as { grants?: unknown } | undefined)?.grants;
    if (!Array.isArray(given) || !params.id) return null;
    if (named(given as { keyId: string }[])) return { refused: PERMISSION_TEXT.twice };
    const [row] = await db
      .select({ name: automations.name, principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, params.id), eq(automations.burrowId, args.burrowId)));
    if (!row) return { refused: PERMISSION_TEXT.noAutomation };
    const held: Grant[] = await loadGrants(db, row.principalId, { asStored: true });
    const before = new Map<string, Held>(held.map((g) => [g.keyId, g]));
    const after = new Map<string, Held>(
      (given as { keyId: string; tier: Tier; repos?: string[]; connections?: string[] }[]).map((g) => [
        g.keyId,
        { tier: g.tier, scope: { repos: g.repos, connections: g.connections } as KeyScope },
      ]),
    );
    const lines = diffLines(before, after, locale);
    if (!lines.length) return { refused: PERMISSION_TEXT.nothing };
    if (lines.length > LINES_MAX - 1) return { refused: PERMISSION_TEXT.tooMany(LINES_MAX - 1) };
    return {
      input,
      lines: [tServer(locale, 'settings.permission.automation', { name: row.name }), ...lines],
    };
  }
  if (op === 'connections.setTool' || op === 'connections.setToolLimits') {
    if (!params.connectionId || !params.tool) return null;
    const [row] = await db
      .select({ label: catalogConnections.label })
      .from(catalogConnections)
      .where(
        and(eq(catalogConnections.id, params.connectionId), eq(catalogConnections.burrowId, args.burrowId)),
      );
    const name = `${row?.label ?? params.connectionId} · ${params.tool}`;
    if (op === 'connections.setToolLimits') return withRest(input, `${name}`);
    const tier = (input.body as { tier?: string } | undefined)?.tier;
    if (!tier) return null;
    const words = TOOL_TIER[tier] ? tServer(locale, TOOL_TIER[tier] as never) : tier;
    return { input, lines: [`${name}: ${words}`] };
  }
  if (op === 'vault.giveKey' || op === 'vault.takeKey' || op === 'vault.setTool') {
    if (!params.entryId) return null;
    const [row] = await db
      .select({ name: vaultEntries.name })
      .from(vaultEntries)
      .where(and(eq(vaultEntries.id, params.entryId), eq(vaultEntries.burrowId, args.burrowId)));
    const name = tServer(locale, 'settings.permission.vault', {
      name: `${row?.name ?? params.entryId}${params.tool ? ` · ${params.tool}` : ''}`,
    });
    return withRest(input, name);
  }
  return null;
}

/** A first line naming what changes, then the rest of the input's lines, the ids it named left out. */
function withRest(input: Record<string, unknown>, first: string): Change {
  const rest = previewLines({ ...input, params: {} });
  if (rest.length > LINES_MAX - 1) return { refused: PERMISSION_TEXT.tooMany(LINES_MAX - 1) };
  return { input, lines: [first, ...rest] };
}
