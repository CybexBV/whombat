/**
 * Which administration a document belongs to, decided from what the document itself says and never guessed. For a
 * purchase the buyer block counts, for a sale the seller block: a VAT id or registration id in the other block says
 * nothing about who the document is for. Strong evidence assigns; anything weaker, conflicting or missing asks the
 * owner, also when there is only one administration to choose from. Pure.
 *
 * Strong, in this order:
 * - the VAT id or registration id in our block matches exactly one administration (both, when both are there, must
 *   agree; a VAT id several administrations share, as in a fiscal unity, is narrowed down by the legal name). A
 *   business's VAT tax number counts as its VAT id: a BV's is the same `NL…B01`, and owners often fill in only one;
 * - the full legal name, or a former name the administration still had on the invoice date, plus a matching address
 *   (postcode, and the house number when both have one), unique.
 * - an address of an administration that lets its address decide (`matchByAddress`), unique, when no name on the
 *   document points to another administration: the owner chose that invoices sent there are its own.
 * - the full legal name with its legal form (`Voorbeeld B.V.`, never `Voorbeeld C.V.`), or a former name the
 *   administration still had then, unique, wherever the invoice was sent: suppliers often send a business's invoices
 *   to its owner's home, or to another of the owner's businesses in the same building. On a purchase it also decides
 *   when a VAT id or registration id on the invoice belongs to none of the owner's businesses (an older or unknown
 *   number Finance doesn't hold), while a known id of another business still asks;
 * - the legal name written without any form (`Voorbeeld`), unique, of a company (never a sole trader, whose name is a
 *   person's), unless the address is another administration's or an unknown id is on the document: mail that reaches
 *   the owner under one of their companies' names is that company's.
 * Weak, so the owner is asked: a trade name, a former name past its end date, a name with another legal form, an
 * address without a name.
 *
 * An address matches by its postcode and house number, the letter after the number too when both write one (`12G` is
 * not `12H`); without a postcode, by street, number and city.
 */

import type {
  DossierKind,
  FinanceDate,
  FinanceRouting,
  InvoiceFields,
  InvoiceParty,
  PostalAddress,
  RoutingRule,
} from '../domain/finance.js';
import {
  legalFormKey,
  legalFormOf,
  normalizeName,
  normalizePostcode,
  normalizeRegistrationId,
  normalizeVatId,
} from './fields.js';

/** What routing knows of an administration a document may go to. */
export interface RoutingAdministration {
  id: string;
  legalName: string;
  /** The legal form apart from the name (`B.V.`), for a legal name written without it. */
  legalForm?: string | null;
  formerNames: readonly { name: string; until: FinanceDate }[];
  tradeNames: readonly string[];
  vatId: string | null;
  /** The VAT tax number (omzetbelastingnummer); an invoice that names it names this business as its VAT id would. */
  vatTaxNumber?: string | null;
  registrationId: string | null;
  addresses: readonly PostalAddress[];
  /** Whether an invoice sent to one of its addresses is its own without naming it; off when left out. */
  matchByAddress?: boolean;
  /** Last day this business trades in Whombat; null/absent while active. */
  endedOn?: FinanceDate | null;
}

/**
 * Whether an administration is considered when routing a document dated `date`: always while active; once stopped,
 * only for documents dated on or before `endedOn` (an undated document is not considered once stopped).
 */
export function administrationActiveOn(
  admin: { endedOn?: FinanceDate | null },
  date: FinanceDate | null | undefined,
): boolean {
  if (!admin.endedOn) return true;
  return Boolean(date && date <= admin.endedOn);
}

/**
 * Whether a document dated `date` may still be an administration's, as the owner's consent to AI reading counts it:
 * always while active; once stopped, a document dated on or before `endedOn`, and an undated one too. Routing never
 * offers a stopped business an undated document (`administrationActiveOn`), yet a scan whose day nobody could read may
 * be its last invoice, so that business must have agreed before it goes to a model.
 */
export function administrationMayOwnOn(
  admin: { endedOn?: FinanceDate | null },
  date: FinanceDate | null | undefined,
): boolean {
  if (!admin.endedOn || !date) return true;
  return date <= admin.endedOn;
}

