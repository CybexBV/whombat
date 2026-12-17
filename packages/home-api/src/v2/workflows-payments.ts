/**
 * Home API 2.33: a charger's payment requests (`workflows.payments`), the owner's alone, on the home network or the
 * box's own Link, kept apart from every control.
 *
 * The Home box writes one request per closed, measured charging session, once, whatever restarts or repeats: the
 * session's energy from the charger's own counter times the price the owner set. A session it couldn't measure from one
 * continuous counter gets a `withheld` request with no energy and no amount: Home never bills an estimate. Home has no
 * payment or bank connection (`connection: 'none'`): the owner settles a request outside Home and marks it so, or
 * cancels it, and a withheld one can only be cancelled. Nothing here moves money, contacts a provider or sends a
 * command, and no control or charging decision reads a request.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Timestamp } from '../common.js';
import { PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import { ChargingItemId, unique, WorkflowRevision } from './workflows.js';
import { CHARGING_SETUP_LIMITS, Currency } from './workflows-charging.js';

/** The most requests the ledger keeps (settled and cancelled ones go first), and the most one page lists. */
export const WORKFLOW_PAYMENTS_MAX = 256;
export const WORKFLOW_PAYMENTS_PAGE_MAX = 64;

/** A request's id: the Home box's hash of the charger and session, so one session never has two. */
export const PaymentRequestId = z.string().regex(/^pay-[0-9a-f]{16}$/);
export type PaymentRequestId = z.infer<typeof PaymentRequestId>;
/** The session a request is for: the charger's id, its session count and when it opened. */
export const ChargingSessionId = z.string().regex(/^[a-z][a-z0-9-]{0,23}-[0-9]{1,9}-[0-9a-z]{1,12}$/);

export const PAYMENT_STATUSES = ['awaiting_review', 'withheld', 'settled_outside_home', 'cancelled'] as const;
export const PaymentStatus = z.enum(PAYMENT_STATUSES);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

/**
 * One request: the charger and session, how it stands, the measured energy and the amount in whole minor units (both
 * null when withheld, and why), the price it was made at, when it was made and closed, and the owner who closed it.
 */
export const PaymentRequestRow = z
  .strictObject({
    request: PaymentRequestId,
    charger: ChargingItemId,
    session: ChargingSessionId,
    status: PaymentStatus,
    energyKwh: z.number().min(0).max(CHARGING_SETUP_LIMITS.maxSessionKwh.max).nullable(),
    pricePerKwhMinor: z.int().min(0).max(CHARGING_SETUP_LIMITS.pricePerKwhMinor.max),
    currency: Currency,
    amountMinor: z.int().min(0).max(100_000_000).nullable(),
    withheld: z.literal('unmeasured').nullable(),
    created: Timestamp,
    closed: Timestamp.nullable(),
    closedBy: PersonId.nullable(),
  })
  .refine((r) => (r.energyKwh === null) === (r.amountMinor === null), 'an amount exactly with energy')
  .refine((r) => (r.withheld !== null) === (r.energyKwh === null), 'withheld exactly when unmeasured')
  .refine((r) => r.status !== 'withheld' || r.withheld !== null, 'a withheld request says why')
  .refine(
    (r) => r.withheld === null || r.status === 'withheld' || r.status === 'cancelled',
    'an unmeasured session is only withheld or cancelled',
  )
  .refine(
    (r) =>
      (r.status === 'settled_outside_home' || r.status === 'cancelled') ===
      (r.closed !== null && r.closedBy !== null),
    'closed exactly when settled or cancelled',
  );
export type PaymentRequestRow = z.infer<typeof PaymentRequestRow>;

export const WorkflowsPaymentsInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('list'),
    /** Only requests of these statuses; all when absent. */
    status: z.array(PaymentStatus).min(1).max(PAYMENT_STATUSES.length).refine(unique, 'each once').optional(),
    after: Cursor.optional(),
  }),
  /** Mark a request settled outside Home, or cancel it. A withheld request can only be cancelled. */
  z.strictObject({
    action: z.literal('close'),
    revision: WorkflowRevision,
    request: PaymentRequestId,
    decision: z.enum(['settled_outside_home', 'cancelled']),
  }),
]);
export type WorkflowsPaymentsInput = z.infer<typeof WorkflowsPaymentsInput>;

/**
 * Why nothing changed; `revision` is the one now: another route than the home network or the box's own Link (`route`);
 * a change since the revision named (`stale`); no such request (`unknown_request`); one closed already
 * (`already_closed`); settling a withheld request, which can only be cancelled (`withheld`); a ledger the box can't read,
 * which it never takes as empty (`ledger_unreadable`).
 */
export const WORKFLOW_PAYMENT_REFUSALS = [
  'route',
  'stale',
  'unknown_request',
  'already_closed',
  'withheld',
  'ledger_unreadable',
] as const;
export const WorkflowPaymentRefusal = z.enum(WORKFLOW_PAYMENT_REFUSALS);
export type WorkflowPaymentRefusal = z.infer<typeof WorkflowPaymentRefusal>;

export const WorkflowsPaymentsOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('requests'),
      revision: WorkflowRevision,
      /** Home has no payment connection: nothing is ever paid from here. */
      connection: z.literal('none'),
      requests: z.array(PaymentRequestRow).max(WORKFLOW_PAYMENTS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((o) => unique(o.requests.map((r) => r.request)), 'each request once')
    .refine((o) => unique(o.requests.map((r) => `${r.charger}/${r.session}`)), 'one request per session')
    .refine(fitsHomePage),
  z
    .strictObject({ status: z.literal('closed'), revision: WorkflowRevision, request: PaymentRequestRow })
    .refine((c) => c.request.closed !== null, 'closed now'),
  z.strictObject({ status: z.literal('refused'), why: WorkflowPaymentRefusal, revision: WorkflowRevision }),
]);
export type WorkflowsPaymentsOutput = z.infer<typeof WorkflowsPaymentsOutput>;

/**
 * What the Home box does with `close`, in this order: a revision changed since (`stale`); a ledger it can't read
 * (`ledger_unreadable`); no such request (`unknown_request`); closed already (`already_closed`); settling a withheld one
 * (`withheld`); else it closes it as decided. Closing sends nothing anywhere.
 */
export function paymentCloseCheck(
  input: {
    readonly revision: number;
    readonly request: string;
    readonly decision: 'settled_outside_home' | 'cancelled';
  },
  box: {
    readonly revision: number;
    readonly ledger: readonly { readonly request: string; readonly status: PaymentStatus }[] | null;
  },
):
  | { readonly do: 'close' }
  | { readonly do: 'refuse'; readonly why: Exclude<WorkflowPaymentRefusal, 'route'> } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  if (box.ledger === null) return { do: 'refuse', why: 'ledger_unreadable' };
  const r = box.ledger.find((x) => x.request === input.request);
  if (!r) return { do: 'refuse', why: 'unknown_request' };
  if (r.status === 'settled_outside_home' || r.status === 'cancelled')
    return { do: 'refuse', why: 'already_closed' };
  if (r.status === 'withheld' && input.decision !== 'cancelled') return { do: 'refuse', why: 'withheld' };
  return { do: 'close' };
}
