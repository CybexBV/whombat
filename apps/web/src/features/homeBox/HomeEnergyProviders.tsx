import type { HomeEnergyProviderField } from '@whombat/client/home-box-app';
import type { HomeEnergyProviderState as Provider } from '@whombat/client/home-box-app/react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import ds from './HomeDiscovery.module.css';
import prices from './HomeEnergyPrices.module.css';
import s from './HomeEnergyProviders.module.css';

/** A separate editor: neither pressing Enter in a rate nor reviewing it submits the settings form. */
export function HomeEnergyProviders({ provider: p, replace }: { provider: Provider; replace: string }) {
  const w = p.words;
  const dateError = useId();
  const date = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const plan = useRef<HTMLHeadingElement>(null);
  const selected = !!p.selected;
  useEffect(() => {
    if (p.reviewing) title.current?.focus();
    else if (selected) plan.current?.focus();
    // Changing the date clears a pick. Leave focus on the date while the person is typing.
    else if (document.activeElement !== date.current) search.current?.focus();
  }, [selected, p.reviewing]);

  return (
    <div className={cx(ds.stack, s.editor)}>
      <div className={s.head}>
        <h3 ref={title} tabIndex={-1}>
          {p.reviewing ? w.reviewTitle : w.choose}
        </h3>
        <Button onClick={p.cancel} disabled={p.saving}>
          {w.cancel}
        </Button>
      </div>
      {p.reviewing ? (
        <p>{p.summary}</p>
      ) : (
        <div className={s.filters}>
          <label className={ds.field}>
            {w.date}
            <input
              ref={date}
              type="date"
              className={ds.input}
              aria-label={w.date}
              aria-invalid={!!p.dateError || undefined}
              aria-describedby={p.dateError ? dateError : undefined}
              disabled={p.saving}
              value={p.date}
              onChange={(event) => p.setDate(event.target.value)}
            />
            {p.dateError ? (
              <span id={dateError} className={ds.feedbackWarn} role="alert">
                {p.dateError}
              </span>
            ) : null}
          </label>
          {!p.selected ? (
            <label className={ds.field}>
              {w.search}
              <input
                ref={search}
                type="search"
                autoComplete="off"
                className={ds.input}
                value={p.search}
                disabled={p.saving}
                onChange={(event) => p.setSearch(event.target.value)}
              />
            </label>
          ) : (
            <Button onClick={p.clear} disabled={p.saving}>
              {w.change}
            </Button>
          )}
        </div>
      )}
      {p.status ? <p className={ds.muted}>{p.status}</p> : null}
      {p.current ? <p>{p.current}</p> : null}
      {p.replaces ? (
        <p className={ds.feedbackWarn} role="status">
          {replace}
        </p>
      ) : null}
      {p.loading ? <p role="status">{w.loading}</p> : null}
      {p.error ? (
        <div className={s.head}>
          <p role="alert" className={ds.feedbackWarn}>
            {p.error}
          </p>
          <Button onClick={p.refresh} disabled={p.loading || p.saving}>
            {w.refresh}
          </Button>
        </div>
      ) : null}
      {p.selected ? (
        <>
          <div className={s.plan}>
            <h4 ref={plan} tabIndex={-1}>
              {p.selected.title}
            </h4>
            <small>{p.selected.subtitle}</small>
          </div>
          <div className={s.columns}>
            {!p.reviewing ? <Fields p={p} /> : null}
            {p.preview ? (
              <div className={s.preview} aria-live="polite">
                <h4>{p.preview.title}</h4>
                <Rates rows={p.preview.rows} />
                <small>{p.preview.note}</small>
              </div>
            ) : null}
            <Rates rows={p.details} />
          </div>
          <div className={s.notes}>
            {p.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
          <div className={s.sources}>
            {p.sources.map((source) => (
              <div key={source.label}>
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.label}
                  <Icon icon={ExternalLink} size={14} />
                </a>
                <small>{source.detail}</small>
              </div>
            ))}
          </div>
          {p.problem ? (
            <p role="status" className={ds.feedbackWarn}>
              {p.problem}
            </p>
          ) : null}
          {p.reviewing ? (
            <>
              <p>{w.permission}</p>
              <div className={s.actions}>
                <Button disabled={p.saving} onClick={p.back}>
                  {w.back}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!p.canConfirm}
                  onClick={() => void p.confirm()}
                >
                  {p.saving ? w.saving : w.confirm}
                </Button>
              </div>
            </>
          ) : (
            <div className={s.actions}>
              <Button variant="primary" disabled={!p.canReview} onClick={p.review}>
                {w.review}
              </Button>
            </div>
          )}
        </>
      ) : !p.reviewing ? (
        <>
          {p.empty ? <p role="status">{p.empty}</p> : null}
          {p.results.length ? (
            <ul className={s.results}>
              {p.results.map(({ id, title, subtitle }) => (
                <li key={id}>
                  <button type="button" disabled={p.saving || p.loading} onClick={() => p.select(id)}>
                    <span>
                      <b>{title}</b>
                      <small>{subtitle}</small>
                    </span>
                    <Icon icon={ChevronRight} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div>
            <Button onClick={p.manual} disabled={!p.canManual}>
              {w.manual}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Rates({ rows }: { rows: Provider['details'] }) {
  return (
    <dl className={s.rates}>
      {rows.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Fields({ p }: { p: Provider }) {
  const fields = useRef<HTMLFieldSetElement>(null);
  const next = useRef<number | null>(null);
  // Optional fields appear above the toggle. Start at the first new control, including for keyboard users.
  useEffect(() => {
    if (p.advanced && next.current !== null) {
      fields.current?.children[next.current]?.querySelector('input')?.focus();
    }
    next.current = null;
  }, [p.advanced]);
  return (
    <fieldset className={cx(prices.fields, s.fields)} disabled={p.saving} ref={fields}>
      {p.fields.map((field) => (
        <Field key={field.key} field={field} change={p.change} />
      ))}
      {p.hasAdvanced ? (
        <Button
          aria-expanded={p.advanced}
          onClick={() => {
            if (!p.advanced) next.current = p.fields.length;
            p.toggleAdvanced();
          }}
        >
          {p.advanced ? p.words.hideAdvanced : p.words.advanced}
        </Button>
      ) : null}
    </fieldset>
  );
}

function Field({ field, change }: { field: HomeEnergyProviderField; change: Provider['change'] }) {
  const id = useId();
  const describedBy = [field.note && id, field.error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  const help = (
    <>
      {field.note ? <small id={id}>{field.note}</small> : null}
      {field.error ? (
        <small id={`${id}-error`} className={ds.feedbackWarn}>
          {field.error}
        </small>
      ) : null}
    </>
  );
  if (field.kind === 'choice') {
    return (
      <fieldset
        className={s.question}
        aria-describedby={describedBy}
        aria-invalid={!!field.error || undefined}
      >
        <legend>{field.label}</legend>
        <div className={s.options}>
          {field.options.map((option) => (
            <label key={option.value}>
              <input
                type="radio"
                name={id}
                value={option.value}
                checked={field.value === option.value}
                onChange={() => change(field.key, option.value)}
              />
              {option.label}
            </label>
          ))}
        </div>
        {help}
      </fieldset>
    );
  }
  if (field.kind === 'switch') {
    return (
      <label className={prices.choice}>
        <input
          type="checkbox"
          aria-label={field.label}
          aria-describedby={describedBy}
          checked={field.value}
          onChange={(event) => change(field.key, event.target.checked)}
        />
        <span>
          <b>{field.label}</b>
          {help}
        </span>
      </label>
    );
  }
  return (
    <label className={ds.field}>
      {field.label}
      <input
        type="text"
        inputMode={field.signed ? 'text' : 'decimal'}
        className={cx(ds.input, ds.inputMono)}
        aria-label={field.label}
        aria-invalid={!!field.error || undefined}
        aria-describedby={describedBy}
        value={field.value}
        onChange={(event) => change(field.key, event.target.value)}
      />
      {help}
    </label>
  );
}
