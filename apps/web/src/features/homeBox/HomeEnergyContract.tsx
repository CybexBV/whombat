import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  HOME_ENERGY_EXPORT_FIELDS,
  HOME_ENERGY_IMPORT_FIELDS,
  type HomeEnergyContractField,
  type HomeEnergyContractForm,
  homeEnergyPricesWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import { useHomeEnergyContract } from '@whombat/client/home-box-app/react';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HomeContractAdvisor } from './HomeContractAdvisor';
import ds from './HomeDiscovery.module.css';
import en from './HomeEnergy.module.css';
import s from './HomeEnergyPrices.module.css';
import { HomeEnergyProviders } from './HomeEnergyProviders';

/** This form only saves switches and, when requested, one dated entry. The meter and gas settings are separate. */
export function HomeEnergyContract({
  here,
  today,
  o,
  onClose,
  onSaving,
}: {
  here: HomeBoxHere;
  today: string;
  o: HomeViewOptions;
  onClose: () => void;
  onSaving: (saving: boolean) => void;
}) {
  const state = useHomeEnergyContract(here.app, {
    box: here.box,
    version: here.version,
    role: here.role,
    connected: here.state.phase === 'open',
    today,
    locale: o.locale,
  });
  const { words: w, form, edit, field, versions, provider: p } = state;
  useLayoutEffect(() => {
    if (!state.saving) return;
    onSaving(true);
    return () => onSaving(false);
  }, [state.saving, onSaving]);
  const root = useRef<HTMLFormElement>(null);
  const versionsHeading = useRef<HTMLHeadingElement>(null);
  const wasPicking = useRef(false);
  const errorId = useId();
  const downloadsNote = useId();
  const controlNote = useId();
  useEffect(() => {
    if (field) root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [field]);
  const mode = form?.mode;
  useEffect(() => {
    if (mode === 'set' || mode === 'end')
      root.current?.querySelector<HTMLInputElement>('input[type=date]')?.focus();
    else if (wasPicking.current && !p.open) versionsHeading.current?.focus();
    wasPicking.current = p.open;
  }, [mode, p.open]);

  if (!state.allowed) return null;
  if (state.advisor.open) return <HomeContractAdvisor state={state.advisor} />;
  if (p.open) return <HomeEnergyProviders provider={p} replace={w.replace} />;
  const close = (
    <Button disabled={state.saving} onClick={onClose}>
      {homeEnergyWords(o.locale).settings.close}
    </Button>
  );
  if (!form)
    return (
      <div className={ds.stack}>
        {state.loading ? <p role="status">{w.load}</p> : null}
        {state.error ? (
          <p role="alert" className={ds.feedbackWarn}>
            {state.error}
          </p>
        ) : null}
        <div className={ds.rowActions}>
          {close}
          {state.error ? (
            <Button onClick={state.refresh}>{homeEnergyPricesWords(o.locale).refresh}</Button>
          ) : null}
        </div>
      </div>
    );

  const invalid = (key: HomeEnergyContractField | 'effectiveFrom' | 'supplier') => ({
    'aria-label': key === 'effectiveFrom' ? w.startDate : w[key],
    'aria-invalid': field === key || undefined,
    'aria-describedby': field === key ? errorId : undefined,
  });
  const issue = (name: keyof HomeEnergyContractForm) =>
    field === name ? (
      <span className={ds.feedbackWarn} id={errorId} role="alert">
        {state.error}
      </span>
    ) : null;
  const amount = (name: HomeEnergyContractField) => (
    <label key={name} className={ds.field}>
      {w[name]}
      <input
        className={cx(ds.input, ds.inputMono)}
        name={name}
        type="text"
        inputMode={name === 'importMarkupPerKwh' || name === 'exportMarkupPerKwh' ? 'text' : 'decimal'}
        value={form[name]}
        {...invalid(name)}
        onChange={(event) => edit({ [name]: event.target.value })}
      />
      {issue(name)}
    </label>
  );
  return (
    <form
      ref={root}
      className={ds.stack}
      data-home-energy-contract={form.mode}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void state.save();
      }}
    >
      {state.advisor.supported ? (
        <Button onClick={state.advisor.begin}>{state.advisor.words.title}</Button>
      ) : null}
      <fieldset className={s.fields} disabled={state.saving}>
        <label className={s.choice}>
          <input
            type="checkbox"
            aria-label={w.downloads}
            aria-describedby={downloadsNote}
            checked={form.enabled}
            onChange={(event) => edit({ enabled: event.target.checked })}
          />
          <span>
            <b>{w.downloads}</b>
            <small id={downloadsNote}>{w.downloadsNote}</small>
          </span>
        </label>
        <label className={s.choice}>
          <input
            type="checkbox"
            disabled={!form.enabled}
            checked={form.useForControl}
            aria-label={w.control}
            aria-describedby={controlNote}
            onChange={(event) => edit({ useForControl: event.target.checked })}
          />
          <span>
            <b>{w.control}</b>
            <small id={controlNote}>{w.controlNote}</small>
          </span>
        </label>
        <section className={en.group}>
          <h3 ref={versionsHeading} tabIndex={-1}>
            {w.versions}
          </h3>
          <p className={ds.muted}>{w.fixed}</p>
          {form.mode === 'switches' ? (
            <>
              {p.current ? <p>{p.current}</p> : null}
              {p.saved ? (
                <p role="status" className={ds.feedbackOk}>
                  {p.words.saved}
                </p>
              ) : null}
              {p.nextPlan ? (
                <div className={ds.rowActions}>
                  <Button disabled={!p.canBegin} onClick={p.beginNext}>
                    {p.nextPlan}
                  </Button>
                </div>
              ) : null}
              {p.supported ? (
                <div className={ds.rowActions}>
                  <Button variant="primary" disabled={!p.canBegin} onClick={() => p.begin()}>
                    {p.words.choose}
                  </Button>
                  <Button onClick={() => state.begin('set')}>{p.words.manual}</Button>
                </div>
              ) : null}
              {versions.length ? (
                <ul className={s.versions}>
                  {versions.map((row) => (
                    <li key={row.effectiveFrom}>
                      <div>
                        <b>{row.label}</b>
                        <small>
                          {row.from}
                          {row.active ? ` · ${w.active}` : null}
                        </small>
                      </div>
                      <Button
                        size="sm"
                        aria-label={`${w.change} · ${row.from}`}
                        disabled={row.provider && !p.canBegin}
                        onClick={() =>
                          row.provider ? p.begin(row.effectiveFrom) : state.begin('set', row.effectiveFrom)
                        }
                      >
                        {w.change}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{w.none}</p>
              )}
              {!p.supported || state.canEnd ? (
                <div className={ds.rowActions}>
                  {!p.supported ? <Button onClick={() => state.begin('set')}>{w.add}</Button> : null}
                  {state.canEnd ? <Button onClick={() => state.begin('end')}>{w.end}</Button> : null}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <label className={ds.field}>
                {w.startDate}
                <input
                  className={ds.input}
                  type="date"
                  name="effectiveFrom"
                  value={form.effectiveFrom}
                  {...invalid('effectiveFrom')}
                  onChange={(event) => edit({ effectiveFrom: event.target.value })}
                />
                {issue('effectiveFrom')}
              </label>
              {state.replaces ? (
                <p role="status" className={ds.feedbackWarn}>
                  {w.replace}
                </p>
              ) : null}
              {form.mode === 'end' ? (
                <p>{w.ending}</p>
              ) : (
                <>
                  <div className={s.formGrid}>
                    <label className={ds.field}>
                      {w.supplier}
                      <input
                        className={ds.input}
                        name="supplier"
                        value={form.supplier}
                        {...invalid('supplier')}
                        onChange={(event) => edit({ supplier: event.target.value })}
                      />
                      {issue('supplier')}
                    </label>
                    <label className={ds.field}>
                      {w.settlement}
                      <select
                        className={ds.select}
                        name="settlement"
                        value={form.settlement}
                        onChange={(event) =>
                          edit({ settlement: event.target.value === 'hour' ? 'hour' : 'quarter' })
                        }
                      >
                        <option value="quarter">{w.quarter}</option>
                        <option value="hour">{w.hour}</option>
                      </select>
                    </label>
                  </div>
                  <p>{w.beforeVat}</p>
                  <h3>{w.importTitle}</h3>
                  <p className={ds.muted}>{w.importNote}</p>
                  <div className={s.formGrid}>{HOME_ENERGY_IMPORT_FIELDS.map(amount)}</div>
                  <h3>{w.exportTitle}</h3>
                  <p className={ds.muted}>{w.exportNote}</p>
                  <div className={s.formGrid}>{HOME_ENERGY_EXPORT_FIELDS.map(amount)}</div>
                  <p className={ds.muted}>{w.factorNote}</p>
                  <label className={ds.fieldInline}>
                    <input
                      type="checkbox"
                      checked={form.exportVat === 'apply'}
                      onChange={(event) => edit({ exportVat: event.target.checked ? 'apply' : 'none' })}
                    />
                    {w.exportVat}
                  </label>
                </>
              )}
            </>
          )}
        </section>
      </fieldset>
      {state.error && (!field || field === 'useForControl') ? (
        <p role="alert" className={ds.feedbackWarn}>
          {state.error}
        </p>
      ) : null}
      {state.saved ? (
        <p role="status" className={ds.feedbackOk}>
          {w.saved}
        </p>
      ) : null}
      <div className={ds.rowActions}>
        {state.dirty ? (
          <Button disabled={state.saving} onClick={state.cancel}>
            {w.cancel}
          </Button>
        ) : (
          close
        )}
        <Button type="submit" variant="primary" disabled={!state.canSave}>
          {state.saving ? w.saving : form.mode === 'end' ? w.end : w.save}
        </Button>
      </div>
    </form>
  );
}
