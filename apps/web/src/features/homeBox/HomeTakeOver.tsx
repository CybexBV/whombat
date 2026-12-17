/**
 * Take over with each rule's check, from Home API 2.14 (docs/decisions/home.md; the design in
 * docs/design-handoff/home-dashboards/, screens `takeover` and `anyway`): how many rules wait and how their checks
 * stand, each rule with its chips and the last time it differed, rules from one Home Assistant automation that take
 * over together, and what Take over anyway asks first (the owner's alone). The Home box refuses a switch on before the
 * check is done (`check_needed`): the owner is asked the same, an admin hears it is the owner's. A Home box that no
 * longer reads Home Assistant checks nothing, and refuses only while a hold keeps the rule back: the ask says which.
 */

import { Link } from '@tanstack/react-router';
import {
  type HomeRuleCheckChip,
  type HomeTakeOverEntry,
  type HomeTakeOverRow,
  type HomeTakeOverView,
  homeRuleCheckView,
  homeRulesWords,
  homeTakeOverAsk,
  homeTakeOverOwnerOnly,
} from '@whombat/client/home-box';
import { homeMoveAiSpoken } from '@whombat/client/home-box-app';
import { useHomeMoveAiHolding, useHomeRuleCheck } from '@whombat/client/home-box-app/react';
import { Check, Clock, Info, Layers, type LucideIcon, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import c from './HomeControls.module.css';
import styles from './HomeSection.module.css';
import t from './HomeTakeOver.module.css';
import { homeRulePath } from './homeParts';
import type { HomeRulesHere } from './homeRulesContext';

type RuleRow = HomeTakeOverRow['rule'];

const CHIP_ICONS: Record<HomeRuleCheckChip['icon'], LucideIcon> = {
  check: Check,
  alert: TriangleAlert,
  clock: Clock,
  info: Info,
};

const SECTION_ICONS = { ready: Check, checking: Clock, cant: Info } as const;

function CheckChip({ chip }: { chip: HomeRuleCheckChip }) {
  return (
    <span
      className={cx(
        styles.chip,
        chip.tone === 'ok' && cx(styles.chipOk, t.chipOk),
        chip.tone === 'warn' && cx(styles.chipWarn, t.chipWarn),
        chip.tone === 'plain' && styles.chipPlain,
      )}
    >
      <Icon icon={CHIP_ICONS[chip.icon]} size={14} />
      {chip.label}
    </span>
  );
}

/** The meter over the list: a part per check state, by count, with its key. */
function Summary({ view }: { view: HomeTakeOverView }) {
  const tone = { ready: t.ready, waiting: t.waiting, different: t.different, cant: t.cant } as const;
  return (
    <section className={cx(styles.card, t.sum)} data-home-takeover-meter="">
      <div className={t.key}>
        {view.meter.parts.map((p) => (
          <span key={p.key} data-home-takeover-count={p.key}>
            <i className={tone[p.key]} aria-hidden="true" />
            {p.label} {p.count}
          </span>
        ))}
      </div>
      <div className={t.meter} role="img" aria-label={view.meter.label}>
        {view.meter.parts
          .filter((p) => p.count > 0)
          .map((p) => (
            <i key={p.key} className={tone[p.key]} style={{ flex: p.count }} />
          ))}
      </div>
      <p className={t.ruleLine}>{view.rule}</p>
    </section>
  );
}

/** A rule waiting to take over: Home Assistant's automation, Home's version, its check, and its button. */
function CheckRow({
  r,
  row,
  first,
  inGroup,
  end,
}: {
  r: HomeRulesHere;
  row: HomeTakeOverRow;
  first: boolean;
  inGroup: boolean;
  end?: ReactNode;
}) {
  const rw = useLocaleWords(homeRulesWords);
  const differed = row.check.differed > 0;
  const detail = useHomeRuleCheck(r.app, row.rule.rule, differed);
  const v = homeRuleCheckView(row.check, { ...r.o, comparisons: detail.data?.comparisons ?? null });
  return (
    <div
      className={cx(t.rl, first && t.first)}
      data-home-takeover-rule={row.rule.rule}
      data-state={row.check.state}
    >
      <div>
        <div className={t.n}>{inGroup ? row.rule.name : row.ha}</div>
        <div className={t.e}>{row.entities}</div>
        <p className={t.hv}>
          {rw.check.homeVersion}{' '}
          {inGroup ? null : (
            <>
              <Link to={homeRulePath(r.base, row.rule.rule) as never}>{row.rule.name}.</Link>{' '}
            </>
          )}
          {row.rule.says}
        </p>
        <div className={t.chk}>
          {v.chips.map((chip) => (
            <CheckChip key={chip.label} chip={chip} />
          ))}
          {v.since ? <span>{v.since}</span> : null}
          {v.needs ? <span>{v.needs}</span> : null}
        </div>
        {v.last ? (
          <dl className={t.cmp} data-home-takeover-last="">
            <span className={t.when}>{v.last.when}</span>
            <dt>{v.wouldHave}</dt>
            <dd>{v.last.home}</dd>
            <dt>{v.haDid}</dt>
            <dd>{v.last.ha}</dd>
          </dl>
        ) : null}
      </div>
      <div className={t.a}>{end}</div>
    </div>
  );
}

/** An entry's button: Take over (ready), the owner's Take over anyway, or an admin's line why not. */
function Act({
  r,
  entry,
  onAnyway,
}: {
  r: HomeRulesHere;
  entry: HomeTakeOverEntry;
  onAnyway: (rows: readonly RuleRow[]) => void;
}) {
  const rows = entry.type === 'one' ? [entry.row] : entry.rows;
  const first = rows[0]?.rule.rule ?? '';
  const pending = rows.some((row) => r.switching.pending.has(row.rule.rule));
  if (entry.ownerOnly) return <small>{entry.ownerOnly}</small>;
  const action = entry.action;
  if (!action) return null;
  return (
    <button
      type="button"
      className={cx(styles.btn, styles.small, !action.anyway && t.pri)}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        action.anyway ? onAnyway(rows.map((row) => row.rule)) : void r.switching.set(first, true)
      }
      data-home-takeover-act={action.anyway ? 'anyway' : 'take'}
    >
      {pending ? <i className={c.spin} aria-hidden="true" /> : null}
      {action.label}
    </button>
  );
}

