/**
 * Finance's switch and who may use it (docs/decisions/finance.md, docs/architecture/finance.md).
 *
 * Finance is the box owner's: every route checks the caller with `financeOwner` (a member or an admin is refused even
 * when a session lets the request through), and every command checks its actor with `financeActor` (the owner; the
 * assistant only in the owner's own turn, or when the owner said yes to its card; Whombat's own signers for Finance's
 * own background work). While the module is off, only `finance.status` and `finance.setEnabled` answer; everything
 * else is refused with `finance_off`, and no command writes. `financeRoute` and `financeCommand` put these checks in
 * front of every handler, so a later part of Finance gets them by being written with them.
 *
 * The switch cuts off what is underway too: a read answers only when Finance was still on after it read, and a
 * document download that is still sending stops when Finance is switched off (`whenFinanceOff`).
 *
 * What the assistant may run is each command's `assistant`: nothing by default, `direct` for what only changes drafts
 * and fields, or the card it asks the owner with (`FinanceAsk`), whatever keys the assistant holds.
 */
import { createHash } from 'node:crypto';
import {
  type AnyEndpoint,
  canonicalJson,
  type DispatchTrigger,
  type FinanceChangeArea,
  type FinanceDossier,
  type FinanceErrorCode,
  type JsonValue,
  type KeyId,
  topics,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import {
  type ApplyContext,
  type CommandDef,
  defineCommand,
  type KeyRequirement,
  type RequirementContext,
} from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  accounts,
  approvals,
  conversations,
  dispatches,
  financeModule,
  messages,
  principals,
} from '../db/schema/index';
import { turnFromDesk } from '../desk/origin';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { askedFrom } from '../domain/wake';
import { ApiError } from '../lib/errors';
import type { PrincipalRow } from '../read/principals';
import { type Handler, type RouteDef, type RouteOptions, route } from '../routes/define';
import { currentDispatchScope } from '../runtime/dispatch-scope';
import type { Services } from '../services';
import { dossierForMinor } from './documents/views';
import { SYSTEM_FINANCE_MAIL } from './mail/principal';
import { detailsForMinor } from './minor-details';
import { SYSTEM_FINANCE } from './principal';

/** The refusal Finance gives, with its code in `details.code` (the apps say it in their own words). */
export function financeError(
  code: FinanceErrorCode,
  message: string,
  details: Record<string, JsonValue> = {},
): ApiError {
  const status: ApiError['code'] =
    code === 'owner_only'
      ? 'not_allowed'
      : code === 'too_large'
        ? 'too_large'
        : code === 'not_built'
          ? 'not_implemented'
          : code === 'upload_mismatch' || code === 'unsupported_photo'
            ? 'bad_request'
            : 'conflict';
  return code === 'owner_only'
    ? ownerOnlyError(message)
    : new ApiError(status, message, { details: { ...details, code } });
}

const OWNER_ONLY = 'Finance is for the owner of this Whombat only.';
const ASK_FIRST = 'This needs the owner’s yes on a card first.';
const FINANCE_OFF = 'Finance is off on this Whombat. Turn it on in Settings → Finance.';

/** A change made against an older version: `conflict` with the object as it is now. */
export function staleError(current: JsonValue): ApiError {
  return financeError('stale', 'This changed on another device. Look at it again.', { current });
}

/**
 * A conflict's dossier as the asking app reads it (`dossierForMinor`): an app from before a part of the dossier never
 * gets it in the 409 either. Any other error as it is.
 */
function staleForMinor(err: unknown, protocolMinor: number | undefined): unknown {
  if (!(err instanceof ApiError)) return err;
  const details = err.extra.details as { code?: unknown; current?: unknown } | undefined;
  const current = details?.current as { id?: unknown; fields?: unknown } | undefined;
  if (typeof current?.id !== 'string' || !current.id.startsWith('fds_') || current.fields === undefined)
    return err;
  return new ApiError(err.code, err.message, {
    ...err.extra,
    details: {
      ...(details as Record<string, JsonValue>),
      current: dossierForMinor(current as unknown as FinanceDossier, protocolMinor) as unknown as JsonValue,
    },
  });
}

/** Whether Finance is on. No row means off: a box without Finance looks as it did. */
export async function financeEnabled(db: Db | Tx, burrowId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: financeModule.enabled })
    .from(financeModule)
    .where(eq(financeModule.burrowId, burrowId));
  return row?.enabled ?? false;
}

