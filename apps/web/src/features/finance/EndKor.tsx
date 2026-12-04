/**
 * Ending KOR from the sale that takes turnover past €20,000 (`finance.korEnd`): the confirmation the VAT limits panel
 * and a held sales draft share. The box checks the crossing again as it stands and says why when it can't end KOR from
 * that day; it never answers “done” for a change that did nothing.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { shiftFinanceDay } from '@whombat/core/finance';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { FinanceModal, fin, Refusal } from './parts';

const f = api.finance;

export interface KorEnded {
  /** KOR's last day. */
  dayBefore: string;
  /** The first day with VAT: the crossing sale's day. */
  date: string;
  /** Purchase drafts made again with the VAT that can now be claimed back. */
  redrafted: number;
}

export function EndKorDialog({
  burrow,
  admin,
  day,
  fmt,
  onClose,
  onEnded,
}: {
  burrow: string;
  admin: FinanceAdministration;
  /** The crossing sale's day. */
  day: string;
  fmt: FinanceFormat;
  onClose: () => void;
  onEnded?: (ended: KorEnded) => void;
}) {
  const { t } = fmt;
  const end = useFinanceChange(burrow, f.korEnd);
  const dayBefore = shiftFinanceDay(day, -1);
  const confirm = () =>
    end.mutate(
      {
        params: { administrationId: admin.id },
        body: { expectedVersion: admin.version, crossingDay: day },
      },
      {
        onSuccess: (data) => {
          onEnded?.({ dayBefore, date: day, redrafted: data.redraftedDrafts });
          onClose();
        },
      },
    );
  return (
    <FinanceModal title={t('fin.thr.kor.endConfirmTitle', { date: fmt.day(day) })} onClose={onClose}>
      <p className={fin.txt}>
        {t('fin.thr.kor.endConfirmBody', { dayBefore: fmt.day(dayBefore), date: fmt.day(day) })}
      </p>
      <Refusal error={end.error} />
      <div className={fin.acts}>
        <button
          type="button"
          className={cx(fin.btn, fin.primary)}
          data-kor-end-confirm=""
          disabled={end.isPending}
          onClick={confirm}
        >
          {t('fin.thr.kor.endConfirmYes')}
        </button>
        <button type="button" className={fin.btn} onClick={onClose}>
          {t('fin.cancel')}
        </button>
      </div>
    </FinanceModal>
  );
}
