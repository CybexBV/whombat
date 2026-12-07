/**
 * A change to what the assistant may do, as its card shows it (docs/decisions/assistant-settings.md): the person reads
 * exactly which permission moves from what to what, in the words of What the assistant may do (“Send email for you: Ask
 * me first → Go ahead”), never the op's JSON. The op takes its keys as a whole set, so the assistant names only those
 * that change: the card keeps just those, each as it shows it, and they replace those keys on the ones it holds when the
 * change runs, so a key the person changed while the card waited stays as they set it.
 */
import {
  clampGrants,
  clampTier,
  type Grant,
  isKeyId,
  type KeyId,
  type KeyScope,
  keyLabel,
  type Tier,
  tierLabel,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { automations, catalogConnections, vaultEntries } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { loadGrants } from '../read/principals';
import { LINE_MAX, preview } from './command';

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
/** An automation's key as its op takes it: where it holds as `repos` and `connections`. */
type AutomationGrantIn = { keyId: string; tier: Tier; repos?: string[]; connections?: string[] };

function automationGrantOf(g: Grant): AutomationGrantIn {
  return {
    keyId: g.keyId,
    tier: g.tier,
    ...(g.scope?.repos ? { repos: [...g.scope.repos] } : {}),
    ...(g.scope?.connections ? { connections: [...g.scope.connections] } : {}),
  };
}

function grantsOf(input: Record<string, unknown>): GrantIn[] | null {
  const body = input.body as { grants?: unknown } | undefined;
  return Array.isArray(body?.grants) ? (body.grants as GrantIn[]) : null;
}

/** A scope in a stable form, to tell whether two are the same. */
function scopeKey(scope: KeyScope | undefined): string {
  if (!scope) return '';
  const parts = Object.entries(scope)
    .filter(([, v]) => Array.isArray(v))
    .map(([k, v]) => [k, [...(v as string[])].sort()])
    .sort();
  // Holding everywhere reads the same with no scope at all or one without lists; an empty list holds nowhere.
  return parts.length ? JSON.stringify(parts) : '';
}

/** Each part of where a key holds, by the words that name it on the card. */
const SCOPE_WORDS = [
  ['repos', 'settings.permission.repos'],
  ['branches', 'settings.permission.branches'],
  ['environments', 'settings.permission.environments'],
  ['connections', 'settings.permission.connectionsIn'],
] as const;

/**
 * “ (only repositories web, docs; connections Gmail)”: where a key holds, each part named for what it is and every
 * repository and connection by its name (“none” for an empty list, which holds nowhere); nothing when it holds
 * everywhere.
 */
export function scopeWords(
  scope: KeyScope | undefined,
  labels: ReadonlyMap<string, string>,
  locale?: string | null,
): string {
  if (!scope) return '';
  const parts = SCOPE_WORDS.flatMap(([part, words]) => {
    const list = scope[part];
    if (!Array.isArray(list)) return [];
    const names = part === 'connections' ? list.map((id) => labels.get(id) ?? id) : list;
    const shown = names.length ? names.join(', ') : tServer(locale, 'settings.permission.none');
    return [tServer(locale, words, { list: shown })];
  });
  if (!parts.length) return '';
  return ` ${tServer(locale, 'settings.permission.only', { list: parts.join('; ') })}`;
}

/** The names of the connections these keys hold on, by id. */
async function connectionLabels(
  db: Db,
  burrowId: string,
  keys: readonly ReadonlyMap<string, Held>[],
): Promise<Map<string, string>> {
  const ids = [...new Set(keys.flatMap((m) => [...m.values()].flatMap((h) => h.scope?.connections ?? [])))];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: catalogConnections.id, label: catalogConnections.label })
    .from(catalogConnections)
    .where(and(inArray(catalogConnections.id, ids), eq(catalogConnections.burrowId, burrowId)));
  return new Map(rows.map((r) => [r.id, r.label]));
}