/**
 * Whether Finance was ever turned on here (its switch has a row, on or off). Its tool results stay in the sessions they
 * ran in after it is switched off, so what keeps them in the owner's Chat holds from then on.
 */
export async function financeExisted(db: Db | Tx, burrowId: string): Promise<boolean> {
  const [row] = await db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.burrowId, burrowId));
  return !!row;
}

/**
 * Records that Finance was here once, switched off, unless its switch already has a row: a restore that brings back
 * what Finance gave back (its answers, sessions that hold its results) keeps the rules that `financeExisted` turns on.
 * Nothing else of Finance changes.
 */
export async function financeWasHere(tx: Tx, burrowId: string, now: Date): Promise<void> {
  await tx
    .insert(financeModule)
    .values({ burrowId, enabled: false, changedAt: now, changedBy: null })
    .onConflictDoNothing();
}

/** Refuses with `finance_off` while Finance is off. */
export async function requireFinanceOn(db: Db | Tx, burrowId: string): Promise<void> {
  if (!(await financeEnabled(db, burrowId))) throw financeError('finance_off', FINANCE_OFF);
}

/**
 * The caller must be the box's owner: a person who is not a member (an admin is a member too) and who is the box's
 * person. Sessions already keep Finance from members and admins; this is the check that holds whatever reaches it.
 */
export async function financeOwner(db: Db | Tx, access: BurrowAccess): Promise<void> {
  const p = access.principal;
  if (p.kind !== 'person' || p.memberAccess !== null || p.system !== null)
    throw financeError('owner_only', OWNER_ONLY);
  const owner = await thePerson(db, access.burrow.id);
  if (owner?.id !== p.id) throw financeError('owner_only', OWNER_ONLY);
}

/**
 * The turns the owner starts in their own conversation with the assistant: they wrote, mentioned it, asked for more, or
 * answered its card. Never a turn Whombat or the assistant woke by itself (a schedule, a background job or T3 Code
 * reporting back, a search answer, a look, Looks ahead, an update note, an automation's step, a council, a Feedback
 * assessment): nobody is there to read along, and what woke it can be outside text. A `retry` counts when the turn it
 * tries again did.
 */
const OWN_TURN_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set<DispatchTrigger>([
  'dm',
  'mention',
  'expand',
  'retry',
  'approval_granted',
  'approval_declined',
]);

/** How far back a retry of a retry is followed to the turn the owner started. */
const RETRY_DEPTH = 8;

type TurnRow = Pick<
  typeof dispatches.$inferSelect,
  | 'trigger'
  | 'capped'
  | 'onBehalfOfAccountId'
  | 'askedById'
  | 'conversationId'
  | 'agentId'
  | 'messageId'
  | 'retryOfId'
  | 'mode'
  | 'runId'
  | 'search'
  | 'fromDesk'
>;

/** The turn a retry tries again, followed back to the first one; null when it is gone or the chain is too long. */
async function retriedTurn(db: Db | Tx, turn: TurnRow): Promise<TurnRow | null> {
  let at: TurnRow = turn;
  for (let i = 0; i < RETRY_DEPTH && at.trigger === 'retry'; i++) {
    if (!at.retryOfId) return null;
    const [earlier] = await db.select().from(dispatches).where(eq(dispatches.id, at.retryOfId));
    if (!earlier || earlier.agentId !== turn.agentId || earlier.conversationId !== turn.conversationId)
      return null;
    at = earlier;
  }
  return at.trigger === 'retry' ? null : at;
}

type PlaceRow = Pick<typeof conversations.$inferSelect, 'kind' | 'dmPersonId' | 'dmAgentId'>;

/**
 * Whether a conversation is the owner's private Chat with this assistant (their DM or one of their task chats): the
 * one place nobody but the owner reads. A channel, a branch room or a member's own chat never is.
 */
function ownersPrivateChat(conversation: PlaceRow | undefined, ownerId: string, agentId: string): boolean {
  return (
    conversation?.kind === 'dm' && conversation.dmPersonId === ownerId && conversation.dmAgentId === agentId
  );
}

