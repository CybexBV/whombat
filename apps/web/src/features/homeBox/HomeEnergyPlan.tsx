/** The resident's forecast and the owner's choice to use it for scheduling. */
import { useHomeEnergyPlan } from '@whombat/client/home-box-app/react';
import {
  BatteryMedium,
  Car,
  ChevronDown,
  ChevronUp,
  Droplet,
  Fan,
  RefreshCw,
  Thermometer,
} from 'lucide-react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { useDocumentVisible } from '../mobile/usePhoneSignIn';
import s from './HomeEnergyPlan.module.css';
import h from './HomeSection.module.css';

const icons = { ev: Car, battery: BatteryMedium, hot_water: Droplet, heating: Thermometer, cooling: Fan };

export function HomeEnergyPlan({ here, locale }: { here: HomeBoxHere; locale?: string | null }) {
  const plan = useHomeEnergyPlan(here, locale, useDocumentVisible());
  if (!plan) return null;
  const { words: w, view, warning, rows, dispatch } = plan;
  const costs = view?.costs;
  return (
    <section
      className={cx(h.card, s.plan)}
      aria-label={w.title}
      data-home-energy-plan={view?.state ?? 'waiting'}
    >
      <header className={s.head}>
        <div>
          <h2>{w.title}</h2>
          {view ? <small>{view.horizon}</small> : null}
        </div>
        <Button
          className={s.refresh}
          variant="ghost"
          aria-label={w.refresh}
          title={w.refresh}
          aria-busy={plan.refreshing}
          disabled={plan.refreshing}
          onClick={plan.refresh}
        >
          <Icon icon={RefreshCw} size={17} />
        </Button>
      </header>
      {warning ? (
        <p className={s.warn} role="status">
          {warning}
        </p>
      ) : null}
      {!view && !warning ? <p role="status">{w.loading}</p> : null}
      {view ? (
        <div className={cx(s.body, rows.length > 0 && s.columns)}>
          <div className={s.summary}>
            {view.state !== 'ready' ? (
              <strong className={s.warn}>{view.state === 'limited' ? w.limited : w.unavailable}</strong>
            ) : null}
            {costs ? (
              <>
                <dl className={s.costs}>
                  <div>
                    <dt>{w.planned}</dt>
                    <dd>{costs.planned}</dd>
                  </div>
                  <div>
                    <dt>{w.baseline}</dt>
                    <dd>{costs.baseline}</dd>
                  </div>
                </dl>
                <strong className={costs.higher ? s.warn : undefined}>{costs.difference}</strong>
              </>
            ) : null}
            {view.reasons.map((reason) => (
              <p key={reason}>{reason}</p>
            ))}
            {costs ? <small>{w.forecast}</small> : null}
            {costs && !rows.length ? <p>{w.empty}</p> : null}
          </div>
          {rows.length ? (
            <div className={s.timeline}>
              <ol>
                {rows.map((row) => (
                  <li key={row.key}>
                    {row.day ? <h3>{row.day}</h3> : null}
                    <div className={s.row}>
                      <span className={s.mark} aria-hidden="true">
                        <Icon icon={icons[row.kind]} size={17} />
                      </span>
                      <div>
                        <div className={s.line}>
                          <b>{row.title}</b>
                          <span>{row.range}</span>
                          {row.power ? <span>{row.power}</span> : null}
                        </div>
                        <small>{row.reason}</small>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
              {plan.toggle ? (
                <button
                  className={s.more}
                  type="button"
                  aria-expanded={plan.expanded}
                  onClick={plan.toggleRows}
                >
                  {plan.toggle}
                  <Icon icon={plan.expanded ? ChevronUp : ChevronDown} size={16} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {dispatch ? (
        <div className={s.scheduling}>
          <div role="status">
            <strong>{dispatch.title}</strong>
            <small>{dispatch.detail}</small>
            {dispatch.note ? <small className={s.warn}>{dispatch.note}</small> : null}
          </div>
          {dispatch.action ? <Button onClick={dispatch.review}>{dispatch.action}</Button> : null}
          {dispatch.question ? (
            <fieldset className={s.review} aria-label={dispatch.question}>
              <div aria-live="polite">
                <strong>{dispatch.question}</strong>
                <p>{dispatch.effect}</p>
                {dispatch.risk ? <p className={s.warn}>{dispatch.risk}</p> : null}
              </div>
              <div className={s.actions}>
                <Button onClick={dispatch.cancel}>{w.cancel}</Button>
                <Button variant="primary" onClick={dispatch.confirm}>
                  {dispatch.confirmLabel}
                </Button>
              </div>
            </fieldset>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
