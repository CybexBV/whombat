import type { ContractAdvisorState } from '@whombat/client/home-box-app/react';
import { useCallback } from 'react';
import { Button } from '../../components/Button';
import s from './HomeContractAdvisor.module.css';
import ds from './HomeDiscovery.module.css';

export function HomeContractAdvisor({ state: a }: { state: ContractAdvisorState }) {
  const { words: w, result: r } = a;
  const focus = useCallback((el: HTMLHeadingElement | null) => el?.focus(), []);
  return (
    <section className={s.root} data-home-contract-advisor="">
      <div className={s.header}>
        <h3 key={r ? w.result : w.title} ref={focus} tabIndex={-1}>
          {r ? w.result : w.title}
        </h3>
        <Button onClick={a.close}>{w.close}</Button>
      </div>
      {r ? (
        <div className={ds.stack}>
          <div role="status" className={s.summary}>
            <strong>{r.summary}</strong>
            <span>{r.period}</span>
            <span>{r.coverage}</span>
          </div>
          <p>{w.scope}</p>
          {r.provisional ? <p className={ds.feedbackWarn}>{w.provisional}</p> : null}
          <Button onClick={a.back}>{w.back}</Button>
          {r.rows.map((row) => (
            <article key={row.index} className={s.card}>
              <div className={s.header}>
                <strong>{row.label}</strong>
                <strong>{row.total}</strong>
              </div>
              {row.savings ? <b>{row.savings}</b> : null}
              {row.explanation ? <p>{row.explanation}</p> : null}
              <div className={s.figures}>
                {row.details.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </div>
              {row.simulations.map((line) => (
                <p key={line} className={s.simulation}>
                  {line}
                </p>
              ))}
            </article>
          ))}
        </div>
      ) : (
        <div className={ds.stack}>
          {a.groups.map((group) => (
            <fieldset className={s.card} key={group.title} disabled={a.busy}>
              <legend>{group.title}</legend>
              {group.controls.map((c) => {
                if (c.kind === 'field')
                  return (
                    <label key={c.label} className={ds.field}>
                      {c.label}
                      <input
                        className={ds.input}
                        type={c.input === 'date' ? 'date' : 'text'}
                        autoComplete="off"
                        inputMode={c.input === 'decimal' ? 'decimal' : 'text'}
                        value={c.value}
                        onChange={(event) => c.edit(event.target.value)}
                      />
                    </label>
                  );
                if (c.kind === 'button')
                  return (
                    <Button
                      key={c.label}
                      className={s.choice}
                      variant={c.selected ? 'primary' : 'secondary'}
                      aria-pressed={c.selected}
                      onClick={c.run}
                    >
                      {c.label}
                    </Button>
                  );
                if (c.kind === 'link')
                  return (
                    <a key={c.url} href={c.url} target="_blank" rel="noreferrer">
                      {c.label}
                    </a>
                  );
                return <p key={c.label}>{c.label}</p>;
              })}
            </fieldset>
          ))}
          {a.error ? (
            <p role="alert" className={ds.feedbackWarn}>
              {a.error}
            </p>
          ) : null}
          <Button variant="primary" size="lg" disabled={a.busy} onClick={() => void a.run()}>
            {a.busy ? w.busy : w.run}
          </Button>
        </div>
      )}
    </section>
  );
}