async function placeOf(db: Db | Tx, conversationId: string): Promise<PlaceRow | undefined> {
  const [conversation] = await db
    .select({
      kind: conversations.kind,
      dmPersonId: conversations.dmPersonId,
      dmAgentId: conversations.dmAgentId,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  return conversation;
}

/**
 * How a turn's engine may search its past sessions, as far as Finance goes. Finance's tool results stay in the sessions
 * they ran in, and the engine's search reads every session of the owner's profile. Its results reach the server only
 * after the turn's reply may already be posted, so nothing could mark that reply in time. So once Finance was ever on,
 * switched off since or not, no turn searches them (`closed`), the owner's private Chat included: Whombat's own `search`
 * and `read_conversation` still recall what was said, and they keep Finance's answers to the turns that have them in
 * view. A box that never had Finance (most boxes): `open`, at the cost of one read.
 */
export async function pastSessionsOf(db: Db | Tx, burrowId: string): Promise<'open' | 'closed'> {
  return (await financeExisted(db, burrowId)) ? 'closed' : 'open';
}

/**
 * What started a turn that may read Finance (`financeReader`): the turn itself, or for a retry the first try, and the
 * message it answers (absent once it is deleted). Null when the turn may not.
 */
async function readerStart(
  db: Db | Tx,
  owner: PrincipalRow,
  turn: TurnRow,
): Promise<{ started: TurnRow; said: { authorId: string; clientId: string | null } | undefined } | null> {
  // A search answer goes to whoever searched, not into the owner's Chat.
  if (turn.search) return null;
  if (!owner.accountId || turn.onBehalfOfAccountId !== owner.accountId) return null;
  if (turn.askedById && turn.askedById !== owner.id) return null;
  if (!ownersPrivateChat(await placeOf(db, turn.conversationId), owner.id, turn.agentId)) return null;
  const started = turn.trigger === 'retry' ? await retriedTurn(db, turn) : turn;
  if (!started) return null;
  const [said] = started.messageId
    ? await db
        .select({ authorId: messages.authorId, clientId: messages.clientId })
        .from(messages)
        .where(eq(messages.id, started.messageId))
    : [];
  // A turn from the desk is answered on a screen in a room, maybe aloud: the books never come into it, also when a turn
  // from the phone answered with them earlier in the same thread. Where it came from is what was stored when it was
  // made, so deleting the question meanwhile changes nothing; a turn whose origin can't be told (made before that was
  // stored, its question gone) gets no Finance either.
  for (const at of started === turn ? [turn] : [turn, started]) {
    const question = at.messageId === started.messageId ? (said ?? null) : undefined;
    if ((await turnFromDesk(db, at, question)) !== false) return null;
  }
  return { started, said };
}

/**
 * Whether a turn may be shown what Finance gave back in full: a turn for the owner, in their private Chat with this
 * assistant (their DM or one of their task chats), which nobody else reads, not asked at the desk screen and not a
 * search answer. Outsiders' turns never are. This one check decides it everywhere a turn reads a Finance answer or card:
 * its prompt, a conversation read and the files on them (`runtime/finance-view.ts`); any other turn reads the fixed line
 * and gets none of their files. Whombat's `search` finds no Finance answer for any turn.
 */
export async function financeReader(db: Db | Tx, turn: TurnRow & { burrowId: string }): Promise<boolean> {
  const owner = await thePerson(db, turn.burrowId);
  return !!owner && (await readerStart(db, owner, turn)) !== null;
}

/**
 * Whether a turn is the owner's own, where the assistant may use Finance: a turn that may read Finance at all
 * (`financeReader`: for the owner, in their private Chat, not at the desk, not a search answer) that is a chat reply the
 * owner started (`OWN_TURN_TRIGGERS`), not capped. Never a run either (its checkout and commands outlive the chat): a
 * chat reply's session is the one Whombat keeps track of, so a later turn that isn't Finance's never carries it on
 * (`runtime/sessions.ts`).
 */
export async function ownersOwnTurn(db: Db | Tx, owner: PrincipalRow, turn: TurnRow): Promise<boolean> {
  if (!OWN_TURN_TRIGGERS.has(turn.trigger) || turn.capped) return false;
  if (turn.mode !== 'reply' || turn.runId) return false;
  const start = await readerStart(db, owner, turn);
  if (!start) return false;
  const { started, said } = start;
  if (started.capped || !OWN_TURN_TRIGGERS.has(started.trigger)) return false;
  // A mention in the owner's Chat wakes it only when the owner wrote it; anyone else's (an automation's) is not theirs.
  if (started.trigger === 'mention' && said?.authorId !== owner.id) return false;
  return true;
}

/** Whether the assistant is served Finance in this turn: Finance is on and the turn is the owner's own. */
export async function financeServedIn(db: Db | Tx, burrowId: string, turn: TurnRow): Promise<boolean> {
  if (!OWN_TURN_TRIGGERS.has(turn.trigger) || turn.capped) return false;
  // The switch first: on a box with Finance off (most boxes) listing the tools costs one read more, not three.
  if (!(await financeEnabled(db, burrowId))) return false;
  const owner = await thePerson(db, burrowId);
  return !!owner && (await ownersOwnTurn(db, owner, turn));
}

/** Whether the agent acts in the owner's own turn now (its dispatch scope). */
async function inOwnersTurn(db: Db | Tx, owner: PrincipalRow, agentId: string): Promise<boolean> {
  const scope = currentDispatchScope();
  if (!scope?.dispatchId || scope.agentId !== agentId) return false;
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, scope.dispatchId));
  return !!turn && turn.agentId === agentId && (await ownersOwnTurn(db, owner, turn));
}

