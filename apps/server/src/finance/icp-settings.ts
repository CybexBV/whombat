/**
 * Validation, normalization and minor-gating helpers for ICP cadence, yearly ICP permit, EU-KOR and EU distance-sales
 * settings on an administration (`finance_administrations`, migration `0102_finance_icp_kor`).
 */
import type { FinanceDate, JsonValue, VatPeriod } from '@whombat/core';
import { isEuCountry, isValidFinanceDate } from '@whombat/core/finance';
import { badRequest } from '../lib/errors';
import { readsFinanceIcp } from './views';

export const ICP_SETTING_FIELDS = [
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
] as const;

/** Administration fields whose change can alter Inbox items (`vat_threshold`, deadlines) or Overview items. */
export const HOME_REFRESH_ADMIN_FIELDS: ReadonlySet<string> = new Set([
  'startDate',
  'endedOn',
  'vatFiling',
  'vatPeriod',
  'formKind',
  'officialFiler',
  'vatSchemes',
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
]);

export interface IcpKorSettingValues {
  icpPeriod?: VatPeriod | null;
  icpYearlyPermit?: boolean;
  icpYearlyPermitDue?: FinanceDate | null;
  euKor?: boolean;
  euKorCountries?: string[];
  distanceSalesForeignVat?: boolean;
  distanceSalesOptedForeign?: boolean;
}

/**
 * Normalizes and validates ICP / EU-KOR / distance-sales settings against `current` stored values.
 * Enforces Belastingdienst rules (verified 2026-12-03):
 * - Yearly Opgaaf ICP requires a written Belastingdienst permit (`icpYearlyPermit: true`).
 * - `icpYearlyPermitDue` (the date the permit names, as entered) must be a real date and requires the permit.
 * - `euKorCountries` contains only other EU member states (excluding `NL`), deduplicated and sorted.
 */
export function resolveIcpKorSettings(
  current: {
    icpPeriod: VatPeriod | null;
    icpYearlyPermit: boolean | null;
    icpYearlyPermitDue: FinanceDate | null;
    euKor: boolean | null;
    euKorCountries: string[] | null;
    distanceSalesForeignVat: boolean | null;
    distanceSalesOptedForeign: boolean | null;
  },
  incoming: IcpKorSettingValues,
): IcpKorSettingValues {
  const out: IcpKorSettingValues = {};
  const nextPeriod = incoming.icpPeriod !== undefined ? incoming.icpPeriod : current.icpPeriod;
  const nextPermit =
    incoming.icpYearlyPermit !== undefined ? incoming.icpYearlyPermit : (current.icpYearlyPermit ?? false);
  let nextPermitDue =
    incoming.icpYearlyPermitDue !== undefined ? incoming.icpYearlyPermitDue : current.icpYearlyPermitDue;

  if (
    incoming.icpYearlyPermit === false &&
    incoming.icpYearlyPermitDue === undefined &&
    current.icpYearlyPermitDue !== null
  ) {
    nextPermitDue = null;
    out.icpYearlyPermitDue = null;
  }
  if (nextPeriod === 'year' && !nextPermit) {
    throw badRequest('Yearly Opgaaf ICP requires a written Belastingdienst permit.');
  }
  if (nextPermitDue !== null) {
    if (!nextPermit) {
      throw badRequest('A yearly ICP permit due date requires the yearly permit.');
    }
    if (!isValidFinanceDate(nextPermitDue)) {
      throw badRequest('The yearly ICP permit due date isn’t a real calendar date.');
    }
  }
  if (incoming.icpPeriod !== undefined) out.icpPeriod = incoming.icpPeriod;
  if (incoming.icpYearlyPermit !== undefined) out.icpYearlyPermit = incoming.icpYearlyPermit;
  if (incoming.icpYearlyPermitDue !== undefined) out.icpYearlyPermitDue = incoming.icpYearlyPermitDue;
  if (incoming.euKor !== undefined) out.euKor = incoming.euKor;
  // Choosing the customer's country's VAT below €10,000 means charging it: the choice turns it on, and turning it
  // off ends the choice too.
  if (incoming.distanceSalesForeignVat !== undefined)
    out.distanceSalesForeignVat = incoming.distanceSalesForeignVat;
  if (incoming.distanceSalesOptedForeign !== undefined) {
    out.distanceSalesOptedForeign = incoming.distanceSalesOptedForeign;
    if (incoming.distanceSalesOptedForeign && incoming.distanceSalesForeignVat === undefined) {
      out.distanceSalesForeignVat = true;
    }
  }
  if (
    out.distanceSalesForeignVat === false &&
    (out.distanceSalesOptedForeign || current.distanceSalesOptedForeign)
  ) {
    out.distanceSalesOptedForeign = false;
  }
  if (incoming.euKorCountries !== undefined) {
    const normalized: string[] = [];
    for (const raw of incoming.euKorCountries) {
      const code = raw.trim().toUpperCase();
      if (code === 'NL' || !isEuCountry(code)) {
        throw badRequest(`EU-KOR applies to other EU member states, not ${code || 'an empty country code'}.`);
      }
      normalized.push(code);
    }
    out.euKorCountries = [...new Set(normalized)].sort();
  }
  return out;
}

export function defaultIcpKorColumns(incoming: IcpKorSettingValues): {
  icpPeriod: VatPeriod | null;
  icpYearlyPermit: boolean;
  icpYearlyPermitDue: FinanceDate | null;
  euKor: boolean;
  euKorCountries: string[];
  distanceSalesForeignVat: boolean;
  distanceSalesOptedForeign: boolean;
} {
  const icpKor = resolveIcpKorSettings(
    {
      icpPeriod: null,
      icpYearlyPermit: false,
      icpYearlyPermitDue: null,
      euKor: false,
      euKorCountries: [],
      distanceSalesForeignVat: false,
      distanceSalesOptedForeign: false,
    },
    incoming,
  );
  return {
    icpPeriod: icpKor.icpPeriod ?? null,
    icpYearlyPermit: icpKor.icpYearlyPermit ?? false,
    icpYearlyPermitDue: icpKor.icpYearlyPermitDue ?? null,
    euKor: icpKor.euKor ?? false,
    euKorCountries: icpKor.euKorCountries ?? [],
    distanceSalesForeignVat: icpKor.distanceSalesForeignVat ?? false,
    distanceSalesOptedForeign: icpKor.distanceSalesOptedForeign ?? false,
  };
}

/** Strips minor-73 ICP/EU-KOR/distance-sales keys from administration change history for older apps. */
export function stripIcpHistoryFields(
  changed: Record<string, { from: JsonValue; to: JsonValue }>,
  protocolMinor?: number,
): void {
  if (readsFinanceIcp(protocolMinor)) return;
  for (const key of ICP_SETTING_FIELDS) delete changed[key];
}
