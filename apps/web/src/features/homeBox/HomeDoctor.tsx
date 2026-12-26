/** Rooms always offers the owner a check, including when every device is responding. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeDoctorCard, useHomeDoctor } from '@whombat/client/home-box-app/react';
import { Activity, ChevronDown, ChevronUp, CircleAlert, CircleCheck, Clock3, RefreshCw } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import d from './HomeDoctor.module.css';
import s from './HomeSection.module.css';

export function HomeDoctor({ o }: { o: HomeViewOptions }) {
  const card = useHomeDoctor(useHomeBoxHere(), o);
  if (!card) return null;
  const { w, expanded, view } = card;
  return (
    <section className={cx(s.card, d.doctor)} aria-label={w.title} data-home-doctor="">
      <button
        type="button"
        className={cx(s.lr, s.click, d.toggle)}
        aria-expanded={expanded}
        onClick={card.toggle}
      >
        <span className={s.ic}>
          <Icon icon={Activity} size={18} />
        </span>
        <span className={s.tx}>
          <b>{w.title}</b>
          <small>{card.lead}</small>
        </span>
        <Icon icon={expanded ? ChevronUp : ChevronDown} size={18} />
      </button>
      {expanded ? (
        <>
          <div className={d.lines} role="status">
            {view?.warnings.map((line) => (
              <span className={d.warn} key={line}>
                {line}
              </span>
            ))}
            {card.progress && !card.selected ? <span>{card.progress}</span> : null}
            {view?.clear && !card.progress ? <span className={d.ok}>{w.none}</span> : null}
          </div>
          {card.refreshHere ? (
            <div className={d.summary}>
              <Refresh card={card} />
            </div>
          ) : null}
          {view?.rows.map((row) => (
            <Incident key={row.id} row={row} card={card} />
          ))}
        </>
      ) : null}
    </section>
  );
}

function Refresh({ card }: { card: HomeDoctorCard }) {
  return (
    <div className={d.check}>
      <button type="button" className={cx(s.btn, d.refresh)} disabled={card.reading} onClick={card.refresh}>
        <Icon icon={RefreshCw} />
        {card.refreshLabel}
      </button>
      {card.selected && card.progress ? (
        <span role="status">{card.progress}</span>
      ) : (
        <span>{card.w.readOnly}</span>
      )}
    </div>
  );
}

type Row = NonNullable<HomeDoctorCard['view']>['rows'][number];
const mark = { open: CircleAlert, watching: Clock3, recovered: CircleCheck };

function Incident({ row, card }: { row: Row; card: HomeDoctorCard }) {
  const { w } = card;
  const expanded = card.selected === row.id;
  return (
    <div className={d.incident} data-home-doctor-state={row.status}>
      <button
        type="button"
        className={cx(s.lr, s.click, d.toggle)}
        aria-expanded={expanded}
        disabled={card.reading}
        onClick={() => card.select(row.id)}
      >
        <span className={s.tx}>
          <span className={d.meta}>
            <span
              className={cx(d.status, row.status === 'open' && d.warn, row.status === 'recovered' && d.ok)}
            >
              <Icon icon={mark[row.status]} size={15} />
              {row.label}
            </span>
            {row.detail}
          </span>
          <b>{row.title}</b>
        </span>
        <Icon icon={expanded ? ChevronUp : ChevronDown} size={18} />
      </button>
      {expanded ? (
        <div className={d.details}>
          <div>
            <p>{row.explanation}</p>
            <h4>{w.evidence}</h4>
            <p>{row.first}</p>
            {row.evidence.length ? (
              <ul>
                {row.evidence.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p>{w.noEvidence}</p>
            )}
            <h4>{w.impact}</h4>
            <p>{row.impact}</p>
          </div>
          <div className={d.next}>
            {row.steps.length ? (
              <>
                <h4>{w.steps}</h4>
                <ol>
                  {row.steps.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
              </>
            ) : null}
            <h4>{w.verify}</h4>
            <p>{row.verification}</p>
            <Refresh card={card} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