export interface RoutingInput {
  kind: DossierKind;
  fields: InvoiceFields;
  /** The invoice date; a former name counts only on or before its end date. The fields' issue date when left out. */
  date?: FinanceDate | null;
  /** The administrations allowed for the document's source. */
  administrations: readonly RoutingAdministration[];
}

/** The block that names us: the buyer on what we buy, the seller on what we sell. */
export function ourParty(kind: DossierKind): 'buyer' | 'supplier' | null {
  switch (kind) {
    case 'purchase_invoice':
    case 'purchase_credit_note':
    case 'receipt':
      return 'buyer';
    case 'sales_invoice':
    case 'sales_credit_note':
      return 'supplier';
    default:
      return null;
  }
}

/** The administration a routing assigned, or null when it asks. */
export function routedAdministration(routing: FinanceRouting): string | null {
  return routing.decision === 'assigned' && routing.candidates.length === 1
    ? (routing.candidates[0] ?? null)
    : null;
}

type NameMatch = 'legal' | 'former' | 'former_late' | 'trade' | null;

const clip = (value: string, max = 200) => (value.length > max ? value.slice(0, max) : value);

export function routeDossier(input: RoutingInput): FinanceRouting {
  const date = input.date ?? input.fields.issueDate;
  const admins = input.administrations.filter((a) => administrationActiveOn(a, date));
  const all = admins.map((a) => a.id);
  const side = ourParty(input.kind);
  if (admins.length === 0 || !side) return ask('no_evidence', all, []);

  const block: InvoiceParty = input.fields[side];
  const prefix = side;
  const role = side === 'buyer' ? 'buyer' : 'seller';
  const evidence: FinanceRouting['evidence'] = [];
  const note = (field: string, value: string | null | undefined) => {
    if (value && !evidence.some((e) => e.field === field)) evidence.push({ field, value: clip(value) });
  };

  const vat = normalizeVatId(block.vatId);
  const reg = normalizeRegistrationId(block.registrationId);
  const byVat = vat
    ? admins.filter((a) => normalizeVatId(a.vatId) === vat || normalizeVatId(a.vatTaxNumber) === vat)
    : null;
  const byReg = reg ? admins.filter((a) => normalizeRegistrationId(a.registrationId) === reg) : null;
  const name = normalizeName(block.name);
  const nameOf = (a: RoutingAdministration): NameMatch => nameMatch(name, a, date);
  const nameForm = legalFormOf(block.name);
  const byFullLegalName = nameForm
    ? admins.filter((a) => isFullName(nameOf(a)) && formOfName(name, a, date) === nameForm)
    : [];
  const strongName = admins.filter(
    (a) => isFullName(nameOf(a)) && addressMatches(block.address, a.addresses),
  );
  const ids = (list: readonly RoutingAdministration[]) => list.map((a) => a.id);
  const noteName = (a: RoutingAdministration | undefined) => {
    if (a && nameOf(a)) note(`${prefix}.name`, block.name);
    if (a && addressMatches(block.address, a.addresses)) {
      note(`${prefix}.address`, [block.address?.postcode, block.address?.street].filter(Boolean).join(' '));
    }
  };
  const noteIds = () => {
    if (byVat) note(`${prefix}.vatId`, block.vatId);
    if (byReg) note(`${prefix}.registrationId`, block.registrationId);
  };

  const idSets = [byVat, byReg].filter((s): s is RoutingAdministration[] => s !== null);
  if (idSets.some((s) => s.length === 0)) {
    const knownSets = idSets.filter((s) => s.length > 0);
    // A buyer's full legal name with its legal form decides over a VAT id or registration id Finance doesn't know
    // (an older or secondary number of that business), as long as no known id points to another business. Keep the
    // unknown id in the evidence so the owner can see it on the document.
    if (
      role === 'buyer' &&
      byFullLegalName.length === 1 &&
      knownSets.every((s) => s.includes(byFullLegalName[0] as RoutingAdministration))
    ) {
      const a = byFullLegalName[0] as RoutingAdministration;
      noteName(a);
      noteIds();
      return assigned('buyer_legal_name', a, evidence);
    }
    noteIds();
    // An identifier on the document that is none of ours: another company's, unless other evidence says it's ours.
    const matchedNames = role === 'buyer' ? byFullLegalName : [];
    const ours = unique([...idSets.flat(), ...strongName, ...matchedNames]);
    for (const a of unique([...strongName, ...matchedNames])) noteName(a);
    return ours.length > 0 ? ask('conflict', ids(ours), evidence) : ask('not_ours', all, evidence);
  }
  noteIds();

  if (idSets.length > 0) {
    const matched = (idSets[0] as RoutingAdministration[]).filter((a) => idSets.every((s) => s.includes(a)));
    if (matched.length === 0) return ask('conflict', ids(unique(idSets.flat())), evidence);
    if (strongName.length > 0 && !strongName.some((a) => matched.includes(a))) {
      for (const a of strongName) noteName(a);
      return ask('conflict', ids(unique([...matched, ...strongName])), evidence);
    }
    // Another business's full name with its legal form beside these ids, wherever it was sent: a supplier may keep one
    // business's VAT id under another's name (after a merger, say), so the owner says which.
    const namedOther = byFullLegalName.filter((a) => !matched.includes(a));
    if (namedOther.length > 0 && !matched.some((a) => isFullName(nameOf(a)))) {
      for (const a of namedOther) noteName(a);
      return ask('conflict', ids(unique([...matched, ...namedOther])), evidence);
    }
    if (matched.length === 1) {
      const rule: RoutingRule = byVat ? `${role}_vat_id` : `${role}_registration_id`;
      noteName(matched[0]);
      return assigned(rule, matched[0] as RoutingAdministration, evidence);
    }
    // A VAT id shared by several (a fiscal unity): the legal name, or a former one still valid, picks one.
    const named = matched.filter((a) => isFullName(nameOf(a)));
    if (named.length === 1) {
      const a = named[0] as RoutingAdministration;
      noteName(a);
      return assigned(nameRule(role, nameOf(a)), a, evidence);
    }
    return ask('several', ids(matched), evidence);
  }

  if (strongName.length === 1) {
    const a = strongName[0] as RoutingAdministration;
    noteName(a);
    return assigned(nameRule(role, nameOf(a)), a, evidence);
  }
  if (strongName.length > 1) {
    for (const a of strongName) noteName(a);
    return ask('several', ids(strongName), evidence);
  }
  // The address alone, where the owner let it decide; a name on the document that points elsewhere makes it a question.
  // A business that stopped before the document still counts as elsewhere: it can't take the document, but its name on
  // it says the document isn't the sister business's at the same address.
  if (role === 'buyer') {
    const byAddress = admins.filter((a) => a.matchByAddress && addressMatches(block.address, a.addresses));
    const named = input.administrations.filter((a) => nameOf(a) !== null);
    if (byAddress.length === 1 && named.every((a) => a === byAddress[0])) {
      const a = byAddress[0] as RoutingAdministration;
      noteName(a);
      return assigned('buyer_address', a, evidence);
    }
    // The full name with its legal form, sent elsewhere: the owner's home, or a sister business's unit in the same
    // building. The name is whom the invoice is to; the address only where the supplier sent it. A company's name
    // without any form counts too, but gives way to another business's address.
    const byName = nameForm
      ? byFullLegalName
      : admins.filter((a) => {
          if (!isFullName(nameOf(a))) return false;
          const own = formOfName(name, a, date);
          return own !== null && own !== SOLE_TRADER;
        });
    const addressed = admins.filter((a) => addressMatches(block.address, a.addresses));
    if (byName.length === 1 && (nameForm || addressed.every((a) => a === byName[0]))) {
      const a = byName[0] as RoutingAdministration;
      noteName(a);
      return assigned('buyer_legal_name', a, evidence);
    }
  }
  const weak = admins.filter((a) => nameOf(a) !== null || addressMatches(block.address, a.addresses));
  for (const a of weak) noteName(a);
  return weak.length > 0 ? ask('weak_only', ids(weak), evidence) : ask('no_evidence', all, evidence);
}

