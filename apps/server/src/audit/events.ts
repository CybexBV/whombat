/**
 * Appending signed events to a burrow's hash chain, and reading them back as `SignedEvent`s.
 *
 * Appends run inside the commit transaction while it holds the burrow's advisory lock
 * (`lockBurrow`), so `seq` assignment, `prevHash` lookup and the insert cannot race with another commit
 * in the same burrow (REFERENCE_NOTES §7). The lock is transaction-scoped: Postgres releases it on commit,
 * rollback and connection loss, so there is no exit path that leaks it.
 */
import {
  type AuditApprovalState,
  type AuditEvent,
  type ChainHead,
  type EventDraft,
  fingerprintOf,
  hashEnvelope,
  hexToBytes,
  type SignedEvent,
  verifyBytes,
} from '@whombat/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { events, principals } from '../db/schema/index';
import type { KeyCustody } from '../keys/custody';
import { iso, normalizeIso } from '../lib/time';
import { appendEventNative } from './sign';

/** Advisory lock class for burrow write serialization ("WHMB"). */
export const BURROW_LOCK_CLASS = 0x57484d42;

/** Takes the burrow's transaction-scoped advisory lock. Re-entrant within one transaction. */
export async function lockBurrow(tx: Tx, burrowId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${BURROW_LOCK_CLASS}::int, hashtext(${burrowId}))`);
}

export async function chainHead(db: Db, burrowId: string): Promise<ChainHead | null> {
  const [row] = await db
    .select({ seq: events.seq, hash: events.hash })
    .from(events)
    .where(eq(events.burrowId, burrowId))
    .orderBy(desc(events.seq))
    .limit(1);
  return row ?? null;
}

type EventRow = typeof events.$inferSelect;

/** Removes `undefined` members so the canonical envelope omits them. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

const appendListeners = new Set<(burrowId: string) => void>();

/** Counts appends performed without a caller-tracked chain head so transaction cursors re-read after them. */
let unmanagedAppends = 0;

/** Monotonic count of direct `appendSignedEvent` calls that did not supply a tracked `head`. */
export function unmanagedAppendCount(): number {
  return unmanagedAppends;
}

/** Calls `listener` with the burrow whenever an event is appended to its chain (before the insert). */
export function onEventAppended(listener: (burrowId: string) => void): () => void {
  appendListeners.add(listener);
  return () => appendListeners.delete(listener);
}

export interface AppendSignedEventOptions {
  /**
   * The burrow's current chain head as tracked inside the caller's locked transaction.
   * Pass `null` only after confirming the burrow has no events yet; omit to read the head from Postgres.
   */
  head?: ChainHead | null | undefined;
}

/**
 * Signs `draft` with the actor's custodied key and appends it after the current head.
 * The caller must hold the burrow lock (the commit pipeline takes it when the transaction starts).
 */
export async function appendSignedEvent(
  tx: Tx,
  custody: KeyCustody,
  draft: EventDraft,
  secretKeyEnc?: string,
  options?: AppendSignedEventOptions,
): Promise<SignedEvent> {
  let enc = secretKeyEnc;
  if (!enc) {
    const [actor] = await tx
      .select({ secretKeyEnc: principals.secretKeyEnc, burrowId: principals.burrowId })
      .from(principals)
      .where(eq(principals.id, draft.actorId));
    if (!actor) throw new Error(`Cannot sign: unknown principal ${draft.actorId}`);
    if (actor.burrowId !== draft.burrowId)
      throw new Error(`Cannot sign: ${draft.actorId} is in another burrow`);
    enc = actor.secretKeyEnc;
  }
  const secretKey = custody.decrypt(draft.actorId, enc);
  const hasHead = options?.head !== undefined;
  const head = hasHead ? (options.head ?? null) : await chainHead(tx, draft.burrowId);
  const clean = compact({ ...draft, createdAt: normalizeIso(draft.createdAt), payload: draft.payload ?? {} });
  const signed = appendEventNative(head, clean, secretKey);
  // What was read of the burrow's log before is out of date from this event on (whether it commits or not).
  if (!hasHead) unmanagedAppends += 1;
  for (const listener of appendListeners) listener(signed.burrowId);
  await tx.insert(events).values({
    id: signed.id,
    burrowId: signed.burrowId,
    seq: signed.seq,
    v: signed.v,
    prevHash: signed.prevHash,
    actorId: signed.actorId,
    type: signed.type,
    kind: signed.kind,
    text: signed.text,
    where: signed.where,
    keyUsed: signed.keyUsed ?? null,
    keyNote: signed.keyNote ?? null,
    onBehalfOf: signed.onBehalfOf ?? null,
    onBehalfOfId: signed.onBehalfOfId ?? null,
    aboutId: signed.aboutId ?? null,
    decided: signed.decided ?? null,
    approvalId: signed.approvalId ?? null,
    ref: signed.ref ?? null,
    payload: signed.payload,
    createdAt: new Date(signed.createdAt),
    hash: signed.hash,
    sig: signed.sig,
    signer: signed.signer,
  });
  return signed;
}

/** Rebuilds the signed event from its row (optional envelope fields are omitted when NULL). */
export function rowToSignedEvent(row: EventRow): SignedEvent {
  return compact({
    v: row.v as 1,
    id: row.id,
    burrowId: row.burrowId,
    seq: row.seq,
    prevHash: row.prevHash,
    actorId: row.actorId,
    type: row.type,
    kind: row.kind,
    text: row.text,
    where: row.where,
    keyUsed: row.keyUsed ?? undefined,
    keyNote: row.keyNote ?? undefined,
    onBehalfOf: row.onBehalfOf ?? undefined,
    onBehalfOfId: row.onBehalfOfId ?? undefined,
    aboutId: row.aboutId ?? undefined,
    decided: row.decided ?? undefined,
    approvalId: row.approvalId ?? undefined,
    ref: row.ref ?? undefined,
    payload: row.payload,
    createdAt: iso(row.createdAt),
    hash: row.hash,
    sig: row.sig,
    signer: row.signer,
  });
}

/** Read-model event: fingerprint, verification result and the live approval (Asks events). */
export function toAuditEvent(
  event: SignedEvent,
  verified: boolean,
  approval: AuditApprovalState | null,
): AuditEvent {
  return { ...event, fingerprint: fingerprintOf(event.signer), verified, approval };
}

export async function loadEventRow(db: Db, burrowId: string, id: string): Promise<EventRow | undefined> {
  const [row] = await db
    .select()
    .from(events)
    .where(and(eq(events.burrowId, burrowId), eq(events.id, id)));
  return row;
}

/** How many Ed25519 verdicts the log's lists keep (a few MB at most). */
export const SIGNATURE_VERDICTS_MAX = 10_000;

/** Ed25519 verdicts by `${hash}|${signature}|${publicKeyHex}`, least recently used first. */
const signatureVerdicts = new Map<string, boolean>();

/**
 * Whether `signature` is `publicKeyHex`'s Ed25519 signature over the hash bytes. The verdict is a pure function of the
 * three values, so lists of the log keep it: paging the same events again doesn't verify them again. The full chain
 * check (`audit.verify`, `verifyChain`) never reads this: it verifies every signature itself.
 */
export function verifySignature(hash: string, signature: string, publicKeyHex: string): boolean {
  const key = `${hash}|${signature}|${publicKeyHex}`;
  const known = signatureVerdicts.get(key);
  if (known !== undefined) {
    signatureVerdicts.delete(key);
    signatureVerdicts.set(key, known);
    return known;
  }
  let ok: boolean;
  try {
    ok = verifyBytes(signature, hexToBytes(hash), publicKeyHex);
  } catch {
    // A hash that isn't hex signs nothing.
    ok = false;
  }
  signatureVerdicts.set(key, ok);
  if (signatureVerdicts.size > SIGNATURE_VERDICTS_MAX) {
    const oldest = signatureVerdicts.keys().next().value;
    if (oldest !== undefined) signatureVerdicts.delete(oldest);
  }
  return ok;
}

/** Forgets every kept signature verdict (tests). */
export function clearSignatureVerdicts(): void {
  signatureVerdicts.clear();
}

/** How many signature verdicts are kept now (tests). */
export function signatureVerdictCount(): number {
  return signatureVerdicts.size;
}

/**
 * One event on its own, as a list of the log checks it on every read: the hash computed again from the envelope (so an
 * edited row never passes), the signer the actor's key, and the signature valid (`verifySignature`). The same verdict
 * as core's `verifyEvent(event, actorKey).ok`.
 */
export function verifyListedEvent(event: SignedEvent, actorKey: string | undefined): boolean {
  if (hashEnvelope(event) !== event.hash) return false;
  if (!actorKey || event.signer !== actorKey) return false;
  return verifySignature(event.hash, event.sig, event.signer);
}
