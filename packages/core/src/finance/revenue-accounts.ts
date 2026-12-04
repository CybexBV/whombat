/**
 * What a revenue account tells the VAT limits about its lines, so they count only turnover that counts:
 * - whether it holds sales at all (interest and grants aren't sales: no KOR, no EU-KOR, never held for VAT), or can't
 *   tell (the template's other income without the owner's choice: listed to check, neither counted nor held);
 * - whether its exempt sales are of a kind the KOR counts (rent of property, financial and insurance services);
 * - what it supplies: goods and digital services sold to private customers elsewhere in the EU count towards
 *   €10,000, other services don't (they are taxed in the Netherlands); an account that doesn't say goes on the list to
 *   check and stays Dutch turnover.
 *
 * Who says it: the owner's choice in Settings → Accounts (`revenueKind`) first; else the account's Dutch reference
 * chart code (RGS), which only an import sets; else, for the chart template's interest account as the template made
 * it, not a sale, and for its other income account, can't tell. Any other account holds sales whose kind of exemption
 * and supply the books can't tell. Whombat never guesses a code (chart-template).
 *
 * KOR's counted exemptions (belastingdienst.nl, KOR voorwaarden, read 2026-12-04,
 * https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden): exempt supplies of “onroerende
 * zaken, betaalmiddelen en effecten, financiële diensten en verzekeringsdiensten in Nederland” count; “overige
 * vrijgestelde omzet telt niet mee”.
 * The €10,000 (belastingdienst.nl, Goederen aan particulieren in de EU, read 2026-12-04,
 * https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-goederen-eu-particulieren): goods sent to private
 * customers in another EU country, and digital services (“elektronische diensten, telecommunicatiediensten en radio-
 * en televisieomroepdiensten”); no other services.
 * RGS codes (boekhoudplaza.nl, RGS 3.x, read 2026-12-04): `WOmz` netto-omzet, `WOmzNop` geproduceerde goederen,
 * `WOmzNoh` handelsgoederen, `WOmzNod` diensten (digital or not, it doesn't say), `WOvbHuo` huurontvangsten. RGS has no
 * general code for financial or insurance turnover, so only the owner's choice tells it. Pure.
 */
import type { RevenueKind } from '../domain/finance.js';
import { chartTemplate } from './chart-template.js';

export interface RevenueAccountKind {
  /** The account holds sales (false: interest, grants and other income that isn't a supply). */
  sales: boolean;
  /** Its lines may not be sales and the books can't tell: listed to check, neither counted nor held. */
  unclear: boolean;
  /** Its exempt sales are rent of property or financial or insurance services (counted for KOR). */
  exemptCounts: boolean;
  /** Goods and digital services count towards €10,000, other services don't; null when the account doesn't say. */
  supply: 'goods' | 'digital' | 'services' | null;
  /** The account, for words that name it. */
  label?: { code: string; name: string } | undefined;
}

/** A sales account whose kind of exemption and supply the books can't tell. */
export const UNTOLD_SALES_ACCOUNT: RevenueAccountKind = Object.freeze({
  sales: true,
  unclear: false,
  exemptCounts: false,
  supply: null,
});

/** What each of the owner's choices tells. */
const BY_CHOICE: Readonly<Record<RevenueKind, Omit<RevenueAccountKind, 'label'>>> = {
  goods: { sales: true, unclear: false, exemptCounts: false, supply: 'goods' },
  services: { sales: true, unclear: false, exemptCounts: false, supply: 'services' },
  digital_services: { sales: true, unclear: false, exemptCounts: false, supply: 'digital' },
  rent: { sales: true, unclear: false, exemptCounts: true, supply: 'services' },
  financial: { sales: true, unclear: false, exemptCounts: true, supply: 'services' },
  not_sale: { sales: false, unclear: false, exemptCounts: false, supply: null },
};

/** RGS groups of revenue that is turnover (netto-omzet) or rent received. */
const RGS_SALES_PREFIXES = ['WOmz', 'WOvbHuo'] as const;
const RGS_RENT_PREFIX = 'WOvbHuo';
const RGS_GOODS_PREFIXES = ['WOmzNop', 'WOmzNoh'] as const;

/** The template's interest account (not a sale) and other income account (can't tell), by code and template name. */
type TemplateIncome = { name: string; kind: Omit<RevenueAccountKind, 'label'> };
const TEMPLATE_KINDS: Readonly<Record<string, Omit<RevenueAccountKind, 'label'>>> = {
  '8100': { ...UNTOLD_SALES_ACCOUNT, sales: false },
  '8900': { ...UNTOLD_SALES_ACCOUNT, unclear: true },
};
const TEMPLATE_INCOME: ReadonlyMap<string, TemplateIncome> = new Map(
  chartTemplate('nl_small_business').flatMap((a): [string, TemplateIncome][] => {
    const kind = TEMPLATE_KINDS[a.code];
    return kind ? [[a.code, { name: a.name, kind }]] : [];
  }),
);

/** What one revenue account tells (see the header). */
export function revenueAccountKind(
  account:
    | { code: string; name: string; rgsCode: string | null; revenueKind?: RevenueKind | null | undefined }
    | null
    | undefined,
): RevenueAccountKind {
  if (!account) return UNTOLD_SALES_ACCOUNT;
  const label = { code: account.code, name: account.name };
  if (account.revenueKind) return { ...BY_CHOICE[account.revenueKind], label };
  const rgs = account.rgsCode?.trim() ?? '';
  if (rgs !== '') {
    return {
      sales: RGS_SALES_PREFIXES.some((p) => rgs.startsWith(p)),
      unclear: false,
      exemptCounts: rgs.startsWith(RGS_RENT_PREFIX),
      supply: RGS_GOODS_PREFIXES.some((p) => rgs.startsWith(p))
        ? 'goods'
        : rgs.startsWith(RGS_RENT_PREFIX)
          ? 'services'
          : null,
      label,
    };
  }
  const template = TEMPLATE_INCOME.get(account.code);
  if (template && template.name === account.name.trim()) return { ...template.kind, label };
  return { ...UNTOLD_SALES_ACCOUNT, label };
}
