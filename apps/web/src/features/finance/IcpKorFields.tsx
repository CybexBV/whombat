/**
 * Settings → Finance → one business (`BusinessForm.tsx`, from `FINANCE_ICP_MINOR`): how often the Opgaaf ICP is filed,
 * the yearly permit and its date, EU-KOR and its countries, and whether the business charges the customer's country's
 * VAT on goods sent to private customers in the EU, apart from whether it chose that below €10,000. Each change counts
 * from the day the form names.
 */
import type { FinanceDate, VatPeriod } from '@whombat/core';
import { EU_COUNTRIES } from '@whombat/core/finance';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { fin } from './parts';

const OTHER_EU_COUNTRIES = [...EU_COUNTRIES].filter((c) => c !== 'NL').sort();

export interface IcpKorFieldValues {
  icpPeriod?: VatPeriod | null;
  icpYearlyPermit?: boolean;
  icpYearlyPermitDue?: FinanceDate | null;
  euKor?: boolean;
  euKorCountries?: string[];
  distanceSalesForeignVat?: boolean;
  distanceSalesOptedForeign?: boolean;
}

export function IcpKorFields({
  values,
  fmt,
  onChange,
}: {
  values: IcpKorFieldValues;
  fmt: FinanceFormat;
  onChange: (patch: Partial<IcpKorFieldValues>) => void;
}) {
  const { t } = fmt;
  const permit = values.icpYearlyPermit === true;
  const euKor = values.euKor === true;
  const countries = values.euKorCountries ?? [];
  // A business that chose the customer's country's VAT charges it.
  const foreignVat = values.distanceSalesForeignVat === true || values.distanceSalesOptedForeign === true;

  const toggleCountry = (code: string) => {
    const next = countries.includes(code) ? countries.filter((c) => c !== code) : [...countries, code].sort();
    onChange({ euKorCountries: next });
  };

  return (
    <>
      <div className={cx(fin.fld, fin.full)} data-business-icp-kor="">
        <span className={fin.fldLabel}>{t('fin.biz.icpPeriod')}</span>
        <select
          className={cx(fin.inp, fin.dateNarrow)}
          aria-label={t('fin.biz.icpPeriod')}
          data-icp-period=""
          value={values.icpPeriod ?? ''}
          onChange={(e) => {
            const v = e.target.value;
            onChange({ icpPeriod: v === '' ? null : (v as VatPeriod) });
          }}
        >
          <option value="">{t('fin.biz.icpPeriodDefault')}</option>
          <option value="month">{t('fin.icp.cadence.month')}</option>
          <option value="quarter">{t('fin.icp.cadence.quarter')}</option>
          <option value="year" disabled={!permit}>
            {t('fin.icp.cadence.year')}
          </option>
        </select>
        <div className={fin.hint}>{t('fin.biz.icpPeriodHint')}</div>
      </div>

      <div className={cx(fin.fld, fin.full)}>
        <label className={fin.checkLine}>
          <input
            type="checkbox"
            checked={permit}
            data-icp-yearly-permit=""
            onChange={(e) => {
              const checked = e.target.checked;
              onChange({
                icpYearlyPermit: checked,
                ...(!checked && values.icpPeriod === 'year' ? { icpPeriod: 'quarter' } : {}),
                ...(!checked ? { icpYearlyPermitDue: null } : {}),
              });
            }}
          />
          <span>{t('fin.biz.icpYearlyPermit')}</span>
        </label>
        <div className={fin.hint}>{t('fin.biz.icpYearlyPermitHint')}</div>
      </div>

      {permit ? (
        <div className={cx(fin.fld, fin.full)}>
          <span className={fin.fldLabel}>{t('fin.biz.icpYearlyPermitDue')}</span>
          <input
            className={cx(fin.inp, fin.dateNarrow)}
            type="date"
            aria-label={t('fin.biz.icpYearlyPermitDue')}
            data-icp-yearly-permit-due=""
            value={values.icpYearlyPermitDue ?? ''}
            onChange={(e) => onChange({ icpYearlyPermitDue: e.target.value || null })}
          />
          <div className={fin.hint}>{t('fin.biz.icpYearlyPermitDueHint')}</div>
        </div>
      ) : null}

      <div className={cx(fin.fld, fin.full)}>
        <label className={fin.checkLine}>
          <input
            type="checkbox"
            checked={euKor}
            data-eu-kor=""
            onChange={(e) => onChange({ euKor: e.target.checked })}
          />
          <span>{t('fin.biz.euKor')}</span>
        </label>
        <div className={fin.hint}>{t('fin.biz.euKorHint')}</div>
      </div>

      {euKor ? (
        <div className={cx(fin.fld, fin.full)} data-eu-kor-countries="">
          <span className={fin.fldLabel}>{t('fin.biz.euKorCountries')}</span>
          <div className={fin.inline}>
            {OTHER_EU_COUNTRIES.map((code) => {
              const active = countries.includes(code);
              return (
                <button
                  key={code}
                  type="button"
                  className={cx(fin.btn, fin.small, active && fin.primary)}
                  aria-pressed={active}
                  data-eu-kor-country-btn={code}
                  onClick={() => toggleCountry(code)}
                >
                  {code}
                </button>
              );
            })}
          </div>
          <div className={fin.hint}>{t('fin.biz.euKorCountriesHint')}</div>
        </div>
      ) : null}

      <div className={cx(fin.fld, fin.full)}>
        <label className={fin.checkLine}>
          <input
            type="checkbox"
            checked={foreignVat}
            data-distance-sales-foreign=""
            onChange={(e) =>
              // No longer charging it ends the choice too.
              onChange(
                e.target.checked
                  ? { distanceSalesForeignVat: true }
                  : { distanceSalesForeignVat: false, distanceSalesOptedForeign: false },
              )
            }
          />
          <span>{t('fin.biz.distanceSalesForeignVat')}</span>
        </label>
        <div className={fin.hint}>{t('fin.biz.distanceSalesForeignVatHint')}</div>
      </div>

      {foreignVat ? (
        <div className={cx(fin.fld, fin.full)}>
          <label className={fin.checkLine}>
            <input
              type="checkbox"
              checked={values.distanceSalesOptedForeign === true}
              data-distance-sales-opted=""
              onChange={(e) => onChange({ distanceSalesOptedForeign: e.target.checked })}
            />
            <span>{t('fin.biz.distanceSalesOptedForeign')}</span>
          </label>
          <div className={fin.hint}>{t('fin.biz.distanceSalesOptedForeignHint')}</div>
        </div>
      ) : null}
    </>
  );
}
