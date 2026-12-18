/**
 * Whombat and Whombat Home side by side on app.whombat.com (docs/decisions/product-apps.md): someone who uses both gets
 * a switch in the account site's top bar, and chooses on the account page which one the site opens with. Until they
 * choose, the site opens where they were last. Each product keeps its own latest selection (`lastBox.ts`).
 */
import type { AppProduct } from '@whombat/protocol/session';
import { useId, useState } from 'react';
import { SegmentedControl } from '../components/SegmentedControl';
import { HOME_ENTRY_PATH } from '../features/homeBoxApp/homeOnlyPath';
import { WhombatMark } from '../features/unified/WhombatMark';
import { useWebI18n } from '../i18n/provider';
import homeStyles from './home.module.css';
import { readWebStartProduct, writeWebStartProduct } from './lastBox';
import m from './managed.module.css';
import styles from './ProductSwitch.module.css';
import { useOwnHomeBoxes } from './YourHomes';

export interface ProductSwitchProps {
  /** The product this page belongs to; null on the pages both share (Manage your boxes, the account). */
  current: AppProduct | null;
  onWhombat: () => void;
  onHome: () => void;
}

/** The two products as links, the current one marked: one tap to the other. */
export function ProductSwitch({ current, onWhombat, onHome }: ProductSwitchProps) {
  const { t } = useWebI18n();
  return (
    <nav className={styles.switch} aria-label={t('pe.switch.label')} data-testid="product-switch">
      <a
        href="/"
        className={styles.item}
        aria-current={current === 'whombat' ? 'page' : undefined}
        data-product="whombat"
        onClick={(event) => {
          event.preventDefault();
          onWhombat();
        }}
      >
        {t('pe.switch.whombat')}
      </a>
      <a
        href={HOME_ENTRY_PATH}
        className={styles.item}
        aria-current={current === 'home' ? 'page' : undefined}
        data-product="home"
        onClick={(event) => {
          event.preventDefault();
          onHome();
        }}
      >
        {t('pe.switch.home')}
      </a>
    </nav>
  );
}

/** Whombat Home's name in the top bar of its own pages: its house mark and its name. */
export function HomeBrand() {
  const { t } = useWebI18n();
  return (
    <span className={styles.brand}>
      <span aria-hidden="true">
        <WhombatMark home name={t('pe.home.name')} />
      </span>
      <span>{t('pe.home.name')}</span>
    </span>
  );
}

/** Whether this browser holds both products: a Whombat it is let in to and a home it keeps. */
export function useBothProducts(whombats: number): boolean {
  const own = useOwnHomeBoxes();
  return whombats > 0 && own.list.length > 0;
}

type StartChoice = 'last' | AppProduct;

/** The product the site opens with, on the account page: where the person was last (the default), or one of the two. */
export function StartProductChoice() {
  const { t } = useWebI18n();
  const id = useId();
  const [value, setValue] = useState<StartChoice>(() => readWebStartProduct() ?? 'last');
  return (
    <section className={homeStyles.section} aria-labelledby={id} data-testid="start-product">
      <h2 id={id} className={homeStyles.sectionLabel}>
        {t('pe.start.label')}
      </h2>
      <ul className={m.card}>
        <li className={`${m.row} ${styles.start}`}>
          <div className={m.rowMain}>
            <span className={m.rowTitle}>{t('pe.start.line')}</span>
          </div>
          <SegmentedControl<StartChoice>
            label={t('pe.start.label')}
            role="radiogroup"
            size="sm"
            value={value}
            options={[
              { value: 'last', label: t('pe.start.last') },
              { value: 'whombat', label: t('pe.start.whombat') },
              { value: 'home', label: t('pe.start.home') },
            ]}
            onChange={(next) => {
              writeWebStartProduct(next === 'last' ? null : next);
              setValue(next);
            }}
          />
        </li>
      </ul>
    </section>
  );
}

/** The start choice on the account page, only for someone whose browser holds both products. */
export function StartProductChoiceIfBoth({ whombats }: { whombats: number }) {
  return useBothProducts(whombats) ? <StartProductChoice /> : null;
}