/** What Take over anyway asks first; Take over anyway takes the rule (and its group) over at once. */
export function AnywayAsk({
  r,
  rows,
  onClose,
}: {
  r: HomeRulesHere;
  rows: readonly RuleRow[] | null;
  onClose: () => void;
}) {
  // Without a check the rule waits on a hold: the AI move's suggestion for it, or a deleted part.
  const held = !!rows && rows.length > 0 && rows.every((row) => !row.check);
  const holding = useHomeMoveAiHolding(r.app, held && homeMoveAiSpoken({ major: 2, minor: r.minor }));
  const ask = rows ? homeTakeOverAsk(rows, { ...r.o, holding }) : null;
  return (
    <Modal open={!!rows} onOpenChange={(open) => !open && onClose()} padded={false} className={t.dlg}>
      {ask && rows ? (
        <div data-home-takeover-ask="">
          <ModalTitle className={t.dlgTitle}>{ask.title}</ModalTitle>
          <p className={t.ask}>{ask.text}</p>
          <div className={t.dacts}>
            <button
              type="button"
              className={cx(styles.btn, t.lg)}
              onClick={onClose}
              data-home-takeover-keep=""
            >
              {ask.keep}
            </button>
            <button
              type="button"
              className={cx(styles.btn, t.lg, t.pri)}
              onClick={() => {
                const first = rows[0]?.rule;
                // Switched before the ask closes, so a switch held back only for its check keeps what was reviewed.
                if (first) void r.switching.set(first, true, true);
                onClose();
              }}
              data-home-takeover-anyway=""
            >
              {ask.anyway}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/** The meter and the three sections of rules waiting to take over. */
export function TakeOverChecks({ r, view }: { r: HomeRulesHere; view: HomeTakeOverView }) {
  const [asking, setAsking] = useState<readonly RuleRow[] | null>(null);
  return (
    <>
      <Summary view={view} />
      {view.sections.map((sec) => (
        <section key={sec.section} className={styles.card} data-home-takeover-section={sec.section}>
          <div className={styles.ch}>
            <span className={cx(styles.ic, sec.section === 'ready' && t.icOk)} aria-hidden="true">
              <Icon icon={SECTION_ICONS[sec.section]} size={18} />
            </span>
            <div className={styles.chText}>
              <h3>{sec.title}</h3>
              <small>{sec.sub}</small>
            </div>
          </div>
          {sec.entries.map((entry, i) =>
            entry.type === 'one' ? (
              <CheckRow
                key={entry.key}
                r={r}
                row={entry.row}
                first={i === 0}
                inGroup={false}
                end={<Act r={r} entry={entry} onAnyway={setAsking} />}
              />
            ) : (
              <div key={entry.key} className={t.grp} data-home-takeover-group={entry.key}>
                <div className={t.gh}>
                  <Icon icon={Layers} size={16} />
                  <span>
                    <b>{entry.name}</b>
                    {entry.after}
                  </span>
                  <span className={t.end}>
                    <Act r={r} entry={entry} onAnyway={setAsking} />
                  </span>
                </div>
                <div className={t.why}>{entry.why}</div>
                {entry.rows.map((row, j) => (
                  <CheckRow key={row.rule.rule} r={r} row={row} first={j === 0} inGroup />
                ))}
              </div>
            ),
          )}
        </section>
      ))}
      <AnywayAsk r={r} rows={asking} onClose={() => setAsking(null)} />
    </>
  );
}

/**
 * A switch on the Home box refused until the rule's check is done (`check_needed`), from any page: the owner is asked
 * whether to take it over anyway; anyone else hears that only the owner can.
 */
export function CheckNeededHere({ r }: { r: HomeRulesHere }) {
  const toast = useToast();
  const need = r.switching.checkNeeded;
  const owner = r.role === 'owner';
  const said = useRef(need);
  const { clearCheckNeeded } = r.switching;
  const all = r.rules.data?.rules ?? [];
  const asked = need ? all.find((row) => row.rule === need.asked) : undefined;
  const ownerOnly = homeTakeOverOwnerOnly(asked, r.o);
  const show = toast.show;
  useEffect(() => {
    if (!need || owner || said.current === need) return;
    said.current = need;
    show(ownerOnly);
    clearCheckNeeded();
  }, [need, owner, ownerOnly, show, clearCheckNeeded]);
  const rows =
    need && owner && asked ? (asked.group ? all.filter((row) => row.group === asked.group) : [asked]) : null;
  return <AnywayAsk r={r} rows={rows} onClose={clearCheckNeeded} />;
}