/** Why the assistant may not save To do's answers in a turn the owner's own message didn't start. */
export const ANSWERS_ONLY_FROM_OWNER =
  'Only answers the owner just gave you in their own message are saved: ask them in this chat first.';

/**
 * Whether the agent acts now in a turn the owner's own message started in their private Chat (a message to the
 * assistant, or a mention the owner wrote, or a retry of one): the one kind of turn whose To do answers are the
 * owner's word. A turn woken by a card's yes or no, by an automation or by anything else is not.
 */
export async function ownersAnswerTurn(db: Db | Tx, burrowId: string, agentId: string): Promise<boolean> {
  const owner = await thePerson(db, burrowId);
  const scope = currentDispatchScope();
  if (!owner || !scope?.dispatchId || scope.agentId !== agentId) return false;
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, scope.dispatchId));
  if (!turn || turn.agentId !== agentId || !(await ownersOwnTurn(db, owner, turn))) return false;
  const start = await readerStart(db, owner, turn);
  return (
    !!start &&
    (start.started.trigger === 'dm' || start.started.trigger === 'mention') &&
    start.said?.authorId === owner.id
  );
}

/**
 * Whether an approved card is the owner's yes to the assistant's ask in their own turn: the owner decided it, it was
 * asked for them, and the turn that asked was neither capped nor a member's.
 */
async function ownersYes(tx: Tx, approvalId: string, owner: PrincipalRow): Promise<boolean> {
  const [held] = await tx
    .select({ decidedById: approvals.decidedById, forAccountId: approvals.onBehalfOfAccountId })
    .from(approvals)
    .where(eq(approvals.id, approvalId));
  if (!held || held.decidedById !== owner.id || !owner.accountId || held.forAccountId !== owner.accountId)
    return false;
  const asked = await askedFrom(tx, { approvalId });
  return !asked.capped && (!asked.askedById || asked.askedById === owner.id);
}

/** What the assistant may run of a command: nothing (absent), the command itself (`direct`), or a card (`FinanceAsk`). */
export type FinanceAssistant<I> = 'direct' | FinanceAsk<I>;

/**
 * Finance's own two signers and the background commands each one runs: Finance's (`finance`) reads a stored document
 * into its dossier, drafts bookings from ready dossiers and new bank lines, withdraws `paid_by_other` questions on
 * lines naming another of the business's own bank accounts, stores the ECB's reference rates, once makes again the
 * drafts an older release made before dated VAT schemes and waiting suspense drafts for learned accounts, reads the
 * bank link (where its accounts stand, and the days it settled), routes waiting dossiers again when what routing reads
 * changed, once puts aside the mail stored before an update that no longer reads like an invoice, plans its own copies
 * again, gives suppliers the name their documents give and fills in who a purchase is from when its payment or its mail
 * says so; the mail reader's
 * (`finance-mail`) keeps its place in a folder and stores what it found. Re-matching after a booking (`finance_rematch_items`), the
 * payments the owner's *Same purchase* waits for (`finance_pair_payments`) and the payments that surely pay a booked
 * invoice (`finance_pair_sure`, booked as one press in To do books them, as matching books what the owner's rules
 * answer) and, with those, the tax payments whose answer is certain (`finance_book_sure`) are Finance's too. No other
 * system signer acts on the owner's books, and neither runs anything else (reversing, closing a month, the switch).
 */
