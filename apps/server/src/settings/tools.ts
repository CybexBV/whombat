/**
 * The assistant's settings tools (docs/decisions/assistant-settings.md): `settings_find`, `settings_read`,
 * `settings_change` and `settings_open`, in a turn for the person. A setting is one operation of the session allowlist;
 * the settings map (`@whombat/protocol` `ASSISTANT_SETTINGS`) says what the assistant may do with it and where it is.
 * Reads and changes run as the person through the session dispatcher, the same path their device's request takes; a
 * change first goes through the commit pipeline with the `settings.change` key (`changeSetting`), so the person's
 * choice decides whether it goes ahead, asks on a card or is refused, and a destructive change always asks.
 */
import type {
  SettingsChangeInput,
  SettingsChangeOutput,
  SettingsFindInput,
  SettingsFindOutput,
  SettingsOpenInput,
  SettingsOpenOutput,
  SettingsReadInput,
  SettingsReadOutput,
} from '@whombat/core';
import {
  type AssistantSetting,
  assistantAccessFor,
  assistantSetting,
  createOperationAllowlist,
  type OperationSpec,
  pageWords,
  SETTINGS_PAGE_IDS,
  SETTINGS_PAGES,
  type SettingsPageId,
  settingsOps,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { queuePreview } from '../code-projects/queue-preview';
import { codeProjectSettingsNow } from '../code-projects/settings-overrides';
import { ChangedWhileAskedError, callTarget, changedWhileAskedText } from '../connections/call-target';
import type { Db } from '../db/client';
import { accounts, burrows, catalogConnections, vaultEntries } from '../db/schema/index';
import { postAskCard } from '../guides/ask';
import { makeCard } from '../guides/flows';
import { tServer } from '../i18n/catalog';
import type { RequestAnswer } from '../managed/dispatcher';
import { sessionDispatcherOf } from '../managed/dispatcher-ref';
import type { ToolContext } from '../mcp/tools';
import { shortName } from '../read/principals';
import { askedByMember } from '../runtime/asker';
import { loadSoftware } from '../software/setup';
import { askThingAction } from '../things/actions';
import { ownTurn } from '../vault/self-serve';
import { changeSetting, PREVIEW_LINES, preview, runBound, thingCardWords, VALUE_WHOLE } from './command';
import { permissionChange } from './permission';
import { codeProjectSettingsChange, softwareChange } from './software';
import { askTypedSetting, inputFits, typedCard, typedFor, typedPartsGiven, withValueAt } from './typed';

type FindIn = z.output<typeof SettingsFindInput>;
type ReadIn = z.output<typeof SettingsReadInput>;
type ChangeIn = z.output<typeof SettingsChangeInput>;
type OpenIn = z.output<typeof SettingsOpenInput>;

/** What the tools answer the agent with (to the agent, never the chat). */
export const SETTINGS_TOOL_TEXT = {
  notHere: 'Only in a turn for the person: their settings are theirs.',
  unknown: (op: string) => `There is no setting ${op}. Look it up with settings_find.`,
  never: (where: string) =>
    `That one stays the person’s: they do it in ${where}. Offer them settings_open to get there.`,
  neverPart: (where: string) =>
    `That part of it stays the person’s: they change it in ${where}. Offer them settings_open to get there.`,
  notARead: (op: string) => `${op} changes something: use settings_change, only when the person asked.`,
  notAChange: (op: string) => `${op} only reads: use settings_read.`,
  unavailable: 'This Whombat can’t run its settings now (it is getting ready for an update, or has no box).',
  blocked: (where: string) =>
    `The person set changing settings to Just watch. Tell them where it is: ${where} (settings_open).`,
  unknownPage: (page: string) => `There is no page ${page}. The pages: ${SETTINGS_PAGE_IDS.join(', ')}.`,
  useTool: (tool: string) => `Use ${tool} for this: it puts the right card in the thread.`,
  typedGiven: (parts: readonly string[]) =>
    `Leave out ${parts.join(', ')}: the person types ${parts.length === 1 ? 'it' : 'them'} on the card. Nothing ran.`,
  typedPosted:
    'A card asks the person to type what only they may type and press the button. Stop and wait: you are woken with how it went.',
  tooLong: 'That input is too long to put on a card.',
  noConnection: 'There is no such connection here. Read connections.list for its id.',
  noCodeProject: 'There is no such project on this Whombat. Nothing ran and nobody was asked.',
  tooManyParts: `That sets more parts than one card shows (${PREVIEW_LINES}). Set the ones that matter most now, and the rest in a second change. Nothing ran and nobody was asked.`,
  valueTooLong: `A card shows an address, a name or an id whole, and one here is longer than a card holds (${VALUE_WHOLE} characters). Nothing ran and nobody was asked: offer the page instead.`,
  nothingTyped:
    'With that input there is nothing for the person to type (give the part it goes in, such as a new model’s draft). Nothing ran.',
  typedInChannel:
    'Others can see this conversation, so no card to type a secret goes here. Ask the person to ask you in their own Chat.',
  envNameKind:
    'Only an API key’s value is in a variable for your commands. A website login is filled by your browser (browser_vault) on its own page, and an SSH key reaches your commands as a key file. Nothing ran and nobody was asked.',
} as const;

/**
 * Changes that work only on one kind of Vault entry: the kind is read before a card asks the person, so they are never
 * asked to approve a change the server would then refuse (`wrong_kind`).
 */
const ENTRY_KIND_ONLY: Partial<Record<string, { kind: string; text: string }>> = {
  'vault.setKeyEnvName': { kind: 'http', text: SETTINGS_TOOL_TEXT.envNameKind },
};

/** Why a Vault change can't run on the entry it names, or null (another op, no such entry: the op itself says). */
async function wrongEntryKind(
  db: Db,
  burrowId: string,
  op: string,
  input: Record<string, unknown>,
): Promise<string | null> {
  const only = ENTRY_KIND_ONLY[op];
  const params =
    input.params && typeof input.params === 'object' ? (input.params as Record<string, unknown>) : {};
  if (!only || typeof params.entryId !== 'string') return null;
  const [row] = await db
    .select({ kind: vaultEntries.kind })
    .from(vaultEntries)
    .where(and(eq(vaultEntries.id, params.entryId), eq(vaultEntries.burrowId, burrowId)));
  return row && row.kind !== only.kind ? only.text : null;
}

/** What is typed in place of a secret while the rest of a typed setting's input is checked; never sent anywhere. */
const TYPED_STAND_IN = 'stand-in-0000000000000000';

/** An input's first few problems, in one line for the assistant. */
function issuesText(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 5)
    .map((i) => `${i.path.map(String).join('.') || 'input'}: ${i.message}`)
    .join('; ');
}

