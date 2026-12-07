/**
 * The shadow week on Compare (docs/decisions/home.md): the final check's verdict, what it needs and each day of it;
 * for owners the check before it starts (each part in place or what is missing, each maker's readings, Check again).
 * A Home box before Home API 1.1 has neither, and the card stays away.
 */

import {
  type HomeViewOptions,
  homeBoxErrorCode,
  homeSetupWords,
  homeShadowCheckView,
  homeShadowWeekView,
} from '@whombat/client/home-box';
import { useHomeShadowCheck, useHomeShadowWeek } from '@whombat/client/home-box/react';
import { useId } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { useLocaleWords } from '../../i18n/words';
import styles from './HomeSection.module.css';
import s from './HomeSetup.module.css';

const toneDot = (tone: 'ok' | 'warn' | 'mute') =>
  cx(styles.st, tone === 'ok' ? styles.stOk : tone === 'warn' ? styles.stWarn : styles.stOff);
const toneChip = (tone: 'ok' | 'warn' | 'mute') =>
  cx(styles.chip, tone === 'ok' ? styles.chipOk : tone === 'warn' ? styles.chipWarn : undefined);

export function ShadowWeekCard({ o, owner }: { o: HomeViewOptions; owner: boolean }) {
  const { homeBox } = useAppServices();
  const t = useLocaleWords(homeSetupWords).shadow;
  const week = useHomeShadowWeek(homeBox);
  const titleId = useId();
  // A Home box before 1.1 doesn't keep a shadow week: nothing to show. Any other trouble is Compare's own to say.
  if (!week.data) return null;
  const view = homeShadowWeekView(week.data, o);
  return (
    <section className={styles.card} aria-labelledby={titleId} data-home-shadow-week={view.verdict}>
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3 id={titleId}>{t.title}</h3>
          <small>{view.needs}</small>
        </div>
        <div className={styles.chEnd}>
          <span className={toneChip(view.tone)}>
            <span className={toneDot(view.tone)} aria-hidden="true" />
            {view.verdictText}
          </span>
        </div>
      </div>
      <p className={s.lineText}>
        {view.line}
        {view.needsMakers ? <small>{view.needsMakers}</small> : null}
      </p>
      {view.days.length ? (
        <ul className={s.days}>
          {view.days.map((d) => (
            <li key={d.day} className={s.dayRow} data-home-shadow-day={d.state}>
              <b>{d.label}</b>
              <span className={s.dayState}>
                <span className={toneDot(d.tone)} aria-hidden="true" />
                {d.stateText}
              </span>
              <span className={s.dayFacts}>{d.facts}</span>
              {d.toExplain ? <span className={styles.warnText}>{d.toExplain}</span> : <span />}
            </li>
          ))}
        </ul>
      ) : null}
      {owner && view.verdict !== 'passed' ? <ShadowCheckPart o={o} /> : null}
    </section>
  );
}

function ShadowCheckPart({ o }: { o: HomeViewOptions }) {
  const { homeBox } = useAppServices();
  const t = useLocaleWords(homeSetupWords).shadow;
  const check = useHomeShadowCheck(homeBox);
  if (homeBoxErrorCode(check.error) === 'unknown_call' || !check.data) return null;
  const view = homeShadowCheckView(check.data, o);
  return (
    <div className={s.part} data-home-shadow-check={view.ready ? 'ready' : 'not-ready'}>
      <div className={s.partHead}>
        <h4>{t.checkTitle}</h4>
        <span>{view.checkedAt}</span>
        <button
          type="button"
          className={cx(styles.btn, styles.small)}
          disabled={check.isFetching}
          onClick={() => void check.refetch()}
        >
          {check.isFetching ? t.checking : t.checkAgain}
        </button>
      </div>
      <p className={s.lineText}>
        <span className={view.ready ? undefined : styles.warnText}>{view.title}</span>
      </p>
      <ul className={s.checks}>
        {view.rows.map((r) => (
          <li key={r.check}>
            <span
              className={toneDot(r.ok ? 'ok' : 'warn')}
              role="img"
              aria-label={r.ok ? t.checkOk : t.checkMissing}
            />
            <span>
              {r.label}
              {r.missing ? <small>{r.missing}</small> : null}
            </span>
          </li>
        ))}
        {view.makers.map((m) => (
          <li key={m.maker}>
            <span
              className={toneDot(m.ok ? 'ok' : 'warn')}
              role="img"
              aria-label={m.ok ? t.checkOk : t.checkMissing}
            />
            <span>
              {m.name}
              <small>{m.text}</small>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
