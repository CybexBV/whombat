/**
 * Whether an audit file is the chosen business's own (docs/architecture/finance.md, Imports), checked on the preview
 * and again when the import runs, so one business's file never lands in another's books or figures.
 *
 * - The currency the file is in must be the business's own. A file without a currency element is read as euros, so
 *   it goes only into books kept in euros. One it gives but that can't be read (an empty one too) the reader refuses
 *   itself, so there is no currency to compare then.
 * - Each identifier that both sides give must agree: the KVK number (eight digits) and the VAT id. The VAT id is
 *   compared whole, country included; a Dutch VAT number written without its `NL` is read with it. It may be the
 *   business's current VAT id or VAT number, or one it had on a day of the file's year (the change history says
 *   which); one it had only outside that year doesn't count. An identifier the file leaves out, or writes in a shape
 *   that isn't one (a fiscal number where the VAT id goes), is not a mismatch: nothing is compared.
 * - A VAT id another business of the box also has (a fiscal unity) says nothing about which of them the file is. With
 *   no KVK number compared, the name decides then, as it does when no identifier could be compared: the file's company
 *   name must be the business's legal name, its short name, a trade name or a former name.
 * - A file that gives nothing to compare (no identifier both sides have, and no name) is refused: it could be any
 *   business's.
 *
 * Pure.
 */
import type { FinanceDate, ImportProblem } from '@whombat/core';
import { isVatIdFormat, normalizeName, normalizeRegistrationId, normalizeVatId } from '@whombat/core/finance';
import type { XafFile } from '../formats/xaf';

/** What the check knows of the business the file is imported into. */
export interface BusinessIdentity {
  name: string;
  legalName: string;
  tradeNames: readonly string[];
  formerNames: readonly { name: string }[];
  registrationId: string | null;
  vatId: string | null;
  vatTaxNumber: string | null;
  baseCurrency: string;
  /** The VAT ids it had before its current one, each with the day it held until, oldest first. */
  earlierVatIds: readonly { vatId: string | null; until: FinanceDate }[];
  /** The VAT ids the box's other businesses have or had. */
  othersVatIds: readonly (string | null)[];
}

const KVK = /^\d{8}$/;
/** A Dutch VAT number as some packages write it, without the country: `000099998B57`. */
const DUTCH_VAT_NUMBER = /^\d{9}B\d{2}$/;

/** A VAT id whole, with a Dutch VAT number written without its country read as the Dutch VAT id it is. */
export function fullVatId(value: string | null | undefined): string | null {
  const id = normalizeVatId(value);
  if (!id) return null;
  return DUTCH_VAT_NUMBER.test(id) ? `NL${id}` : id;
}

/**
 * The VAT ids a business had on some day from `from` to `to`: its current one from its last change on, each earlier
 * one over the days it held. Without the file's days, only the current one.
 */
export function vatIdsDuring(
  business: Pick<BusinessIdentity, 'vatId' | 'earlierVatIds'>,
  from: FinanceDate | null,
  to: FinanceDate | null,
): (string | null)[] {
  const spans = business.earlierVatIds;
  const last = spans.at(-1);
  if (!from || !to) return [business.vatId];
  const out: (string | null)[] = [];
  let since: FinanceDate | null = null;
  for (const span of spans) {
    // Held from the day before's change (or always) until the day of the next one.
    if ((since === null || since <= to) && from < span.until) out.push(span.vatId);
    since = span.until;
  }
  if (!last || last.until <= to) out.push(business.vatId);
  return out;
}