const SIGNER_COMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  [SYSTEM_FINANCE]: new Set([
    'finance_store_extraction',
    'finance_match_bank_lines',
    'finance_draft_dossiers',
    'finance_close_own_account_questions',
    'finance_store_fx_rates',
    'finance_redraft_for_vat_schemes',
    'finance_redraft_for_learned_defaults',
    'finance_bank_link_state',
    'finance_bank_link_store',
    'finance_route_again',
    'finance_read_again',
    'finance_put_aside_after_update',
    'finance_plan_copy_again',
    'finance_name_counterparty_again',
    'finance_fill_supplier',
    'finance_rematch_items',
    'finance_pair_payments',
    'finance_pair_sure',
    'finance_book_sure',
    'finance_start_ai_read',
    'finance_tidy_ai_reads',
    'finance_stop_ai_read',
    'finance_forget_waiting_ai_read',
  ]),
  [SYSTEM_FINANCE_MAIL]: new Set(['finance_mail_set_state', 'finance_mail_record', 'finance_mail_dated']),
};

/**
 * A command's actor must be the owner; one of Finance's own signers for the background commands it runs
 * (`SIGNER_COMMANDS`); the assistant only when the command lets it (`assistant`), in the owner's own turn (in their
 * private Chat, on their behalf, not asked by a member), or when the owner said yes to its card. Returns the owner's id,
 * which Finance's realtime events go to.
 */
export async function financeActor(
  tx: Tx,
  ctx: ApplyContext,
  assistant?: FinanceAssistant<never>,
  command = '',
): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner) throw financeError('owner_only', OWNER_ONLY);
  if (ctx.actor.kind === 'person') {
    if (ctx.actor.id !== owner.id) throw financeError('owner_only', OWNER_ONLY);
    return owner.id;
  }
  const [row] = await tx
    .select({ system: principals.system, burrowId: principals.burrowId })
    .from(principals)
    .where(eq(principals.id, ctx.actor.id));
  if (row?.burrowId !== ctx.burrow.id) throw financeError('owner_only', OWNER_ONLY);
  if (row.system !== null) {
    if (SIGNER_COMMANDS[row.system]?.has(command)) return owner.id;
    throw financeError('owner_only', OWNER_ONLY);
  }
  if (!assistant) throw financeError('owner_only', OWNER_ONLY);
  // The owner's yes runs the command again as the assistant, outside the turn that asked.
  if (ctx.approvalId) {
    if (await ownersYes(tx, ctx.approvalId, owner)) return owner.id;
    throw financeError('owner_only', OWNER_ONLY);
  }
  // Without a yes, only what changes drafts and fields; the pipeline asks for the rest before it gets here.
  if (assistant !== 'direct') throw financeError('owner_only', ASK_FIRST);
  if (ctx.onBehalfOf.principalId !== owner.id || ctx.onBehalfOf.askedById)
    throw financeError('owner_only', OWNER_ONLY);
  // Outside a turn (a test, a background step) the commit's on-behalf-of says it; in one, it must be the owner's own.
  const scope = currentDispatchScope();
  if (scope?.dispatchId && !(await inOwnersTurn(tx, owner, ctx.actor.id)))
    throw financeError('owner_only', OWNER_ONLY);
  return owner.id;
}

/** What a Finance command's `apply` gets besides its input: the owner's id, for its realtime event. */
export interface FinanceApply {
  ownerId: string;
}

/**
 * The key a Finance card names. Finance has no key of its own (older apps would not read one); this one says what the
 * card is about, and Finance always asks whatever the assistant holds, so the card never offers “Always allow”.
 */
export const FINANCE_KEY_ID: KeyId = 'billing.write';

/** What a Finance card says, in the owner's language, and the plain English the log keeps. */
export interface FinanceCard {
  /** What the approval action is named in the log and decision texts: generic English, no amounts or names. */
  attempt: string;
  /** Which act it is, kept in the approval action (`data.finance`). */
  act: string;
  title: string;
  question: string;
  /** The business it is for, or Finance. */
  target: string;
  /** Exactly what would happen: the lines, accounts, amounts and dates. */
  whatHappens: string[];
  explainer: string;
  /** The assistant's own message above the card: no amounts or names. */
  cardText: string;
  /**
   * Everything the card states, whole and in no language: the ids, versions, amounts, names and values its words are
   * written from, before any of them is shortened to fit a line. The owner's yes holds only while these are the same.
   */
  facts: JsonValue;
}

