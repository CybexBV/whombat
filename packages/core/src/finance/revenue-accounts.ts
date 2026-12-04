/**
 * What a revenue account tells the VAT limits about its lines, so they count only turnover that counts:
 * - whether it holds sales at all (interest and grants aren't sales: no KOR, no EU-KOR, never held for VAT);
 * - whether its exempt sales are of a kind the KOR counts (rent of property, financial and insurance services);
 * - whether it holds services (a service to a private customer abroad counts towards €10,000 only when it is digital).
 *
 * The account's Dutch reference chart code (RGS) says it when the owner or an import set one. Without one, an account
 * holds sales, except the chart template's own interest account as the template made it; its exempt sales and its
 * kind of supply can't be told apart, so they go on the lists to check. Whombat never guesses a code (chart-template).
 *
 * KOR's counted exemptions (belastingdienst.nl, KOR voorwaarden, read 2026-12-04,
 * https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden): exempt supplies of “onroerende
 * zaken, betaalmiddelen en effecten, financiële diensten en verzekeringsdiensten in Nederland” count; “overige
 * vrijgestelde omzet telt niet mee”. RGS codes (boekhoudplaza.nl, RGS 3.x, read 2026-12-04): `WOmz` netto-omzet,
 * `WOmzNod` opbrengsten uit het verlenen van diensten, `WOvbHuo` huurontvangsten, `WFbe` financiële baten en lasten.
 * Pure.
 */
import { chartTemplate } from './chart-template.js';

export interface RevenueAccountKind {
  /** The account holds sales (false: interest, grants and other income that isn't a supply). */
  sales: boolean;
  /** Its exempt sales are rent of property (counted for KOR). */
  exemptCounts: boolean;
  /** It holds services, not goods. */
  services: boolean;
}

/** A sales account whose kind of exemption and supply the books can't tell. */
export const UNTOLD_SALES_ACCOUNT: RevenueAccountKind = Object.freeze({
  sales: true,
  exemptCounts: false,
  services: false,
});

/** RGS groups of revenue that is turnover (netto-omzet) or rent received. */
const RGS_SALES_PREFIXES = ['WOmz', 'WOvbHuo'] as const;
const RGS_RENT_PREFIX = 'WOvbHuo';
const RGS_SERVICES_PREFIX = 'WOmzNod';

/** The template's revenue accounts that aren't sales (its interest account), by code and the name the template gave. */
const TEMPLATE_NON_SALES: ReadonlyMap<string, string> = new Map(
  chartTemplate('nl_small_business')
    .filter((a) => a.code === '8100')
    .map((a) => [a.code, a.name]),
);

/** What one revenue account tells (see the header). */
export function revenueAccountKind(
  account: { code: string; name: string; rgsCode: string | null } | null | undefined,
): RevenueAccountKind {
  if (!account) return UNTOLD_SALES_ACCOUNT;
  const rgs = account.rgsCode?.trim() ?? '';
  if (rgs !== '') {
    const sales = RGS_SALES_PREFIXES.some((p) => rgs.startsWith(p));
    return {
      sales,
      exemptCounts: rgs.startsWith(RGS_RENT_PREFIX),
      services: rgs.startsWith(RGS_SERVICES_PREFIX),
    };
  }
  if (TEMPLATE_NON_SALES.get(account.code) === account.name.trim()) {
    return { sales: false, exemptCounts: false, services: false };
  }
  return UNTOLD_SALES_ACCOUNT;
}