export function companyProblems(
  file: Pick<XafFile, 'header' | 'company' | 'problems'>,
  business: BusinessIdentity,
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  // The reader takes a file without a currency in euros (two decimals), so that is the currency it is in. One the file
  // gives but the reader couldn't read is no euros: the reader's own problem refuses the file.
  const unread = file.problems.some((p) => p.code === 'unreadable' && p.at === 'header currency');
  const currency = file.header.currency ?? (unread ? null : 'EUR');
  if (currency !== null && currency !== business.baseCurrency)
    problems.push({ code: 'other_currency', at: `currency ${currency}`, blocking: true });

  let compared = false;
  let kvkCompared = false;
  const fileKvk = normalizeRegistrationId(file.company.registrationId);
  const ownKvk = normalizeRegistrationId(business.registrationId);
  if (fileKvk && ownKvk && KVK.test(fileKvk) && KVK.test(ownKvk)) {
    compared = true;
    kvkCompared = true;
    if (fileKvk !== ownKvk)
      problems.push({ code: 'other_administration', at: 'company registration id', blocking: true });
  }

  const fileVat = fullVatId(file.company.vatId);
  const ownVat = [
    ...vatIdsDuring(business, file.header.startDate, file.header.endDate),
    business.vatTaxNumber,
  ]
    .map(fullVatId)
    .filter((v): v is string => v !== null);
  let shared = false;
  if (fileVat && isVatIdFormat(fileVat) && ownVat.length > 0) {
    compared = true;
    if (!ownVat.includes(fileVat))
      problems.push({ code: 'other_administration', at: 'company VAT id', blocking: true });
    else shared = business.othersVatIds.map(fullVatId).includes(fileVat);
  }

  // A VAT id the business shares with another names neither: the KVK number or the name must say which.
  if (compared && !(shared && !kvkCompared)) return problems;
  const fileName = normalizeName(file.company.name);
  if (!fileName) {
    if (shared) {
      problems.push({ code: 'other_administration', at: 'company name', blocking: true });
      return problems;
    }
    // The reader already says so when the file has no company at all.
    if (!file.problems.some((p) => p.code === 'missing_field' && p.at === 'company'))
      problems.push({ code: 'missing_field', at: 'company', blocking: true });
    return problems;
  }
  const names = [
    business.legalName,
    business.name,
    ...business.tradeNames,
    ...business.formerNames.map((f) => f.name),
  ].map((n) => normalizeName(n));
  if (!names.includes(fileName))
    problems.push({ code: 'other_administration', at: 'company name', blocking: true });
  return problems;
}

/**
 * Why a CSV that names a company isn't the chosen business's (a CSV that names none is the business it was uploaded
 * for). A KVK number or a VAT id the file gives must be the business's own (a VAT id: one it had on a day of `span`,
 * the days the file is about, or its VAT number); a VAT id it shares with another business of the box decides
 * nothing. When no identifier could be compared, a name the file gives must be one of the business's names. Something
 * the business doesn't know (no KVK number of its own) is not a mismatch. Pure.
 */
export function csvCompanyProblems(
  company: { name: string | null; vatId: string | null; registrationId: string | null },
  business: BusinessIdentity,
  span: { from: FinanceDate; to: FinanceDate },
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  let compared = false;
  const fileKvk = normalizeRegistrationId(company.registrationId);
  const ownKvk = normalizeRegistrationId(business.registrationId);
  if (fileKvk && ownKvk && KVK.test(fileKvk) && KVK.test(ownKvk)) {
    compared = true;
    if (fileKvk !== ownKvk)
      problems.push({ code: 'other_administration', at: 'company registration id', blocking: true });
  }
  const fileVat = fullVatId(company.vatId);
  const ownVat = [...vatIdsDuring(business, span.from, span.to), business.vatTaxNumber]
    .map(fullVatId)
    .filter((v): v is string => v !== null);
  if (fileVat && isVatIdFormat(fileVat) && ownVat.length > 0) {
    if (!ownVat.includes(fileVat)) {
      compared = true;
      problems.push({ code: 'other_administration', at: 'company VAT id', blocking: true });
    } else if (!business.othersVatIds.map(fullVatId).includes(fileVat)) compared = true;
  }
  const fileName = normalizeName(company.name);
  if (compared || !fileName) return problems;
  const names = [
    business.legalName,
    business.name,
    ...business.tradeNames,
    ...business.formerNames.map((f) => f.name),
  ].map((n) => normalizeName(n));
  if (!names.includes(fileName))
    problems.push({ code: 'other_administration', at: 'company name', blocking: true });
  return problems;
}