/** What the card builder of a command gets. */
export interface FinanceAskContext {
  db: Db;
  burrowId: string;
  /** The owner's language. */
  locale: string | null;
  /** The assistant's short name. */
  agent: string;
  /** Whether the rollback release supports the new account roles. */
  rolesReady: () => Promise<boolean>;
}

/** The card a command asks the owner with when the assistant runs it; null: no card for this input (it runs directly). */
export type FinanceAsk<I> = (input: I, ask: FinanceAskContext) => Promise<FinanceCard | null>;

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The longest line an approval keeps. */
const LINE_MAX = 280;

/**
 * A card's line as lines an approval keeps, broken between words where it is longer: a line cut short would hide part
 * of what the yes does, so nothing is ever cut.
 */
export function cardLines(line: string, max = LINE_MAX): string[] {
  const out: string[] = [];
  let rest = line.trim();
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    let at = space > max / 2 ? space : max;
    // Never between the two halves of one character.
    const code = rest.charCodeAt(at);
    if (code >= 0xdc00 && code <= 0xdfff) at -= 1;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * What a card's yes is bound to: a digest of its act and its whole facts. The approval keeps it with the act
 * (`data.facts`), which the signed log leaves out; it names no amount or name, and the facts behind it carry the ids of
 * what the card is about.
 */
export function cardFactsDigest(card: Pick<FinanceCard, 'act' | 'facts'>): string {
  return createHash('sha256')
    .update(canonicalJson({ act: card.act, facts: card.facts }))
    .digest('hex');
}

/** The owner's language: their account's preference. */
async function ownerLocale(db: Db, owner: PrincipalRow): Promise<string | null> {
  if (!owner.accountId) return null;
  const [row] = await db
    .select({ preferences: accounts.preferences })
    .from(accounts)
    .where(eq(accounts.id, owner.accountId));
  return (row?.preferences as { locale?: string | null } | null)?.locale ?? null;
}

/**
 * A card's words as the owner sees them. Its title, question and target name at most the business's short name, which
 * always fits; a line longer than an approval keeps goes on over the next lines.
 */
function cardWords(card: FinanceCard): {
  title: string;
  question: string;
  target: string;
  whatHappens: string[];
} {
  return {
    title: clip(card.title, 160),
    question: clip(card.question, 200),
    target: clip(card.target, 120),
    whatHappens: card.whatHappens.flatMap((line) => cardLines(line)),
  };
}

/** The digest an approval of a Finance card was asked with, if it was asked with one. */
function askedDigest(action: unknown): string | null {
  const data = (action as { type?: string; params?: { data?: { facts?: unknown } } } | null)?.params?.data;
  return typeof data?.facts === 'string' ? data.facts : null;
}

/**
 * The owner's yes holds only for what their card showed: at the yes the card is made again from the books as they are
 * now, and its whole facts must be what they were when it asked (`cardFactsDigest`), every field and name in full, not
 * the words as shortened for a line. Anything else (an account renamed, a rate or a bank account changed, a draft's
 * accounts remapped, a card asked before its facts were kept) is refused as `stale`, so the assistant asks again.
 */
async function cardStillTrue<I>(ask: FinanceAsk<I>, input: I, rctx: RequirementContext): Promise<void> {
  const approvalId = rctx.approvalId as string;
  const [shown] = await rctx.db
    .select({ action: approvals.action })
    .from(approvals)
    .where(eq(approvals.id, approvalId));
  const asked = askedDigest(shown?.action);
  const owner = await thePerson(rctx.db, rctx.burrow.id);
  if (asked && owner) {
    const card = await ask(input, {
      db: rctx.db,
      burrowId: rctx.burrow.id,
      locale: await ownerLocale(rctx.db, owner),
      agent: rctx.actor.shortName,
      rolesReady: () => rctx.services.newerAutomations.financeRolesReady(),
    });
    if (card && cardFactsDigest(card) === asked) return;
  }
  throw financeError('stale', 'What this card showed has changed since. Ask again.', { approvalId });
}

/**
 * The key requirement of a command the assistant runs on the owner's card: forced to Ask whatever it holds, with the
 * card's words. Refused up front outside the owner's own turn or while Finance is off, so no card asks for what the
 * owner couldn't say yes to. Persons and Whombat's signers need no card; the yes's own run needs no second one, but
 * runs only while its card still says what the yes does (`cardStillTrue`).
 */
async function financeRequirement<I>(
  ask: FinanceAsk<I>,
  input: I,
  rctx: RequirementContext,
): Promise<KeyRequirement | null> {
  if (rctx.actor.kind === 'person') return null;
  const [row] = await rctx.db
    .select({ system: principals.system })
    .from(principals)
    .where(eq(principals.id, rctx.actor.id));
  if (row && row.system !== null) return null;
  const grants = [{ agentId: rctx.actor.id, keyId: FINANCE_KEY_ID, tier: 'ask' as const }];
  if (rctx.approvalId) {
    await cardStillTrue(ask, input, rctx);
    return { keyId: FINANCE_KEY_ID, grants, attempt: 'change Finance', where: 'Finance' };
  }
  await requireFinanceOn(rctx.db, rctx.burrow.id);
  const owner = await thePerson(rctx.db, rctx.burrow.id);
  if (!owner || !(await inOwnersTurn(rctx.db, owner, rctx.actor.id)))
    throw financeError('owner_only', OWNER_ONLY);
  const card = await ask(input, {
    db: rctx.db,
    burrowId: rctx.burrow.id,
    locale: await ownerLocale(rctx.db, owner),
    agent: rctx.actor.shortName,
    rolesReady: () => rctx.services.newerAutomations.financeRolesReady(),
  });
  if (!card) return null;
  const attempt = clip(card.attempt, 80);
  return {
    keyId: FINANCE_KEY_ID,
    // Always asks: only the owner's press changes their books.
    grants,
    attempt,
    // The card's words carry the amounts and names; the action keeps which act it is and the digest of its facts,
    // and the signed log only the action's type.
    action: {
      type: 'custom',
      params: {
        name: attempt,
        keyId: FINANCE_KEY_ID,
        data: { finance: card.act, facts: cardFactsDigest(card) },
      },
    },
    where: 'Finance',
    approval: {
      ...cardWords(card),
      explainer: clip(card.explainer, 600),
      summary: '',
      cardText: card.cardText,
    },
  };
}

type FinanceWork = (tx: Tx, ctx: ApplyContext, input: unknown, finance: FinanceApply) => Promise<unknown>;

/**
 * Each Finance command's own work, past its actor check: what one card of many answers runs for each answer. Made on
 * first use, never at load: Finance's modules import each other in a loop, so a command may be defined before this
 * module's own lines have run.
 */
function ownWork(): WeakMap<CommandDef, FinanceWork> {
  const held = ownWork as { works?: WeakMap<CommandDef, FinanceWork> };
  held.works ??= new WeakMap();
  return held.works;
}

/**
 * A Finance command's own work, as the owner's press runs it, inside a command whose own actor check let it through
 * already (one card of many answers the owner said yes to). Its input is read by the command's own schema, and every
 * check of its own work runs as it does for the owner.
 */
export async function financeOwnWork<S extends z.ZodType, R>(
  command: CommandDef<S, R>,
  tx: Tx,
  ctx: ApplyContext,
  input: z.input<S>,
  finance: FinanceApply,
): Promise<R> {
  const work = ownWork().get(command as unknown as CommandDef);
  if (!work) throw new Error(`${command.name} is not a Finance command`);
  return (await work(tx, ctx, command.schema.parse(input), finance)) as R;
}

/** The owner's language, for words the box says to them outside a card. */
export async function financeOwnerLocale(db: Db, burrowId: string): Promise<string | null> {
  const owner = await thePerson(db, burrowId);
  return owner ? ownerLocale(db, owner) : null;
}

/**
 * A Finance command: the actor is checked (`financeActor`) and, unless `whileOff`, the module must be on; then
 * `apply` runs with the owner's id. `assistant` says what the assistant may run of it (nothing when absent).
 */
export function financeCommand<S extends z.ZodType, R>(def: {
  name: string;
  schema: S;
  whileOff?: boolean;
  assistant?: FinanceAssistant<z.output<S>>;
  apply: (tx: Tx, ctx: ApplyContext, input: z.output<S>, finance: FinanceApply) => Promise<R>;
}): CommandDef<S, R> {
  const assistant = def.assistant;
  const made = defineCommand({
    name: def.name,
    schema: def.schema,
    ...(assistant && assistant !== 'direct'
      ? {
          requiredKey: (input: z.output<S>, rctx: RequirementContext) =>
            financeRequirement(assistant, input, rctx),
        }
      : {}),
    async apply(tx, ctx, input) {
      // A card the builder skipped (`null`) runs directly, as `direct` does.
      const allowed =
        assistant && assistant !== 'direct' && !ctx.approvalId && ctx.requirement === null
          ? 'direct'
          : assistant;
      const ownerId = await financeActor(tx, ctx, allowed as FinanceAssistant<never> | undefined, def.name);
      if (!def.whileOff) await requireFinanceOn(tx, ctx.burrow.id);
      return def.apply(tx, ctx, input, { ownerId });
    },
  });
  ownWork().set(made as unknown as CommandDef, def.apply as FinanceWork);
  return made;
}

/**
 * A Finance route: the caller must be the owner and, unless `whileOff`, the module must be on. Every Finance endpoint
 * is registered through this.
 */
export function financeRoute<E extends AnyEndpoint>(
  endpoint: E,
  handler: Handler<E>,
  options: RouteOptions & { whileOff?: boolean } = {},
): RouteDef {
  const { whileOff, ...rest } = options;
  return route(
    endpoint,
    async (ctx) => {
      await financeOwner(ctx.services.db, ctx.access);
      if (whileOff) return handler(ctx);
      await requireFinanceOn(ctx.services.db, ctx.access.burrow.id);
      let answer: Awaited<ReturnType<typeof handler>>;
      try {
        answer = await handler(ctx);
      } catch (caught) {
        // A refusal's details (a stale change's current dossier or draft) read as the caller's minor reads answers.
        const error = staleForMinor(caught, ctx.protocolMinor);
        if (!(error instanceof ApiError) || error.extra.details === undefined) throw error;
        const details = detailsForMinor(error.extra.details, ctx.protocolMinor);
        if (details === error.extra.details) throw error;
        throw new ApiError(error.code, error.message, { ...error.extra, details });
      }
      // A read answers only when Finance was still on after it read: switched off meanwhile, nothing it read leaves.
      // A change already committed while Finance was on, so its answer stands.
      if (endpoint.method === 'GET') await requireFinanceOn(ctx.services.db, ctx.access.burrow.id);
      return answer;
    },
    rest,
  );
}

/** How each Finance download still sending stops, per running server and box. */
const sending = new WeakMap<Services, Map<string, Set<() => void>>>();

/**
 * Says how a Finance download stops when the owner switches Finance off while it sends; call what it returns once the
 * download ended. Register before checking the switch: then either that check sees Finance off, or the switch-off
 * finds the download here.
 */
export function whenFinanceOff(services: Services, burrowId: string, stop: () => void): () => void {
  let boxes = sending.get(services);
  if (!boxes) {
    boxes = new Map();
    sending.set(services, boxes);
  }
  let stops = boxes.get(burrowId);
  if (!stops) {
    stops = new Set();
    boxes.set(burrowId, stops);
  }
  stops.add(stop);
  const own = stops;
  return () => {
    own.delete(stop);
    if (own.size === 0 && boxes.get(burrowId) === own) boxes.delete(burrowId);
  };
}

/** Stops every Finance download of the box; run once the switch-off committed. */
export function stopFinanceDownloads(services: Services, burrowId: string): void {
  for (const stop of [...(sending.get(services)?.get(burrowId) ?? [])]) stop();
}

/**
 * A part of Finance that a later build fills in: the owner and the switch are checked like everywhere, then it answers
 * `not_implemented` with `details.code: 'not_built'`.
 */
export function financeNotBuilt(endpoint: AnyEndpoint): RouteDef {
  return financeRoute(endpoint, async () => {
    throw financeError('not_built', 'This part of Finance isn’t ready yet.', { endpoint: endpoint.id });
  });
}

/** Tells the owner's apps which parts of Finance moved (on their own `me:` topic, never anyone else's). */
export function publishFinanceChanged(
  ctx: Pick<ApplyContext, 'publish'>,
  ownerId: string,
  administrationId: string | null,
  areas: readonly FinanceChangeArea[],
): void {
  ctx.publish(topics.me(ownerId), {
    type: 'finance.changed',
    administrationId: administrationId as never,
    areas: [...new Set(areas)],
  });
}
