/**
 * The electricity price as a condition in the web's automation editor (Home API 2.60): “Only when the price is below”
 * with the owner's limit, which is saved right after the automation itself. When only the limit didn't arrive, the
 * page says so and tries that again, so the automation is never saved twice.
 */
import { type HomeIfOneForm, homePriceWay } from '@whombat/client/home-box';
import type { RulePrice } from '@whombat/client/home-box-app/react';
import { createContext, type ReactNode, useContext, useId } from 'react';
import { cx } from '../../components/cx';
import e from './HomeRuleEditor.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';

export const RulePriceHere = createContext<RulePrice | null>(null);

/** `test`: the editor's own fields, for a condition that asks for another answer than “below”. */
export function PriceFields({
  cond,
  test,
}: {
  cond: Extract<HomeIfOneForm, { if: 'value' }>;
  test: ReactNode;
}) {
  const price = useContext(RulePriceHere);
  const id = useId();
  const way = homePriceWay(cond.value);
  if (!price || !way) return <>{test}</>;
  const w = price.words;
  const states = cond.test?.is === 'state' ? cond.test.states : [];
  const below = states.length === 1 && states[0] === 'below';
  const typed = price.text(way);
  const wrong = price.may && typed.trim() !== '' && price.wrong(way);
  return (
    <>
      {below ? null : test}
      {price.may ? (
        <span className={cx(e.nestedRow, e.wide)}>
          <label className={e.word} htmlFor={id}>
            {below ? w.below : w.limit}
          </label>
          <input
            id={id}
            className={cx(e.input, e.number)}
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            aria-invalid={price.wrong(way) || undefined}
            aria-describedby={`${id}-says`}
            onChange={(ev) => price.set(way, ev.target.value)}
            data-home-rule-price={way}
          />
          <span id={`${id}-says`} className={wrong ? e.problem : e.hint} role={wrong ? 'alert' : undefined}>
            {wrong ? w.bad : w.unit}
          </span>
        </span>
      ) : below ? (
        <span className={e.word}>{w.states.below}</span>
      ) : null}
      {price.note ? (
        <span className={cx(e.hint, e.line)} data-home-rule-price-note="">
          {price.note}
        </span>
      ) : null}
    </>
  );
}

/** Instead of Save, once the automation is there and its limit isn't. */
export function PriceNotSaved({ price, open }: { price: RulePrice; open: (rule: string) => void }) {
  const rule = price.waiting;
  if (!rule || !price.failed) return null;
  const w = price.words;
  return (
    <div role="alert" data-home-rule-price-failed="">
      <p className={e.problem}>{w.notSaved}</p>
      <p className={e.hint}>{price.failed}</p>
      <div className={e.saveBar}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          disabled={price.busy}
          onClick={() => void price.save(rule).then((done) => done && open(rule))}
        >
          {price.again}
        </button>
        <button type="button" className={styles.btn} disabled={price.busy} onClick={() => open(rule)}>
          {w.open}
        </button>
      </div>
    </div>
  );
}