/** Lines for the keys whose tier or scope differs, every one of them. */
function diffLines(
  before: ReadonlyMap<string, Held>,
  after: ReadonlyMap<string, Held>,
  labels: ReadonlyMap<string, string>,
  locale?: string | null,
): string[] {
  const lines: string[] = [];
  for (const keyId of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(keyId) ?? { tier: 'cannot' as const };
    const now = after.get(keyId) ?? { tier: 'cannot' as const };
    if ((was.tier === now.tier && scopeKey(was.scope) === scopeKey(now.scope)) || !isKeyId(keyId)) continue;
    lines.push(
      `${keyLabel(keyId, locale)}: ${tierLabel(was.tier, locale)}${scopeWords(was.scope, labels, locale)} → ${tierLabel(now.tier, locale)}${scopeWords(now.scope, labels, locale)}`,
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
  for (const g of given) {
    // Named by its tier alone, a key keeps where it holds now (an empty scope holds everywhere); at Just watch it
    // holds nowhere.
    const scope =
      g.tier === 'cannot' ? undefined : (g.scope ?? (inherit ? merged.get(g.keyId)?.scope : undefined));
    merged.set(g.keyId, { keyId: g.keyId, tier: g.tier, ...(scope ? { scope } : {}) });
  }
  return { held, merged: [...merged.values()] };
}

/**
 * `agent.setKeys` and `automations.setKeys` as they run for the assistant: the keys the card named, put onto the keys
 * the assistant or the automation holds at that moment, so every other key stays as it is now (an automation's key at
 * Just watch is left out of its list). Any other op is returned as it is.
 */
export async function inputWhenRun(db: Db, agentId: string, op: string, input: unknown): Promise<unknown> {
  if (!input || typeof input !== 'object') return input;
  const given = grantsOf(input as Record<string, unknown>);
  if (!given) return input;
  const withGrants = (grants: unknown[]) => ({
    ...(input as Record<string, unknown>),
    body: { ...((input as { body?: Record<string, unknown> }).body ?? {}), grants },
  });
  if (op === 'agent.setKeys') return withGrants((await mergedOntoHeld(db, agentId, given, false)).merged);
  if (op !== 'automations.setKeys') return input;
  const id = (input as { params?: { id?: unknown } }).params?.id;
  if (typeof id !== 'string') return input;
  const [row] = await db
    .select({ principalId: automations.principalId })
    .from(automations)
    .where(eq(automations.id, id));
  if (!row) return input;
  const merged = new Map<string, AutomationGrantIn>(
    (await loadGrants(db, row.principalId, { asStored: true })).map((g) => [g.keyId, automationGrantOf(g)]),
  );
  // Every key stays as it is stored, a Just watch one too: it is what stops a wider key (merging) reaching this one
  // (merging into main).
  for (const g of given as unknown as AutomationGrantIn[]) merged.set(g.keyId, g);
  return withGrants([...merged.values()]);
}

/** Why the tool asks the assistant again instead of posting a card the person couldn't read whole. */
export const PERMISSION_TEXT = {
  nothing: 'Nothing would change: those keys are like that already. No card was posted.',
  tooMany: (most: number) =>
    `That changes more than ${most} keys at once, more than one card shows. Ask for at most ${most} at a time.`,
  noAutomation: 'There is no such automation here. Read automations.list for its id.',
  twice: 'Name each key once. No card was posted.',
  tooLong:
    'A part of that change is longer than a card shows whole (a key held on many repositories or connections). No card was posted: ask for it in parts, or offer the page.',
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
    const lines = diffLines(
      before,
      after,
      await connectionLabels(db, args.burrowId, [before, after]),
      locale,
    );
    if (!lines.length) return { refused: PERMISSION_TEXT.nothing };
    // Every repository and connection is named: a line longer than a card holds is asked for in parts.
    if (lines.some((l) => l.length > LINE_MAX)) return { refused: PERMISSION_TEXT.tooLong };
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
    // An automation's few keys are its whole list as the assistant names them: the card names the automation and says
    // each key that moves, a key left out going to Just watch. Its keys hold where `repos` and `connections` say, as
    // the op reads them.
    const given = (input.body as { grants?: unknown } | undefined)?.grants as AutomationGrantIn[] | undefined;
    if (!Array.isArray(given) || !params.id) return null;
    if (named(given)) return { refused: PERMISSION_TEXT.twice };
    const [row] = await db
      .select({ name: automations.name, principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, params.id), eq(automations.burrowId, args.burrowId)));
    if (!row) return { refused: PERMISSION_TEXT.noAutomation };
    const held: Grant[] = await loadGrants(db, row.principalId, { asStored: true });
    const before = new Map<string, Held>(held.map((g) => [g.keyId, g]));
    // As they are stored: a key that can't go above Ask me first shows Ask me first.
    const after = new Map<string, Held>(
      given.map((g) => [
        g.keyId,
        {
          tier: isKeyId(g.keyId) ? clampTier(g.keyId, g.tier) : g.tier,
          // An empty list is stored as no limit (everywhere), so it reads that way here too; at Just watch it holds
          // nowhere.
          scope:
            g.tier === 'cannot'
              ? {}
              : {
                  ...(g.repos?.length ? { repos: g.repos } : {}),
                  ...(g.connections?.length ? { connections: g.connections } : {}),
                },
        },
      ]),
    );
    const lines = diffLines(
      before,
      after,
      await connectionLabels(db, args.burrowId, [before, after]),
      locale,
    );
    if (!lines.length) return { refused: PERMISSION_TEXT.nothing };
    // Every repository and connection is named: a line longer than a card holds is asked for in parts.
    if (lines.some((l) => l.length > LINE_MAX)) return { refused: PERMISSION_TEXT.tooLong };
    if (lines.length > LINES_MAX - 1) return { refused: PERMISSION_TEXT.tooMany(LINES_MAX - 1) };
    // As for the assistant's own keys, only the keys the card shows are kept, each as it shows it (a key left out
    // named at Just watch), and they are put onto the automation's keys when the yes runs: a key the person changed
    // while the card waited stays as they set it.
    const unset: Held = { tier: 'cannot' };
    const byKey = new Map(given.map((g) => [g.keyId, g]));
    const moved: AutomationGrantIn[] = [];
    for (const keyId of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(keyId) ?? unset;
      const now = after.get(keyId) ?? unset;
      if (!isKeyId(keyId) || (was.tier === now.tier && scopeKey(was.scope) === scopeKey(now.scope))) continue;
      const asked = byKey.get(keyId);
      moved.push(asked ? { ...asked, tier: now.tier } : { keyId, tier: 'cannot' });
    }
    return {
      input: { ...input, body: { ...(input.body as Record<string, unknown>), grants: moved } },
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
    const line = `${name}: ${words}`;
    if (line.length > LINE_MAX) return { refused: PERMISSION_TEXT.tooLong };
    return { input, lines: [line] };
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
  const rest = preview({ ...input, params: {} });
  if (rest.long || first.length > LINE_MAX) return { refused: PERMISSION_TEXT.tooLong };
  if (rest.lines.length > LINES_MAX - 1) return { refused: PERMISSION_TEXT.tooMany(LINES_MAX - 1) };
  return { input, lines: [first, ...rest.lines] };
}
