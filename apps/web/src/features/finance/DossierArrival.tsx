/**
 * A purchase invoice's page: the day it reached the business, which decides the VAT return its VAT goes in
 * (docs/architecture/finance.md, “VAT return: filed, settled, paid”). When only the day Whombat stored it says when it
 * came in, and that was after its VAT period ended, the page asks, with the day an upload was stored filled in (nothing
 * for a mail whose own date the mailbox couldn't give): until the owner says it, its draft waits (To do says so). So
 * does a draft that waits on a day already known, which the answer dates again. While Finance still looks up in the
 * mailbox when its mail came in, the page says so and asks nothing, but the owner may give the day themselves (a
 * lookup that keeps failing would otherwise hold the invoice for ever). Once known, it says the day and where it goes
 * in the books (on its invoice date when it arrived in the next fiscal year), and the owner can change it while it
 * isn't booked. Once booked nothing asks. A box at session minor 72.
 */
import { useFinanceChange, useFinanceDossierArrival } from '@whombat/client/finance/react';
import type { FinanceDossierArrival } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { fiscalYearOf } from '@whombat/core/finance';
import { CalendarClock } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { FinanceFormat } from './format';
import { fin, Refusal, today } from './parts';
import css from './VatFiling.module.css';

/**
 * What the card shows: nothing for an invoice that came in within its own period (unless the owner gave the day) or a
 * booked one whose day nobody gave, the question while the owner is asked and the document isn't booked, that Finance
 * still looks it up while it does, else the day.
 */
export function arrivalCard(
  a: Pick<FinanceDossierArrival, 'applies' | 'state' | 'byOwner'>,
  booked: boolean,
): 'none' | 'ask' | 'lookup' | 'said' {
  if (!a.applies || a.state === 'unknown' || (a.state === 'on_time' && !a.byOwner)) return 'none';
  if (a.state === 'ask') return booked ? 'none' : 'ask';
  if (a.state === 'looking_up') return booked ? 'none' : 'lookup';
  return 'said';
}

export function DossierArrival({
  burrow,
  dossierId,
  issueDate,
  fiscalYearStartMonth,
  booked,
  fmt,
}: {
  burrow: string;
  dossierId: string;
  issueDate: string | null;
  /** The business's: an arrival in a later fiscal year keeps its invoice date. */
  fiscalYearStartMonth: number;
  /** Booked already: the day can't change any more. */
  booked: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const read = useFinanceDossierArrival({ params: { burrow }, query: { dossierId } });
  const [editing, setEditing] = useState(false);
  const a = read.data;
  const card = a ? arrivalCard(a, booked) : 'none';
  if (!a || card === 'none') return null;
  const asking = card === 'ask' || (editing && !booked);
  const nextYear =
    a.arrivedOn !== null &&
    issueDate !== null &&
    fiscalYearOf(a.arrivedOn, fiscalYearStartMonth) > fiscalYearOf(issueDate, fiscalYearStartMonth);
  return (
    <section className={cx(fin.card, a.state === 'ask' && fin.qcard)} data-dossier-arrival={a.state}>
      <div className={fin.ch}>
        <span className={cx(fin.ic, a.state === 'ask' && fin.icWarn)}>
          <Icon icon={CalendarClock} size={18} />
        </span>
        <div>
          <h3>{t('fin.arr.title')}</h3>
        </div>
        {!asking && !booked ? (
          <div className={fin.chRight}>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-dossier-arrival-change=""
              onClick={() => setEditing(true)}
            >
              {t('fin.arr.change')}
            </button>
          </div>
        ) : null}
      </div>
      {asking ? (
        <ArrivalForm
          burrow={burrow}
          dossierId={dossierId}
          issueDate={issueDate}
          start={a.arrivedOn ?? a.suggested ?? ''}
          stored={a.suggested}
          asked={card === 'ask'}
          lookingUp={card === 'lookup'}
          fmt={fmt}
          onDone={() => setEditing(false)}
        />
      ) : card === 'lookup' ? (
        <p className={cx(fin.txt, css.pad)} data-dossier-arrival-lookup="">
          {t('fin.arr.lookup')}
        </p>
      ) : (
        <p className={cx(fin.txt, css.pad)}>
          {a.state === 'late' && a.arrivedOn && a.bookingDay
            ? nextYear
              ? t('fin.arr.nextYear', { day: fmt.dayShort(a.arrivedOn) })
              : t('fin.arr.late', { day: fmt.dayShort(a.arrivedOn), booked: fmt.dayShort(a.bookingDay) })
            : t('fin.arr.onTime', { day: fmt.dayShort(a.arrivedOn ?? '') })}
        </p>
      )}
    </section>
  );
}

function ArrivalForm({
  burrow,
  dossierId,
  issueDate,
  start,
  stored,
  asked,
  lookingUp,
  fmt,
  onDone,
}: {
  burrow: string;
  dossierId: string;
  issueDate: string | null;
  /** The day filled in: the one known, else the one offered; empty when nothing says when it came. */
  start: string;
  stored: string | null;
  /** Whombat asks (rather than the owner changing a day they gave). */
  asked: boolean;
  /** Finance still looks the day up in the mailbox, and the owner gives it meanwhile. */
  lookingUp: boolean;
  fmt: FinanceFormat;
  onDone: () => void;
}) {
  const { t } = fmt;
  const set = useFinanceChange(burrow, api.finance.dossierArrivalSet);
  const [day, setDay] = useState(start);
  const [problem, setProblem] = useState(false);
  const last = today();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!day || day > last || (issueDate !== null && day < issueDate)) return setProblem(true);
    setProblem(false);
    set.mutate({ body: { dossierId, arrivedOn: day } }, { onSuccess: onDone });
  };
  return (
    <form onSubmit={submit} className={cx(css.pad, css.asks)} data-dossier-arrival-form="">
      {stored ? (
        <p className={fin.txt}>{t('fin.arr.ask', { stored: fmt.dayShort(stored) })}</p>
      ) : asked ? (
        <p className={fin.txt} data-dossier-arrival-unknown="">
          {t('fin.arr.askUnknown')}
        </p>
      ) : lookingUp ? (
        <p className={fin.txt} data-dossier-arrival-lookup="">
          {t('fin.arr.lookup')}
        </p>
      ) : null}
      <div className={cx(fin.form, fin.flush)}>
        <div className={fin.fld}>
          <label htmlFor="fin-arrived-on">{t('fin.arr.day')}</label>
          <input
            id="fin-arrived-on"
            className={fin.inp}
            type="date"
            min={issueDate ?? undefined}
            max={last}
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
      </div>
      {problem ? <p className={fin.formError}>{t('fin.arr.range')}</p> : null}
      <Refusal error={set.error} />
      <div className={fin.modalActions}>
        <button type="submit" className={cx(fin.btn, fin.primary, fin.small)} disabled={set.isPending}>
          {set.isPending ? t('fin.saving') : t('fin.save')}
        </button>
      </div>
    </form>
  );
}
