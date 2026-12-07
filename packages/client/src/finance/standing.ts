/**
 * Where a Finance document stands, in one plain sentence (Whombat finance.md, the document page): booked or not, in which
 * business, and the one thing left with its answers, e.g. “Booked in Voorbeeld B.V.. One thing isn’t clear: how it was paid.
 * Whombat didn’t find a payment of €41.50 to Voorbeeld Hosting in Voorbeeld B.V.’s bank statements (they go up to 3 December).”
 *
 * The words are fixed sentences filled in with exact facts the box sends (the amount, the party, the business, the
 * statements' last day), never a model's: they are always right, instant, translated and testable. Pure, so the web's
 * page and the phone's card for the same question say the same words.
 */
import type {
  DossierKind,
  DossierProblem,
  DossierStatus,
  FinanceDossierItem,
  FinanceDossierPaidBy,
  FinanceItemAsk,
  QuestionReason,
} from '@whombat/core';
import { bankLinePaidOn, readCardPayment } from '@whombat/core/finance';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { FINANCE_STANDING_WORDS } from '../i18n/messages/financeStanding';

/** What a document's page knows of it: the document itself, its draft as the page sees it, and a booked one's money. */
export interface StandingFacts {
  status: DossierStatus;
  kind: DossierKind;
  setAside?: boolean | undefined;
  beforeStart?: boolean | undefined;
  problem?: DossierProblem | null | undefined;
  /** A receipt the owner added that is typed before anything else. */
  typeFirst?: boolean | undefined;
  /** What its first open question is about. */
  reason: QuestionReason | null;
  /** The page asks which business it is for (none yet, or routing asks again). */
  asksBusiness: boolean;
  /** The page asks the day a purchase arrived before it books. */
  arrivalAsked: boolean;
  /** Every check of its fields passes. */
  checksOk: boolean;
  /** Its draft: *Approve and book* takes it (`bookable`), it waits on a problem or a look (`held`), or there is none. */
  draft: 'bookable' | 'held' | 'none';
  /** The business it is in, by name. */
  business: string | null;
  /** A booked document's money (from session minor 114); undefined from an older box. */
  item?: FinanceDossierItem | null | undefined;
}

/** A payment the bank shows that may be the one: its amount, the day the money went and whether a card paid it. */
export interface StandingLine {
  amount: number;
  currency: string;
  on: string;
  card: boolean;
}

/** Where it stands: the one thing that is left, with the facts its sentence names. */
export type DossierStanding =
  | {
      kind:
        | 'reading'
        | 'unreadable'
        | 'which_business'
        | 'copy'
        | 'type_receipt'
        | 'check_fields'
        | 'amounts'
        | 'vat'
        | 'paid_by_other'
        | 'credit_link'
        | 'arrival'
        | 'held'
        | 'no_draft';
    }
  | { kind: 'ready'; business: string }
  | {
      kind: 'how_paid';
      business: string;
      amount: number;
      currency: string;
      party: string | null;
      statementsThrough: string | null;
      said: FinanceItemAsk['said'] | null;
    }
  | { kind: 'looks_paid'; business: string; line: StandingLine }
  | { kind: 'payment_drafted' | 'not_paid_yet' | 'booked'; business: string }
  | { kind: 'paid'; business: string; on: string | null; by: FinanceDossierPaidBy | null };

/** What the question how it was paid says of the item: a payment that may be it, or that none was found. */
export function askStanding(ask: FinanceItemAsk, business: string): DossierStanding {
  if (ask.paidBy) {
    const card = readCardPayment(ask.paidBy.description);
    return {
      kind: 'looks_paid',
      business,
      line: {
        amount: Math.abs(ask.paidBy.amount),
        currency: ask.paidBy.currency,
        on: bankLinePaidOn(ask.paidBy),
        card: !!card,
      },
    };
  }
  return {
    kind: 'how_paid',
    business,
    amount: ask.open,
    currency: ask.currency,
    party: ask.counterpartyName?.trim() || null,
    statementsThrough: ask.statementsThrough ?? null,
    said: ask.said ?? null,
  };
}

/** A booked document: how it was paid, or what is left of its payment. */
function bookedStanding(business: string, item: FinanceDossierItem | null | undefined): DossierStanding {
  if (!item) return { kind: 'booked', business };
  if (item.ask) return askStanding(item.ask, business);
  if (item.open === 0) {
    if (item.paid) return { kind: 'paid', business, on: item.paid.on, by: item.paid.by };
    return item.paymentDrafted
      ? { kind: 'payment_drafted', business }
      : { kind: 'paid', business, on: null, by: null };
  }
  return { kind: 'not_paid_yet', business };
}

/** The question that names the one thing a document not booked yet waits for. */
const REASON_STANDING: Partial<Record<QuestionReason, DossierStanding['kind']>> = {
  unreadable: 'unreadable',
  choose_administration: 'which_business',
  possible_duplicate: 'copy',
  amounts_mismatch: 'amounts',
  unknown_vat: 'vat',
  paid_by_other: 'paid_by_other',
  credit_link: 'credit_link',
  check_fields: 'check_fields',
};