/** Longest op answer handed back as JSON; a longer one is cut and marked. */
export const VALUE_MAX = 12_000;
/** Most settings one find answers with; the first few carry their input schema. */
const FIND_MAX = 12;
const FIND_WITH_INPUT = 5;
/** Longest input schema shown; a larger one is left out (find the op by name to see only it). */
const SCHEMA_MAX = 6000;

const failed = (
  reason:
    | 'not_here'
    | 'unknown'
    | 'never'
    | 'wrong_tool'
    | 'invalid'
    | 'refused'
    | 'unavailable'
    | 'use_tool',
  message: string,
) => ({ status: 'failed' as const, reason, message });

let allowlist: ReturnType<typeof createOperationAllowlist> | null = null;
/** The appliance's allowlist (pure; built once). */
function specOf(op: string): OperationSpec | undefined {
  allowlist ??= createOperationAllowlist();
  return allowlist.get(op);
}

/** “Wi-Fi”, “wifi” and “wi fi” are one word to a search. */
const fold = (s: string) => s.toLowerCase().replace(/[-_.\s’']+/g, '');
const tokens = (q: string) =>
  q
    .toLowerCase()
    .split(/[\s,;]+/)
    .map(fold)
    .filter((t) => t.length >= 2);

/** The place of a setting with the assistant's name in it. */
function whereOf(
  e: AssistantSetting,
  agent: string,
  locale?: string | null,
): { page: SettingsPageId; where: string; about: string } {
  const page = (e.page ?? 'you.profile') as SettingsPageId;
  const p = pageWords(page, agent, locale);
  return { page, where: p.where, about: p.about };
}

/** Whether an `api` op takes the Whombat's slug in its params: Whombat fills it in. */
function takesBurrow(spec: OperationSpec): boolean {
  const params = spec.endpoint?.params as unknown as { shape?: Record<string, unknown> } | undefined;
  return spec.source === 'api' && !!params?.shape && 'burrow' in params.shape;
}

/**
 * The JSON Schema of an op's input as the agent fills it: `params.burrow` left out (Whombat fills it in), null when the
 * schema can't be written as JSON or is larger than `SCHEMA_MAX`.
 */
export function inputSchemaOf(spec: OperationSpec): Record<string, unknown> | null {
  let schema: Record<string, unknown>;
  try {
    schema = z.toJSONSchema(spec.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  } catch {
    return null;
  }
  delete schema.$schema;
  if (spec.op === 'software.save' || spec.op === 'codeProjects.saveSettings') {
    // Omission keeps the saved choice. Advertising the page's defaults invites a caller to fill them all in.
    schema = JSON.parse(
      JSON.stringify(schema, (key, value) =>
        key === 'default' || key === 'expectedSetupHash' || key === 'expectedHash' ? undefined : value,
      ),
    );
    schema.description =
      spec.op === 'software.save'
        ? 'Send only the fields requested. Other roles and rules stay unchanged. A supplied list replaces its whole list.'
        : 'Send only the fields requested; the rest of the project’s settings stay. A kind of work or the council you send starts from what the project has now, else from Settings’. Send one as null, or finishLine as null, to make it follow Settings again. A supplied list replaces its whole list.';
  }
  const params = (schema.properties as Record<string, Record<string, unknown>> | undefined)?.params;
  if (params?.properties && typeof params.properties === 'object') {
    delete (params.properties as Record<string, unknown>).burrow;
    if (Array.isArray(params.required)) params.required = params.required.filter((r) => r !== 'burrow');
  }
  return JSON.stringify(schema).length > SCHEMA_MAX ? null : schema;
}

/** The op's input with this Whombat's slug in `params.burrow` where its endpoint takes one. */
export function withBurrow(spec: OperationSpec, input: Record<string, unknown> | undefined, slug: string) {
  const given = input ?? {};
  if (!takesBurrow(spec)) return given;
  const params = (given.params && typeof given.params === 'object' ? given.params : {}) as Record<
    string,
    unknown
  >;
  return { ...given, params: { ...params, burrow: slug } };
}

/** An op's answer for the agent: the JSON as it is, or cut at `VALUE_MAX` characters and marked. */
export function clipValue(value: unknown): { value: unknown; truncated: boolean } {
  const text = JSON.stringify(value ?? null);
  if (text.length <= VALUE_MAX) return { value: value ?? null, truncated: false };
  return { value: `${text.slice(0, VALUE_MAX)}…`, truncated: true };
}

/** A refusal of the op, in the words the agent passes on (its own message, the fields it named). */
export function refusalOf(answer: Extract<RequestAnswer, { type: 'error' }>) {
  const fields = answer.fields
    ? ` (${Object.entries(answer.fields)
        .map(([k, v]) => `${k}: ${v.join(', ')}`)
        .join('; ')})`
    : '';
  const message = `${answer.message}${fields}`.slice(0, 1000);
  if (answer.code === 'unavailable' || answer.code === 'deadline_exceeded')
    return failed('unavailable', message);
  if (answer.code === 'bad_request' || answer.code === 'validation_failed') return failed('invalid', message);
  return failed('refused', message);
}

async function slugOf(db: Db, burrowId: string): Promise<string | null> {
  const [row] = await db.select({ slug: burrows.slug }).from(burrows).where(eq(burrows.id, burrowId));
  return row?.slug ?? null;
}

async function accountOf(db: Db, accountId: string) {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  return row ?? null;
}

/** The turn's person, their account and the Whombat's slug; null outside a turn for the person. */
async function personOf(ctx: ToolContext) {
  // A turn a member asked for runs as the owner, but the owner's settings stay theirs (members-channels.md).
  if (await askedByMember(ctx.services.db, ctx.dispatch)) return null;
  const turn = await ownTurn(ctx.services.db, ctx);
  if (!turn?.person.accountId) return null;
  const [account, slug] = await Promise.all([
    accountOf(ctx.services.db, turn.person.accountId),
    slugOf(ctx.services.db, ctx.burrowId),
  ]);
  if (!account || !slug) return null;
  const locale = (account.preferences as { locale?: string | null } | null)?.locale ?? null;
  return { turn, account, slug, agent: shortName(turn.agent), locale };
}

/* settings_find ---------------------------------------------------------------------------------------------- */

/** How well a setting matches the asked words: every word counts once, matching both English and localized labels. */
function score(op: string, e: AssistantSetting, agent: string, words: readonly string[]): number {
  if (!words.length) return 0;
  const en = whereOf(e, agent, 'en');
  const nl = whereOf(e, agent, 'nl');
  const name = fold(op);
  const text = fold(`${e.words ?? ''} ${en.where} ${en.about} ${nl.where} ${nl.about}`);
  let n = 0;
  for (const w of words) {
    if (name.includes(w)) n += 3;
    else if (text.includes(w)) n += 1;
    else return 0;
  }
  return n;
}

export async function settingsFindTool(ctx: ToolContext, input: FindIn): Promise<SettingsFindOutput> {
  const who = await personOf(ctx);
  if (!who) return failed('not_here', SETTINGS_TOOL_TEXT.notHere);
  const query = input.query.trim();
  const exact = assistantSetting(query).access !== 'none' ? query : null;
  const words = tokens(query);
  const matches = exact
    ? [exact]
    : settingsOps()
        .map((op) => ({ op, n: score(op, assistantSetting(op), who.agent, words) }))
        .filter((m) => m.n > 0)
        .sort((a, b) => b.n - a.n || a.op.localeCompare(b.op))
        .map((m) => m.op);
  const settings = matches.slice(0, FIND_MAX).map((op, i) => {
    const e = assistantSetting(op);
    const place = whereOf(e, who.agent, who.locale);
    const spec = specOf(op);
    const access = e.access as 'never' | 'read' | 'change' | 'ask';
    const schema = access !== 'never' && spec && i < FIND_WITH_INPUT ? inputSchemaOf(spec) : null;
    return {
      op,
      words: e.words ?? op,
      where: place.where,
      page: place.page,
      access,
      ...(schema ? { input: schema } : {}),
      ...(e.typed ? { typed: Object.keys(e.typed) } : {}),
      ...(e.via ? { use: e.via } : {}),
    };
  });
  return {
    status: 'ok',
    settings,
    more: Math.max(0, matches.length - settings.length),
    ...(query
      ? {}
      : {
          pages: SETTINGS_PAGE_IDS.map((page) => {
            const p = pageWords(page, who.agent, who.locale);
            return { page, where: p.where, about: p.about };
          }),
        }),
  };
}

/* settings_read ---------------------------------------------------------------------------------------------- */

export async function settingsReadTool(ctx: ToolContext, input: ReadIn): Promise<SettingsReadOutput> {
  const who = await personOf(ctx);
  if (!who) return failed('not_here', SETTINGS_TOOL_TEXT.notHere);
  const e = assistantSetting(input.op);
  const spec = specOf(input.op);
  if (e.access === 'none' || !spec) return failed('unknown', SETTINGS_TOOL_TEXT.unknown(input.op));
  if (e.via && e.access !== 'read') return failed('use_tool', SETTINGS_TOOL_TEXT.useTool(e.via));
  if (e.access === 'never')
    return failed('never', SETTINGS_TOOL_TEXT.never(whereOf(e, who.agent, who.locale).where));
  if (e.access !== 'read') return failed('wrong_tool', SETTINGS_TOOL_TEXT.notARead(input.op));
  const answer = await readAsPerson(ctx, who, spec, input.input);
  return answer.status === 'failed' ? answer : { ...answer, status: 'ok' };
}

/** A read, or a check that only looks again, run as the person: no card and no key, as their own page reads it. */
async function readAsPerson(
  ctx: ToolContext,
  who: NonNullable<Awaited<ReturnType<typeof personOf>>>,
  spec: OperationSpec,
  input: Record<string, unknown> | undefined,
) {
  const dispatcher = sessionDispatcherOf(ctx.services);
  if (!dispatcher) return failed('unavailable', SETTINGS_TOOL_TEXT.unavailable);
  const answer = await dispatcher.runForAssistant(
    who.account,
    ctx.agentId,
    spec.op,
    withBurrow(spec, input, who.slug),
  );
  if (answer.type === 'error') return refusalOf(answer);
  if (answer.type === 'redacted')
    return { status: 'read' as const, op: spec.op, value: null, truncated: false };
  return { status: 'read' as const, op: spec.op, ...clipValue(answer.output) };
}

/* settings_change -------------------------------------------------------------------------------------------- */

export async function settingsChangeTool(ctx: ToolContext, input: ChangeIn): Promise<SettingsChangeOutput> {
  const who = await personOf(ctx);
  if (!who) return failed('not_here', SETTINGS_TOOL_TEXT.notHere);
  const e = assistantSetting(input.op);
  const spec = specOf(input.op);
  if (e.access === 'none' || !spec) return failed('unknown', SETTINGS_TOOL_TEXT.unknown(input.op));
  const place = whereOf(e, who.agent, who.locale);
  // Connecting a service or saving a secret has a card of its own, made by its own tool.
  if (e.via) return failed('use_tool', SETTINGS_TOOL_TEXT.useTool(e.via));
  if (e.access === 'never') return failed('never', SETTINGS_TOOL_TEXT.never(place.where));
  // A check asked for as a change (an older skill said so): it only looks again, so it runs as a read does.
  if (e.looksAgain) {
    const answer = await readAsPerson(ctx, who, spec, input.input);
    return answer.status === 'failed' ? answer : { ...answer, status: 'done' };
  }
  if (e.access === 'read') return failed('wrong_tool', SETTINGS_TOOL_TEXT.notAChange(input.op));
  let full = withBurrow(spec, input.input, who.slug) as Record<string, unknown>;
  // A guarded part of the input (a connection's address or access) stays the person's though the rest is a change.
  if (assistantAccessFor(input.op, full) === 'never')
    return failed('never', SETTINGS_TOOL_TEXT.neverPart(place.where));
  const dispatcher = sessionDispatcherOf(ctx.services);
  if (!dispatcher) return failed('unavailable', SETTINGS_TOOL_TEXT.unavailable);
  if (e.typed) return askTyped(ctx, who, input.op, e, full);
  // Software choices: the assistant names only what changes; the card says each one's from → to in Whombat's words.
  let ownLines: string[] | undefined;
  if (input.op === 'codeProjects.saveSettings') {
    // Read before the op's own check: null makes a kind of work, the council or the finish line follow Settings.
    const id = (full.params as { codeProjectId?: unknown } | undefined)?.codeProjectId;
    const now =
      typeof id === 'string' ? await codeProjectSettingsNow(ctx.services.db, ctx.burrowId, id) : null;
    if (!now) return failed('invalid', SETTINGS_TOOL_TEXT.noCodeProject);
    const change = codeProjectSettingsChange(now, full, { assistant: who.agent, locale: who.locale });
    if ('refused' in change) return failed('invalid', change.refused);
    full = change.input;
    ownLines = change.lines;
  }
  // Asked with an input the op refuses: say so now, before a card asks the person about something that can't run.
  const parsed = spec.input.safeParse(full);
  if (!parsed.success) return failed('invalid', issuesText(parsed.error.issues));
  if (input.op === 'codeProjects.schedule') {
    const lines = await queuePreview(ctx.services.db, ctx.burrowId, full, who.locale);
    if (!lines) return failed('invalid', SETTINGS_TOOL_TEXT.noCodeProject);
    ownLines = lines;
  }
  const wrongKind = await wrongEntryKind(ctx.services.db, ctx.burrowId, input.op, full);
  if (wrongKind) return failed('invalid', wrongKind);
  if (input.op === 'software.save') {
    const saved = await loadSoftware(ctx.services.db, ctx.burrowId);
    if (!saved) return failed('unavailable', SETTINGS_TOOL_TEXT.unavailable);
    const change = softwareChange(saved.setup, full, who.locale);
    if ('refused' in change) return failed('invalid', change.refused);
    full = change.input;
    ownLines = change.lines;
  }
  // What the assistant may do: only the keys it names change, and the card says each one's from → to.
  const permission = await permissionChange(ctx.services.db, {
    burrowId: ctx.burrowId,
    agentId: ctx.agentId,
    op: input.op,
    input: full,
    locale: who.locale,
  });
  if (permission && 'refused' in permission) return failed('invalid', permission.refused);
  if (permission) full = permission.input;
  // A service's declared setting or a page action, from one read of its connection: the card says what changes in
  // Whombat's words (SST-04), read from where its yes is bound to; the change runs only while it still goes there.
  const ask = await askThingAction(ctx.services, ctx.burrowId, input.op, full);
  const { targets, changed } = ask;
  if (changed) return failed('refused', changedWhileAskedText(changed));
  if (ask.said?.refused) return failed('invalid', `${ask.said.refused} Nothing ran and nobody was asked.`);
  // A card shows every part it would run: one with more parts than it shows is asked for in two changes.
  const shown = preview(full);
  if (!ownLines && !permission && !thingCardWords(ask, input.op).lines && !shown.fits)
    return failed('invalid', shown.long ? SETTINGS_TOOL_TEXT.valueTooLong : SETTINGS_TOOL_TEXT.tooManyParts);
  let res: Awaited<ReturnType<typeof ctx.services.pipeline.commit<typeof changeSetting.schema, unknown>>>;
  try {
    res = await ctx.services.pipeline.commit(
      changeSetting,
      {
        op: input.op,
        input: full,
        conversationId: ctx.dispatch.conversationId,
        ...thingCardWords(ask, input.op),
        ...(permission ? { lines: permission.lines } : {}),
        ...(ownLines ? { lines: ownLines } : {}),
        ...(Object.keys(targets).length ? { targets } : {}),
      },
      { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
    );
  } catch (err) {
    // Its connection went elsewhere after the card's words were read: no card, nothing changed.
    if (err instanceof ChangedWhileAskedError) return failed('refused', err.message);
    throw err;
  }
  if (res.status === 'pending_approval')
    return { status: 'pending_approval', approvalId: res.approvalId, message: res.message };
  if (res.status === 'blocked')
    return { status: 'blocked', message: SETTINGS_TOOL_TEXT.blocked(place.where), where: place.where };
  const answer = await runBound(ctx.services, targets, changedWhileAskedText, () =>
    dispatcher.runForAssistant(who.account, ctx.agentId, input.op, full),
  );
  if (answer.type === 'error') return refusalOf(answer);
  if (answer.type === 'redacted') return { status: 'done', op: input.op, value: null, truncated: false };
  return { status: 'done', op: input.op, ...clipValue(answer.output) };
}

/**
 * A setting that needs what only the person may type: the input without those parts, checked as far as it goes, then a
 * card where they type them (`typed.ts`). The `settings.change` key decides whether the card is posted.
 */
async function askTyped(
  ctx: ToolContext,
  who: NonNullable<Awaited<ReturnType<typeof personOf>>>,
  op: string,
  e: AssistantSetting,
  full: Record<string, unknown>,
): Promise<SettingsChangeOutput> {
  const typed = e.typed ?? {};
  // The card is seen by whoever is in the conversation: one to type a secret goes only where the person alone is.
  if (who.turn.conversation.kind === 'channel') return failed('not_here', SETTINGS_TOOL_TEXT.typedInChannel);
  const given = typedPartsGiven(typed, full);
  if (given.length) return failed('invalid', SETTINGS_TOOL_TEXT.typedGiven(given));
  if (!inputFits(full)) return failed('invalid', SETTINGS_TOOL_TEXT.tooLong);
  const shown = preview(full, true);
  if (!shown.fits)
    return failed('invalid', shown.long ? SETTINGS_TOOL_TEXT.valueTooLong : SETTINGS_TOOL_TEXT.tooManyParts);
  const spec = specOf(op);
  // Everything but the parts the person types must already fit the op: checked with a stand-in in each part they must
  // type or the card offers, so only what is said about those parts themselves is left out.
  const parts = typedFor(op, typed, full);
  let probe = full;
  for (const [path, part] of Object.entries(typed))
    if (!part.optional || Object.hasOwn(parts, path)) probe = withValueAt(probe, path, TYPED_STAND_IN);
  const parsed = spec?.input.safeParse(probe);
  const issues = (parsed?.success ? [] : (parsed?.error.issues ?? [])).filter(
    (i) => !Object.hasOwn(typed, i.path.join('.')),
  );
  if (issues.length) return failed('invalid', issuesText(issues));
  // A change to a connection names it and its address on the card, and goes there only while it still is.
  const connectionId = (full.params as { connectionId?: unknown } | undefined)?.connectionId;
  let named: { lines: string[]; bound: Record<string, string> } | null = null;
  if (typeof connectionId === 'string') {
    const [row] = await ctx.services.db
      .select()
      .from(catalogConnections)
      .where(and(eq(catalogConnections.id, connectionId), eq(catalogConnections.burrowId, ctx.burrowId)));
    if (!row) return failed('invalid', SETTINGS_TOOL_TEXT.noConnection);
    named = {
      lines: [row.baseUrl ? `${row.label} · ${row.baseUrl}` : row.label],
      bound: { [row.id]: callTarget(row) },
    };
  }
  if (!Object.keys(parts).length) return failed('invalid', SETTINGS_TOOL_TEXT.nothingTyped);
  const card = typedCard({
    op,
    input: full,
    typed: parts,
    agent: who.agent,
    locale: who.locale,
    ...(named ?? {}),
  });
  const res = await ctx.services.pipeline.commit(
    askTypedSetting,
    {
      op,
      conversationId: ctx.dispatch.conversationId,
      threadRootId: ctx.dispatch.threadRootId ?? null,
      card,
    },
    { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
  );
  const place = whereOf(e, who.agent, who.locale);
  if (res.status === 'blocked')
    return { status: 'blocked', message: SETTINGS_TOOL_TEXT.blocked(place.where), where: place.where };
  if (res.status === 'pending_approval')
    return { status: 'pending_approval', approvalId: res.approvalId, message: res.message };
  return { status: 'pending_card', messageId: res.result.messageId, message: SETTINGS_TOOL_TEXT.typedPosted };
}

/* settings_open ---------------------------------------------------------------------------------------------- */

/** The card's button: “Open Backups” (the page's last part). */
export function openLabel(where: string, locale?: string | null): string {
  const last = where.split('→').pop()?.trim() || tServer(locale, 'settings.open.settings');
  const label = tServer(locale, 'settings.open.page', { page: last });
  return label.length <= 40 ? label : tServer(locale, 'settings.open.it');
}

export async function settingsOpenTool(ctx: ToolContext, input: OpenIn): Promise<SettingsOpenOutput> {
  const who = await personOf(ctx);
  if (!who) return failed('not_here', SETTINGS_TOOL_TEXT.notHere);
  if (!Object.hasOwn(SETTINGS_PAGES, input.page))
    return failed('unknown', SETTINGS_TOOL_TEXT.unknownPage(input.page));
  const page = pageWords(input.page as SettingsPageId, who.agent, who.locale);
  const card = makeCard({
    guide: 'settings',
    node: 'open',
    title: page.where.slice(0, 120),
    body: input.text,
    blocks: [
      {
        type: 'actions',
        actions: [
          {
            id: 'open',
            label: openLabel(page.where, who.locale),
            style: 'primary',
            href: `/${page.path}`,
          },
        ],
      },
    ],
  });
  const messageId = await postAskCard(ctx, card);
  return { status: 'ok', messageId };
}

export const SETTINGS_TOOL_HANDLERS = {
  settings_find: settingsFindTool,
  settings_read: settingsReadTool,
  settings_change: settingsChangeTool,
  settings_open: settingsOpenTool,
} as const;
