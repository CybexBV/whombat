/**
 * Whether an audit file is the chosen business's own (docs/architecture/finance.md, Imports), checked on the preview
 * and again when the import runs, so one business's file never lands in another's books or figures.
 *
 * - The currency the file is in must be the business's own. A file that names no currency is read as euros, so it
 *   goes only into books kept in euros.
 * - Each identifier that both sides give must agree: the KVK number (eight digits) and the VAT id (the business's
 *   current one, its VAT number, or one it had before). A Dutch VAT number written without its `NL` counts as a VAT
 *   id. An identifier the file leaves out, or writes in a shape that isn't one (a fiscal number where the VAT id goes),
 *   is not a mismatch: nothing is compared.
 * - Only when no identifier could be compared does the name decide: the file's company name must be the business's
 *   legal name, its short name, a trade name or a former name.
 * - A file that gives nothing to compare (no identifier both sides have, and no name) is refused: it could be any
 *   business's.
 *
 * Pure.
 */
import type { ImportProblem } from '@whombat/core';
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
  /** The VAT ids it had before its current one. */
  earlierVatIds: readonly (string | null)[];
}

const KVK = /^\d{8}$/;
/** A Dutch VAT number as some packages write it, without the country: `000099998B57`. */
const DUTCH_VAT_NUMBER = /^\d{9}B\d{2}$/;

/** A VAT id without its country, so `NL000099998B57` and `000099998B57` are the same number. */
const bare = (id: string) => id.replace(/^[A-Z]{2}(?=\d)/, '');

export function companyProblems(
  file: Pick<XafFile, 'header' | 'company' | 'problems'>,
  business: BusinessIdentity,
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  // The reader takes a file without a currency in euros (two decimals), so that is the currency it is in.
  const currency = file.header.currency ?? 'EUR';
  if (currency !== business.baseCurrency)
    problems.push({ code: 'other_currency', at: `currency ${currency}`, blocking: true });

  let compared = false;
  const fileKvk = normalizeRegistrationId(file.company.registrationId);
  const ownKvk = normalizeRegistrationId(business.registrationId);
  if (fileKvk && ownKvk && KVK.test(fileKvk) && KVK.test(ownKvk)) {
    compared = true;
    if (fileKvk !== ownKvk)
      problems.push({ code: 'other_administration', at: 'company registration id', blocking: true });
  }

  const fileVat = normalizeVatId(file.company.vatId);
  const ownVat = [business.vatId, business.vatTaxNumber, ...business.earlierVatIds]
    .map((v) => normalizeVatId(v))
    .filter((v): v is string => v !== null);
  if (fileVat && (isVatIdFormat(fileVat) || DUTCH_VAT_NUMBER.test(fileVat)) && ownVat.length > 0) {
    compared = true;
    if (!ownVat.some((v) => bare(v) === bare(fileVat)))
      problems.push({ code: 'other_administration', at: 'company VAT id', blocking: true });
  }

  if (compared) return problems;
  const fileName = normalizeName(file.company.name);
  if (!fileName) {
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