/**
 * Where a document stands, as its page says it first; null for what is put aside, set aside as before the books, a copy
 * or not an invoice, which the page's own notice says.
 */
export function dossierStanding(facts: StandingFacts): DossierStanding | null {
  if (facts.setAside || facts.beforeStart) return null;
  if (facts.status === 'not_invoice' || facts.status === 'duplicate') return null;
  const business = facts.business ?? '';
  if (facts.status === 'booked') return bookedStanding(business, facts.item);
  if (facts.status === 'new' && !facts.problem) return { kind: 'reading' };
  if (facts.problem || facts.status === 'error') return { kind: 'unreadable' };
  if (facts.asksBusiness) return { kind: 'which_business' };
  if (facts.typeFirst) return { kind: 'type_receipt' };
  const asked = facts.reason ? REASON_STANDING[facts.reason] : undefined;
  if (asked) return { kind: asked } as DossierStanding;
  if (facts.status === 'needs_review' || !facts.checksOk) return { kind: 'check_fields' };
  if (facts.arrivalAsked) return { kind: 'arrival' };
  if (facts.draft === 'bookable') return { kind: 'ready', business };
  if (facts.draft === 'held') return { kind: 'held' };
  return { kind: 'no_draft' };
}

/** How the app writes money and a day in its language. */
export interface StandingFormat {
  locale?: string | null | undefined;
  money: (cents: number, currency?: string | null) => string;
  day: (date: string) => string;
}

/** Its sentence: what it is (`lead`, “Booked in Voorbeeld B.V..”) and the one thing left (`rest`), each a whole sentence. */
export interface StandingWords {
  lead: string;
  rest: string;
}

/** The words of where it stands, filled in with its facts. */
export function standingWords(standing: DossierStanding, fmt: StandingFormat): StandingWords {
  const w = clientTree(fmt.locale, FINANCE_STANDING_WORDS);
  const notBooked = (rest: string): StandingWords => ({ lead: w.lead.notBooked, rest });
  switch (standing.kind) {
    case 'reading':
      return notBooked(w.rest.reading);
    case 'unreadable':
      return notBooked(w.rest.unreadable);
    case 'which_business':
      return notBooked(w.rest.whichBusiness);
    case 'copy':
      return notBooked(w.rest.copy);
    case 'type_receipt':
      return notBooked(w.rest.typeReceipt);
    case 'check_fields':
      return notBooked(w.rest.checkFields);
    case 'amounts':
      return notBooked(w.rest.amounts);
    case 'vat':
      return notBooked(w.rest.vat);
    case 'paid_by_other':
      return notBooked(w.rest.paidByOther);
    case 'credit_link':
      return notBooked(w.rest.creditLink);
    case 'arrival':
      return notBooked(w.rest.arrival);
    case 'held':
      return notBooked(w.rest.held);
    case 'no_draft':
      return notBooked(w.rest.noDraft);
    case 'ready':
      return { lead: interpolate(w.lead.ready, { business: standing.business }), rest: w.rest.ready };
  }
  const business = standing.business;
  const booked = interpolate(w.lead.booked, { business });
  switch (standing.kind) {
    case 'booked':
      return { lead: booked, rest: '' };
    case 'not_paid_yet':
      return { lead: booked, rest: w.rest.notPaidYet };
    case 'payment_drafted':
      return { lead: booked, rest: w.rest.paymentDrafted };
    case 'paid': {
      const lead =
        standing.by === 'own_money'
          ? w.lead.paidOwnMoney
          : standing.by === 'cash'
            ? w.lead.paidCash
            : standing.on
              ? w.lead.paidOn
              : w.lead.paid;
      return {
        lead: interpolate(lead, { business, day: standing.on ? fmt.day(standing.on) : '' }),
        rest: w.rest.nothingLeft,
      };
    }
    case 'looks_paid': {
      const { line } = standing;
      const looks = interpolate(line.card ? w.rest.looksLikeCard : w.rest.looksLike, {
        amount: fmt.money(line.amount, line.currency),
        day: fmt.day(line.on),
      });
      return { lead: booked, rest: `${w.rest.howPaid} ${looks}` };
    }
    case 'how_paid': {
      const why = standing.said
        ? w.rest.said[standing.said]
        : standing.statementsThrough
          ? interpolate(standing.party ? w.rest.notFound : w.rest.notFoundNoParty, {
              amount: fmt.money(standing.amount, standing.currency),
              party: standing.party ?? '',
              business,
              day: fmt.day(standing.statementsThrough),
            })
          : '';
      return { lead: booked, rest: [w.rest.howPaid, why].filter(Boolean).join(' ') };
    }
  }
}

/** The whole sentence, lead and rest, as one line (the phone's card). */
export function standingLine(standing: DossierStanding, fmt: StandingFormat): string {
  const { lead, rest } = standingWords(standing, fmt);
  return [lead, rest].filter(Boolean).join(' ');
}

/** The words of the one press that says a payment the bank shows is the one (“Yes, that’s it”). */
export function standingYes(locale?: string | null): string {
  return clientTree(locale, FINANCE_STANDING_WORDS).yes;
}
