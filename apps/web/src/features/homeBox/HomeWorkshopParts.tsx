/**
 * What the routine workshop's web screens share (Home API 2.21, `rules.workshop`): who sees it, a panel's frame, and a
 * dry run drawn as the Home box worked it out, with who a message would reach or reached.
 */

import {
  type HomeWorkshopContext,
  type HomeWorkshopDryRunView,
  type HomeWorkshopWords,
  homeWorkshopShown,
} from '@whombat/client/home-box-app';
import { BellRing, Check, type LucideIcon, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { type HomeRulesHere, useHomeRulesHere } from './homeRulesContext';

/* Who sees it ---------------------------------------------------------------------------------------------------- */

export interface WorkshopHere {
  r: HomeRulesHere;
  /** The Home box, to key a flow by. */
  box: string;
  context: HomeWorkshopContext;
}

/**
 * The workshop for this page, or null: owners and admins in their own open session (the home network or the box's own
 * Link) with a Home box at 2.21 or later. A Whombat's relayed session never shows it.
 */
export function useWorkshopHere(): WorkshopHere | null {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const { language } = useWebI18n();
  if (!r || !here || !r.app.reviewSession) return null;
  const open = here.state.phase === 'open';
  const shown = homeWorkshopShown({
    may: r.may,
    minor: r.minor,
    open,
    route: here.state.phase === 'open' ? here.state.route : null,
  });
  if (!shown) return null;
  // The minor decides what the flows offer (2.32: a template's manual override).
  return { r, box: here.box, context: { ...r.o, locale: r.o.locale ?? language, minor: r.minor } };
}

/* A panel's frame ------------------------------------------------------------------------------------------------ */

/** An inline panel with its heading (focused when it opens), Close and Escape, and the flow's error. */
export function WorkshopPanel({
  icon,
  title,
  sub,
  busy,
  error,
  closeLabel,
  onClose,
  data,
  children,
}: {
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  busy: boolean;
  error: string | null;
  closeLabel: string;
  onClose: () => void;
  /** The `data-home-workshop-*` name of the panel, for tests. */
  data: string;
  children: ReactNode;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      className={cx(styles.card, s.panel)}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      {...{ [`data-home-workshop-${data}`]: '' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className={s.head}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={icon} size={18} />
        </span>
        <div className={s.headText}>
          <h3 id={`${id}-title`} ref={heading} tabIndex={-1}>
            {title}
          </h3>
          {sub ? <small>{sub}</small> : null}
        </div>
        <button
          type="button"
          className={s.close}
          aria-label={closeLabel}
          onClick={onClose}
          disabled={busy}
          data-home-workshop-close=""
        >
          <Icon icon={X} size={18} />
        </button>
      </div>
      {error ? (
        <p className={cx(x.note, s.alert)} role="alert" data-home-workshop-error="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{error}</span>
        </p>
      ) : null}
      {children}
    </section>
  );
}

export function Spinning({ text }: { text: string }) {
  return (
    <p className={s.quiet} role="status" data-home-workshop-loading="">
      <i className={c.spin} aria-hidden="true" />
      {text}
    </p>
  );
}

/** A dry run as the Home box worked it out: its verdict, starts, conditions, changes, messages and waits. */
export function DryRunBody({ view, words: w }: { view: HomeWorkshopDryRunView; words: HomeWorkshopWords }) {
  const d = w.dryRun;
  return (
    <div className={s.dry} data-home-workshop-dry-run={view.would}>
      <p className={cx(s.verdict, view.acts ? s.verdictOk : s.verdictNo)} role="status">
        <Icon icon={view.acts ? Check : TriangleAlert} size={16} />
        <span>
          {view.headline}
          <small>
            {view.checked} · {view.sent}
          </small>
        </span>
      </p>
      {view.triggers.length ? (
        <DryList title={d.starts}>
          {view.triggers.map((t) => (
            <li key={t.key} className={s.item}>
              <span className={s.itemText}>{t.text}</span>
              <span className={cx(s.itemState, !t.permitted && s.warn)}>{t.when}</span>
            </li>
          ))}
        </DryList>
      ) : null}
      {view.conditions.length ? (
        <DryList title={d.conditions}>
          {view.conditions.map((cond) => (
            <li key={cond.key} className={s.item} data-home-workshop-condition={cond.state}>
              <span className={s.itemText}>
                {cond.text}
                {cond.reading ? <small>{cond.reading}</small> : null}
              </span>
              <span
                className={cx(s.itemState, cond.state === 'holds' && s.ok, cond.state === 'fails' && s.warn)}
              >
                {cond.stateText}
              </span>
            </li>
          ))}
        </DryList>
      ) : null}
      <DryList title={d.changes}>
        {view.changes.map((ch) => (
          <li key={ch.key} className={s.item} data-home-workshop-change={ch.expect}>
            <span className={s.itemText}>
              {ch.name}
              <small>
                {ch.now} → <b className={cx(s.mono, s.wanted)}>{ch.wanted}</b>
              </small>
            </span>
            <span className={cx(s.itemState, ch.warn && s.warn)}>{ch.expectText}</span>
          </li>
        ))}
        {view.noChanges ? <li className={s.itemQuiet}>{view.noChanges}</li> : null}
        {view.more ? <li className={s.itemQuiet}>{view.more}</li> : null}
        {view.mode ? <li className={s.itemQuiet}>{view.mode}</li> : null}
      </DryList>
      {view.messages.length ? (
        <DryList title={d.messages}>
          {view.messages.map((m) => (
            <li key={m.key} className={s.message}>
              <span className={s.messageTitle}>
                <Icon icon={BellRing} size={14} />
                {m.title}
                {m.urgent ? <span className={cx(styles.chip, styles.chipWarn)}>{d.urgent}</span> : null}
              </span>
              <Recipients list={m.recipients} />
            </li>
          ))}
          {view.moreMessages ? <li className={s.itemQuiet}>{view.moreMessages}</li> : null}
        </DryList>
      ) : null}
      {view.waits ? <p className={s.quietLine}>{view.waits}</p> : null}
    </div>
  );
}

function DryList({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={s.dryGroup}>
      <h4 id={id} className={s.sub}>
        {title}
      </h4>
      <ul className={s.list}>{children}</ul>
    </section>
  );
}

export function Recipients({ list }: { list: { key: string; name: string; text: string; ok: boolean }[] }) {
  return (
    <ul className={s.people}>
      {list.map((p) => (
        <li key={p.key} data-home-workshop-recipient={p.ok ? 'ok' : 'not'}>
          <b>{p.name}</b>
          <span className={cx(!p.ok && s.warn)}>{p.text}</span>
        </li>
      ))}
    </ul>
  );
}