/** A sole trader's legal form as compared: its name is its owner's, which their personal bills carry too. */
const SOLE_TRADER = 'eenmanszaak';

function isFullName(match: NameMatch): boolean {
  return match === 'legal' || match === 'former';
}

function nameRule(role: 'buyer' | 'seller', match: NameMatch): RoutingRule {
  if (role === 'seller') return 'seller_legal_name_and_address';
  return match === 'former' ? 'former_name_and_address' : 'legal_name_and_address';
}

function nameMatch(name: string | null, a: RoutingAdministration, date: FinanceDate | null): NameMatch {
  if (!name) return null;
  if (normalizeName(a.legalName) === name) return 'legal';
  let late = false;
  for (const former of a.formerNames) {
    if (normalizeName(former.name) !== name) continue;
    if (date && date <= former.until) return 'former';
    late = true;
  }
  if (late) return 'former_late';
  if (a.tradeNames.some((t) => normalizeName(t) === name)) return 'trade';
  return null;
}

/**
 * The legal form of the administration's name the document's name is (its legal name, or a former name it still had
 * then): the one that name carries, else the administration's own.
 */
function formOfName(name: string | null, a: RoutingAdministration, date: FinanceDate | null): string | null {
  if (!name) return null;
  const own = (written: string) => legalFormOf(written) ?? legalFormKey(a.legalForm);
  if (normalizeName(a.legalName) === name) return own(a.legalName);
  const former = a.formerNames.find(
    (f) => normalizeName(f.name) === name && date !== null && date <= f.until,
  );
  return former ? own(former.name) : null;
}

