/**
 * A device's everyday cards on the web: Now and lately (what it reads, when that changed, who set it last and whether
 * it confirmed, today's lowest and highest) and Fix it from here (what to check by hand, adding it again, Whombat
 * support). Both from the device's page as the Home box answered it; on a Whombat's own Home and on a shared screen
 * there are none.
 */
import { Link } from '@tanstack/react-router';
import type { DevicePage, HomeViewOptions } from '@whombat/client/home-box';
import {
  type EverydayHistory,
  type EverydayNowView,
  type EverydayRepairView,
  everydayAccess,
  everydayNowView,
  everydayRepairView,
} from '@whombat/client/home-box-app';
import { CircleAlert, Clock, Wrench } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import s from './Everyday.module.css';
import styles from './HomeSection.module.css';

/**
 * The shared Home box's reach and role, as the everyday cards read them: while it can't be reached, the role the last
 * open session said, so a saved copy keeps its history and checks.
 */
function useEverydayHere(paused = false) {
  const here = useHomeBoxHere();
  if (!here) return null;
  const reach = here.state.phase === 'open' ? 'live' : 'saved';
  const role = here.role ?? here.away.role;
  return {
    reach,
    role,
    access: everydayAccess({ role, surface: 'web', reach, paused }),
  } as const;
}

/** Now and lately on a device's page. */
export function EverydayDeviceNow({
  page,
  history,
  savedAt,
  o,
}: {
  page: DevicePage;
  history: EverydayHistory | null | undefined;
  /** When the page's copy was read (ms). */
  savedAt: number | null;
  o: HomeViewOptions;
}) {
  const ours = useEverydayHere();
  if (!ours?.access.history) return null;
  return (
    <EverydayNowCard
      view={everydayNowView({ page, history: history ?? null, reach: ours.reach, savedAt }, o)}
    />
  );
}

export function EverydayNowCard({ view }: { view: EverydayNowView }) {
  const titleId = useId();
  return (
    <section className={styles.card} aria-labelledby={titleId} data-home-everyday-now="">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Clock} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={titleId}>{view.title}</h3>
        </div>
      </div>
      {view.freshness ? (
        <p className={s.fresh} role="status" data-home-everyday-fresh="">
          <Icon icon={CircleAlert} size={16} />
          <span>{view.freshness.text}</span>
        </p>
      ) : null}
      <dl className={s.facts}>
        <div className={s.fact}>
          <dt>{view.now.label}</dt>
          <dd data-home-everyday-value="">
            {view.now.value}
            {view.now.updated ? <small>{view.now.updated}</small> : null}
            {view.lastHeard ? <small>{view.lastHeard}</small> : null}
          </dd>
        </div>
        {'never' in view.lastSet ? (
          <div className={s.fact}>
            <dt>{view.lastSet.label}</dt>
            <dd>
              <small>{view.lastSet.never}</small>
            </dd>
          </div>
        ) : (
          <div className={s.fact} data-home-everyday-set={view.lastSet.tone}>
            <dt>{view.lastSet.label}</dt>
            <dd>
              <span className={s[view.lastSet.tone]}>{view.lastSet.outcome}</span>
              <small>{view.lastSet.who}</small>
            </dd>
          </div>
        )}
        {view.today ? (
          <div className={s.fact}>
            <dt>{view.today.label}</dt>
            <dd>
              {view.today.rows.map((r) => (
                <span key={r.name}>
                  {r.range}
                  {view.today && view.today.rows.length > 1 ? <small>{r.name}</small> : null}
                </span>
              ))}
              {view.today.none ? <small>{view.today.none}</small> : null}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** Fix it from here on a device's page, while it needs a look. */
export function EverydayDeviceRepair({
  page,
  o,
  onCheckAgain,
  checking,
}: {
  page: DevicePage;
  o: HomeViewOptions;
  onCheckAgain: () => void;
  checking: boolean;
}) {
  const ours = useEverydayHere();
  const base = useHomeBase();
  if (!ours) return null;
  const view = everydayRepairView(
    {
      device: { name: page.device.name, maker: page.device.maker, kind: page.device.kind },
      health: page.health ?? page.device.health,
      access: ours.access,
      role: ours.role,
    },
    o.locale,
  );
  if (!view) return null;
  return <EverydayRepairCard view={view} base={base} onCheckAgain={onCheckAgain} checking={checking} />;
}

export function EverydayRepairCard({
  view,
  base,
  onCheckAgain,
  checking,
}: {
  view: EverydayRepairView;
  base: string;
  onCheckAgain: () => void;
  checking: boolean;
}) {
  const titleId = useId();
  return (
    <section className={cx(styles.card, s.warnCard)} aria-labelledby={titleId} data-home-everyday-repair="">
      <div className={styles.ch}>
        <span className={cx(styles.ic, s.warnIc)} aria-hidden="true">
          <Icon icon={Wrench} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={titleId}>{view.title}</h3>
        </div>
      </div>
      <p className={s.lead}>{view.lead}</p>
      <ol className={s.list} data-home-everyday-checks={view.checks.length}>
        {view.checks.map((c) => (
          <li key={c}>{c}</li>
        ))}
        {view.again ? <li>{view.again.text}</li> : null}
      </ol>
      {view.replace ? <p className={s.para}>{view.replace}</p> : null}
      <p className={s.para}>{view.help.text}</p>
      <div className={s.row}>
        <button
          type="button"
          className={cx(styles.btn, s.actBtn)}
          onClick={onCheckAgain}
          disabled={checking}
          aria-busy={checking || undefined}
        >
          {view.checkAgain}
        </button>
        {view.again ? (
          <Link
            to={`${base}/discover` as never}
            className={cx(styles.btn, s.actBtn)}
            data-home-everyday-again={view.again.action.kind}
          >
            {view.again.action.label}
          </Link>
        ) : null}
        {view.help.action ? (
          <Link
            to={`${base}/settings` as never}
            className={cx(styles.btn, s.actBtn)}
            data-home-everyday-help=""
          >
            {view.help.action}
          </Link>
        ) : null}
      </div>
    </section>
  );
}