/** The first number in a street line (`Voorbeeldstraat 12a` → `12`). */
function houseNumber(street: string | null | undefined): string | null {
  return street ? (/\d+/.exec(street)?.[0] ?? null) : null;
}

/** The letter or letters right after that number (`Voorbeeldstraat 12 a`, `12-A` → `a`), null without them. */
function houseLetter(street: string | null | undefined): string | null {
  const m = street ? /\d+\s*-?\s*([A-Za-z]{1,2})\b/.exec(street) : null;
  return m?.[1] ? m[1].toLowerCase() : null;
}

function streetName(street: string | null | undefined): string | null {
  return normalizeName(street?.replace(/\d.*$/, '') ?? null);
}

/**
 * Whether the document's address is one of the administration's: the same postcode (and house number, with the letter
 * after it, when both write one), or, without a postcode, the same street, number and city. Countries, when both say
 * one, must agree.
 */
export function addressMatches(
  doc: PostalAddress | null | undefined,
  known: readonly PostalAddress[],
): boolean {
  if (!doc) return false;
  const postcode = normalizePostcode(doc.postcode);
  const number = houseNumber(doc.street);
  const letter = houseLetter(doc.street);
  for (const a of known) {
    if (doc.country && a.country && doc.country !== a.country) continue;
    const theirNumber = houseNumber(a.street);
    if (number && theirNumber && number !== theirNumber) continue;
    const theirLetter = houseLetter(a.street);
    if (number && theirNumber && letter && theirLetter && letter !== theirLetter) continue;
    const theirPostcode = normalizePostcode(a.postcode);
    if (postcode && theirPostcode) {
      if (postcode === theirPostcode) return true;
      continue;
    }
    const street = streetName(doc.street);
    const city = normalizeName(doc.city);
    if (street && city && number && street === streetName(a.street) && city === normalizeName(a.city)) {
      if (theirNumber) return true;
    }
  }
  return false;
}

function unique<T>(list: readonly T[]): T[] {
  return [...new Set(list)];
}

function ask(
  reason: NonNullable<FinanceRouting['reason']>,
  candidates: string[],
  evidence: FinanceRouting['evidence'],
): FinanceRouting {
  return {
    decision: 'ask',
    rule: null,
    evidence: evidence.slice(0, 10),
    candidates: candidates.slice(0, 50),
    reason,
  };
}

function assigned(
  rule: RoutingRule,
  a: RoutingAdministration,
  evidence: FinanceRouting['evidence'],
): FinanceRouting {
  return { decision: 'assigned', rule, evidence: evidence.slice(0, 10), candidates: [a.id], reason: null };
}
