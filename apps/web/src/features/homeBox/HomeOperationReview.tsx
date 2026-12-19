/**
 * What an automation or scene sends, on the web (Home API 2.28, `rules.operations`;
 * docs/contracts/home-operation-reviews.md): every step in the order it runs, nested under the choices, branches and
 * scripts it depends on, with what Home checks for each and why one can't run as written; the approval it holds and the
 * one a save or switch gives. Switching an automation on shows it first (with every automation that switches on with
 * it), the editors show their draft's before Save, an automation's page shows what it sends now, and Bring in says
 * what it left with Home Assistant. Owners and admins only; nothing here sends anything, nor shows a value an
 * operation would set. The design references have no screen of their own for it, so it is drawn in the automation
 * pages' cards, rows, notes and dialogs (docs/design-handoff/home-automations).
 */

import {
  fillWords,
  type HomeError,
  type HomeOperationNames,
  type HomeOperationPurpose,
  type HomeOperationReviewView,
  type HomeOperationRowView,
  type HomeOperationWords,
  homeAppError,
  homeAppErrorText,
  homeImportGapsView,
  homeImportOperationLines,
  homeOperationLookAgain,
  homeOperationRefusalText,
  homeOperationReviewsMay,
  homeOperationReviewsSpoken,
  homeOperationReviewView,
  homeOperationWords,
  type ImportOperationCounts,
} from '@whombat/client/home-box-app';
import {
  type HomeImportGapsState,
  type HomeOperationReviewState,
  homeOwnershipReviewNote,
  useHomeImportGaps,
  useHomeOperationReview,
  useHomeScenes,
  useHomeSwitchReview,
} from '@whombat/client/home-box-app/react';
import {
  ChevronDown,
  CircleDot,
  CircleMinus,
  CircleX,
  Clock,
  Info,
  Layers,
  type LucideIcon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useLocaleWords } from '../../i18n/localeWords';
import c from './HomeControls.module.css';
import op from './HomeOperationReview.module.css';
import styles from './HomeSection.module.css';
import type { HomeRulesHere } from './homeRulesContext';

type OW = HomeOperationWords;

const KIND_ICONS: Record<HomeOperationRowView['kind'], LucideIcon> = {
  write: SlidersHorizontal,
  scene: Layers,
  quiet: CircleMinus,
  wait: Clock,
  other: CircleDot,
};

/** Whether the shared Home box open now reviews operations, and this person reads them. */
export function homeOperationReviewsHere(r: Pick<HomeRulesHere, 'minor' | 'role'> | null): boolean {
  return !!r && homeOperationReviewsSpoken({ major: 2, minor: r.minor }) && homeOperationReviewsMay(r.role);
}

/** The names the rows use: each device, scene and automation of this Home box by its own name. */
export function useOperationNames(r: HomeRulesHere | null): HomeOperationNames {
  const scenes = useHomeScenes(r?.app ?? null, undefined, !!r && homeOperationReviewsHere(r));
  const devices = r?.devices;
  const rules = r?.rules.data?.rules;
  return useMemo(() => {
    const device = new Map((devices ?? []).map((d) => [d.id, d.name] as const));
    const scene = new Map((scenes.data ?? []).map((s) => [s.scene, s.name] as const));
    const rule = new Map((rules ?? []).map((x) => [x.rule, x.name] as const));
    return {
      device: (id) => device.get(id) ?? null,
      scene: (id) => scene.get(id) ?? null,
      rule: (id) => rule.get(id) ?? null,
    };
  }, [devices, scenes.data, rules]);
}

/* The parts ------------------------------------------------------------------------------------------------------ */

/** Each step, in order, nested under what it depends on; a step that can't run as written says why beside it. */
export function OperationRows({ view, label }: { view: HomeOperationReviewView; label: string }) {
  return (
    <ol className={op.rows} aria-label={label} data-home-operation-rows="">
      {view.rows.map((row) => (
        <li
          key={row.key}
          className={cx(op.row, row.issue?.blocks && op.rowBad, row.issue && !row.issue.blocks && op.rowWarn)}
          style={{ paddingLeft: `${14 + Math.min(row.depth, 6) * 18}px` }}
          data-home-operation={row.kind}
          data-home-operation-depth={row.depth}
          data-home-operation-issue={row.issue ? (row.issue.blocks ? 'blocks' : 'passes') : undefined}
        >
          <span className={op.n} aria-hidden="true">
            {row.n}
          </span>
          <span className={op.ic} aria-hidden="true">
            <Icon icon={KIND_ICONS[row.kind]} size={15} />
          </span>
          <div className={op.tx}>
            {row.guards.length ? <small className={op.guard}>{row.guards.join(' › ')}</small> : null}
            <b>{row.title}</b>
            {row.detail ? <small>{row.detail}</small> : null}
            <small className={op.place}>{row.place}</small>
            {row.issue ? (
              <p className={cx(op.issue, row.issue.blocks ? op.issueBad : op.issueWarn)}>
                <Icon icon={row.issue.blocks ? CircleX : Info} size={14} />
                <span>
                  <b>{row.issue.label}</b> · {row.issue.text}
                </span>
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The counts, whether Home would accept it and why not, its approval, and the scenes it can't run whole. */
export function OperationSummary({ view, w }: { view: HomeOperationReviewView; w: OW }) {
  const icon = view.tone === 'ok' ? ShieldCheck : view.tone === 'warn' ? Info : TriangleAlert;
  return (
    <div className={op.summary} data-home-operation-summary={view.tone}>
      <p className={op.counts}>{view.counts}</p>
      {view.verdict.length ? (
        <p
          className={cx(op.verdict, view.tone === 'bad' ? op.verdictBad : view.tone === 'ok' && op.verdictOk)}
          data-home-operation-accepts={view.accepts}
        >
          <Icon icon={icon} size={16} />
          <span>{view.verdict.join(' ')}</span>
        </p>
      ) : null}
      {view.grant.held || view.grant.changed || view.grant.will ? (
        <div className={op.grant} data-home-operation-grant="">
          <small className={op.grantTitle}>{w.grant.title}</small>
          {view.grant.held ? <p>{view.grant.held}</p> : null}
          {view.grant.changed ? (
            <p className={op.grantChanged} data-home-operation-changed="">
              {view.grant.changed}
            </p>
          ) : null}
          {view.grant.will ? <p data-home-operation-will="">{view.grant.will}</p> : null}
        </div>
      ) : null}
      {view.partial ? (
        <div className={op.partial} data-home-operation-partial="">
          <b>{view.partial.title}</b>
          <ul>
            {view.partial.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <small>{view.partial.fix}</small>
        </div>
      ) : null}
    </div>
  );
}

/** A review's state, or what it shows: reading as it goes, gone, changing, offline, or another failure. */
export function OperationReviewBody({
  state,
  names,
  purpose,
  w,
  locale,
  onAgain,
  label,
  rows = true,
  burstEffect = null,
  goneText,
  doubt = false,
}: {
  state: HomeOperationReviewState;
  names: HomeOperationNames;
  purpose: HomeOperationPurpose;
  w: OW;
  locale: string | null;
  onAgain: () => void;
  label: string;
  rows?: boolean;
  burstEffect?: string | null;
  /** What a review that is gone says (a draft's check that ran out). */
  goneText?: string;
  /** Home Assistant may still run what this takes over: the summary gives no all-clear. */
  doubt?: boolean;
}) {
  if (state.state === 'idle') return null;
  if (state.state === 'gone' || state.state === 'changing' || state.state === 'failed') {
    const text =
      state.state === 'gone'
        ? (goneText ?? w.sheet.gone)
        : state.state === 'changing'
          ? w.sheet.changed
          : state.error?.code === 'unreachable'
            ? w.sheet.offline
            : state.error?.code === 'not_allowed'
              ? w.sheet.notAllowed
              : w.sheet.failed;
    return (
      <div className={op.state} role="alert" data-home-operation-state={state.state}>
        <Icon icon={TriangleAlert} size={16} />
        <span>{text}</span>
        {state.state !== 'gone' ? (
          <button type="button" className={cx(styles.btn, styles.small)} onClick={onAgain}>
            <Icon icon={RefreshCw} size={14} />
            {w.sheet.readAgain}
          </button>
        ) : null}
      </div>
    );
  }
  const review = state.review;
  if (!review)
    return (
      <p className={op.reading} data-home-operation-state="reading">
        <i className={c.spin} aria-hidden="true" />
        {w.sheet.reading}
      </p>
    );
  const view = homeOperationReviewView(review, {
    names,
    purpose,
    locale,
    burstEffect,
    ownershipInDoubt: doubt,
  });
  return (
    <div className={op.body} data-home-operation-state={state.state}>
      {state.restarted ? (
        <p className={op.note} role="status">
          <Icon icon={RefreshCw} size={14} />
          <span>{w.sheet.changed}</span>
        </p>
      ) : null}
      <OperationSummary view={view} w={w} />
      {rows ? <OperationRows view={view} label={label} /> : null}
      {view.progress ? (
        <p className={op.reading} role="status">
          <i className={c.spin} aria-hidden="true" />
          {view.progress}
        </p>
      ) : null}
    </div>
  );
}

/* Switching on --------------------------------------------------------------------------------------------------- */

/**
 * The sheet a switch on opens from 2.28 (from a row, an automation's page, the switch-over or Take over anyway): what
 * the automation sends and what every automation that switches on with it sends, each read whole, then Switch on,
 * which names what the person saw. A refusal stays in the sheet with why, and a changed review is read again.
 */
export function SwitchReviewHere({ r }: { r: HomeRulesHere }) {
  const ask = r.switching.review;
  return (
    <Modal
      open={!!ask}
      onOpenChange={(open) => !open && r.switching.cancelReview()}
      padded={false}
      width="lg"
      className={op.dlg}
    >
      {ask ? <SwitchReview key={`${ask.rule}:${ask.approve}`} r={r} /> : null}
    </Modal>
  );
}

function SwitchReview({ r }: { r: HomeRulesHere }) {
  const w = useLocaleWords(homeOperationWords);
  const names = useOperationNames(r);
  const ask = r.switching.review;
  const review = useHomeSwitchReview(r.app, ask?.rule ?? null, r.o.locale);
  const [refused, setRefused] = useState<HomeError | null>(null);
  const [busy, setBusy] = useState(false);
  const locale = r.o.locale ?? null;
  if (!ask) return null;
  const name = names.rule?.(ask.rule) ?? '';
  const peers = review.main.state === 'ready' ? review.main.review.together : [];
  const refusal = refused
    ? (homeOperationRefusalText(refused, { names, purpose: 'switch', locale }) ??
      homeAppErrorText(refused, { locale }))
    : null;
  const blockedPeer = review.peers.find(
    (p) => review.burstEffects.has(p.rule) || (p.review.state === 'ready' && !p.review.review.accepts),
  );
  const go = async () => {
    if (!review.reviewed || busy) return;
    setBusy(true);
    setRefused(null);
    const err = await r.switching.confirm(review.reviewed);
    setBusy(false);
    if (!err) return;
    setRefused(err);
    if (homeOperationLookAgain(err)) review.again();
  };
  const label = peers.length
    ? w.sheet.switchOnAll(peers.length + 1)
    : ask.approve
      ? w.sheet.approve
      : w.sheet.switchOn;
  return (
    <div className={op.sheet} data-home-operation-sheet={ask.rule}>
      <div className={op.head}>
        <ModalTitle className={op.title}>
          {fillWords(ask.approve ? w.sheet.approveTitle : w.sheet.switchOnTitle, { name })}
        </ModalTitle>
        <p className={op.lead}>{w.sheet.lead}</p>
        {peers.length ? <p className={op.lead}>{w.sheet.group(peers.length)}</p> : null}
        {ask.ownership ? (
          <p className={op.doubt} data-home-operation-ownership="">
            <Icon icon={TriangleAlert} size={15} />
            <span>{homeOwnershipReviewNote(ask.ownership, r.o)}</span>
          </p>
        ) : null}
      </div>
      <div className={op.scroll}>
        <section className={op.part} aria-label={name}>
          {peers.length ? <h3 className={op.partTitle}>{w.sheet.itself}</h3> : null}
          <OperationReviewBody
            state={review.main}
            burstEffect={review.burstEffects.get(ask.rule)}
            names={names}
            purpose="switch"
            w={w}
            locale={locale}
            onAgain={review.again}
            label={name}
            doubt={!!ask.ownership}
          />
        </section>
        {review.peers.map((p) => {
          const peerName = names.rule?.(p.rule) ?? w.sheet.also;
          const blocks =
            review.burstEffects.has(p.rule) || (p.review.state === 'ready' && !p.review.review.accepts);
          return (
            <details
              key={p.rule}
              className={op.peer}
              open={blocks || undefined}
              data-home-operation-peer={p.rule}
            >
              <summary>
                <Icon icon={ChevronDown} size={15} />
                <span>
                  <b>{peerName}</b>
                  <small>{w.sheet.also}</small>
                </span>
                {p.review.state === 'reading' ? <i className={c.spin} aria-hidden="true" /> : null}
                {blocks ? <Icon icon={TriangleAlert} size={15} /> : null}
              </summary>
              <OperationReviewBody
                state={p.review}
                burstEffect={review.burstEffects.get(p.rule)}
                names={names}
                purpose="switch"
                w={w}
                locale={locale}
                onAgain={review.again}
                label={peerName}
                doubt={!!ask.ownership}
              />
            </details>
          );
        })}
      </div>
      <div className={op.foot}>
        <div aria-live="polite" className={op.footNote}>
          {refusal ? (
            <p className={op.refused} role="alert" data-home-operation-refused="">
              <Icon icon={TriangleAlert} size={15} />
              <span>{refusal}</span>
            </p>
          ) : blockedPeer ? (
            <p className={op.refused}>
              <Icon icon={TriangleAlert} size={15} />
              <span>{fillWords(w.sheet.peerCant, { name: names.rule?.(blockedPeer.rule) ?? '' })}</span>
            </p>
          ) : review.reading && review.total > 1 ? (
            <span className={op.footHint}>
              {fillWords(w.sheet.peers, { read: String(review.read), total: String(review.total) })}
            </span>
          ) : review.reading ? (
            <span className={op.footHint}>{w.sheet.readAll}</span>
          ) : null}
        </div>
        <div className={op.acts}>
          <button
            type="button"
            className={cx(styles.btn, op.lg)}
            onClick={r.switching.cancelReview}
            data-home-operation-cancel=""
          >
            {w.sheet.cancel}
          </button>
          <button
            type="button"
            className={cx(styles.btn, op.lg, op.pri)}
            disabled={!review.reviewed || busy}
            aria-busy={busy || undefined}
            onClick={() => void go()}
            data-home-operation-switch=""
          >
            {busy ? w.sheet.switching : label}
          </button>
        </div>
      </div>
    </div>
  );
}

/* An automation's page ------------------------------------------------------------------------------------------- */

/**
 * What a saved automation sends now and the approval it holds, folded until opened; Approve again when its approval
 * no longer covers what it sends (terms changed since, or unreadable). Owners and admins of a Home box at 2.28.
 */
export function RuleOperationsCard({
  r,
  rule,
  on,
  burstEffect,
}: {
  r: HomeRulesHere;
  rule: string;
  on: boolean;
  burstEffect: string | null;
}) {
  const w = useLocaleWords(homeOperationWords);
  const names = useOperationNames(r);
  const [open, setOpen] = useState(false);
  const of = useMemo(() => ({ of: 'rule' as const, rule }), [rule]);
  // The approval shows from the first page; every step once opened.
  const glance = useHomeOperationReview(r.app, of, { firstPageOnly: true, limit: 1, enabled: !open });
  const whole = useHomeOperationReview(r.app, of, { enabled: open });
  const state = open ? whole.review : glance.review;
  const id = useId();
  const review = state.state === 'reading' || state.state === 'ready' ? state.review : null;
  const held = review?.held ?? null;
  const again =
    on &&
    !burstEffect &&
    review !== null &&
    (held === null || held.state === 'unreadable' || held.changed.length > 0);
  return (
    <section className={styles.card} data-home-rule-operations="">
      <div className={styles.ch}>
        <span className={cx(styles.ic, again && op.icWarn)} aria-hidden="true">
          <Icon icon={ShieldCheck} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{w.card.title}</h3>
          <small>{w.card.sub}</small>
        </div>
        <div className={op.chEnd}>
          {again ? (
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              onClick={() => r.switching.approve(rule)}
              data-home-rule-approve=""
            >
              {w.card.approveAgain}
            </button>
          ) : null}
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((v) => !v)}
            data-home-rule-operations-open=""
          >
            {open ? w.card.hide : w.card.show}
          </button>
        </div>
      </div>
      <div id={id} className={op.cardBody}>
        <OperationReviewBody
          state={state}
          names={names}
          purpose="look"
          w={w}
          locale={r.o.locale ?? null}
          onAgain={open ? whole.again : glance.again}
          label={w.card.title}
          rows={open}
          burstEffect={burstEffect}
        />
      </div>
    </section>
  );
}

/* The editors ---------------------------------------------------------------------------------------------------- */

/**
 * What a draft on the screen would send, before Save: read whole each time the Home box answers a new draft.
 * `reviewed` is the digest Save names once every step was read and Home would accept it; `blocked` says Save waits.
 * A Home box below 2.28 reviews nothing: `spoken` false, and Save works as before.
 */
export function useDraftOperationReview(r: HomeRulesHere | null, draft: string | null) {
  const spoken = homeOperationReviewsHere(r);
  const of = useMemo(() => (draft ? { of: 'draft' as const, draft } : null), [draft]);
  const { review, again } = useHomeOperationReview(r?.app ?? null, spoken ? of : null);
  const reviewed =
    review.state === 'ready' &&
    review.review.accepts &&
    review.review.effects.length === review.review.counts.effects
      ? review.review.digest
      : null;
  return { spoken, review, again, reviewed, blocked: spoken && draft !== null && reviewed === null };
}

/** The editor's card: what the draft would send, read again with each new draft. */
export function DraftOperationsCard({
  r,
  state,
  again,
  scene = false,
  held,
}: {
  r: HomeRulesHere;
  state: HomeOperationReviewState;
  again: () => void;
  scene?: boolean;
  /** A saved scene's own review, for the approval it holds now (its first page is enough). */
  held?: HomeOperationReviewState;
}) {
  const w = useLocaleWords(homeOperationWords);
  const names = useOperationNames(r);
  return (
    <section className={cx(styles.card, op.draft)} data-home-draft-operations={state.state}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={ShieldCheck} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{scene ? w.card.sceneTitle : w.card.draftTitle}</h3>
          <small>{w.card.draftSub}</small>
        </div>
      </div>
      <div className={op.cardBody} aria-live="polite">
        {held && (held.state === 'reading' || held.state === 'ready') && held.review ? (
          <HeldLine review={held} names={names} w={w} locale={r.o.locale ?? null} />
        ) : null}
        {state.state === 'idle' ? (
          <p className={op.reading}>{w.card.waiting}</p>
        ) : (
          <OperationReviewBody
            state={state}
            names={names}
            purpose="save"
            w={w}
            locale={r.o.locale ?? null}
            onAgain={again}
            label={scene ? w.card.sceneTitle : w.card.draftTitle}
            goneText={w.card.draftGone}
          />
        )}
      </div>
    </section>
  );
}

/** The approval a saved scene holds now, and what changed since. */
function HeldLine({
  review,
  names,
  w,
  locale,
}: {
  review: Extract<HomeOperationReviewState, { state: 'reading' | 'ready' }>;
  names: HomeOperationNames;
  w: OW;
  locale: string | null;
}) {
  if (!review.review) return null;
  const view = homeOperationReviewView(review.review, { names, purpose: 'look', locale });
  if (!view.grant.held) return null;
  return (
    <div className={op.grant} data-home-operation-held="">
      <small className={op.grantTitle}>{w.grant.title}</small>
      <p>{view.grant.held}</p>
      {view.grant.changed ? <p className={op.grantChanged}>{view.grant.changed}</p> : null}
    </div>
  );
}

/** Why a save was refused, from the refusal beside the error; null for an error older Home boxes also said. */
export function saveRefusalText(r: HomeRulesHere, names: HomeOperationNames, err: unknown): string | null {
  return homeOperationRefusalText(homeAppError(err), { names, purpose: 'save', locale: r.o.locale ?? null });
}

/* Bring in ------------------------------------------------------------------------------------------------------- */

/**
 * What Bring in counted of operations, under its preview or after it brought the home in: `answer` is the preview or
 * commit as the Home box answered it, whose `operations` only a Home box at 2.28 or later says; nothing below.
 */
export function ImportOperationsNote({
  answer,
  locale,
  children,
}: {
  answer: unknown;
  locale: string | null;
  children?: ReactNode;
}) {
  const w = useLocaleWords(homeOperationWords);
  const counts = (answer as { operations?: ImportOperationCounts } | null | undefined)?.operations;
  const lines = homeImportOperationLines(counts, { locale });
  if (!lines) return null;
  return (
    <div className={op.importNote} data-home-import-operations="">
      <b>{w.bringIn.title}</b>
      <ul>
        {lines.lines.map((l) => (
          <li key={l.key} className={cx(l.warn && op.warnLine)}>
            <Icon icon={l.warn ? TriangleAlert : ShieldCheck} size={14} />
            <span>{l.text}</span>
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}

/**
 * The calls the last Bring in left with Home Assistant, a page at a time: counted by why and by kind, then each by its
 * place in the automation or script. Owners and admins of a Home box at 2.28.
 */
export function ImportGapsCard({ r, enabled = true }: { r: HomeRulesHere; enabled?: boolean }) {
  const w = useLocaleWords(homeOperationWords);
  const { gaps, restarted, more, again } = useHomeImportGaps(r.app, enabled && homeOperationReviewsHere(r));
  if (!homeOperationReviewsHere(r) || gaps.state === 'idle') return null;
  return (
    <section className={styles.card} data-home-import-gaps={gaps.state}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Layers} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{w.gaps.title}</h3>
          <small>{w.gaps.lead}</small>
        </div>
      </div>
      <GapsBody
        state={gaps}
        restarted={restarted}
        more={more}
        again={again}
        w={w}
        locale={r.o.locale ?? null}
      />
    </section>
  );
}

function GapsBody({
  state,
  restarted,
  more,
  again,
  w,
  locale,
}: {
  state: HomeImportGapsState;
  restarted: boolean;
  more: () => void;
  again: () => void;
  w: OW;
  locale: string | null;
}) {
  if (state.state === 'idle') return null;
  if (state.state === 'none')
    return (
      <div className={styles.notice}>
        <span>{w.gaps.noList}</span>
      </div>
    );
  const gaps =
    state.state === 'ready' || state.state === 'reading' || state.state === 'failed' ? state.gaps : null;
  if (!gaps) {
    if (state.state === 'failed')
      return (
        <div className={op.state} role="alert">
          <Icon icon={TriangleAlert} size={16} />
          <span>{state.error?.code === 'unreachable' ? w.gaps.offline : w.gaps.failed}</span>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={again}>
            <Icon icon={RefreshCw} size={14} />
            {w.gaps.readAgain}
          </button>
        </div>
      );
    return (
      <p className={op.reading}>
        <i className={c.spin} aria-hidden="true" />
        {w.sheet.reading}
      </p>
    );
  }
  const view = homeImportGapsView(gaps, { locale });
  if (gaps.total === 0 && !gaps.skipped)
    return (
      <div className={styles.notice}>
        <span>{w.gaps.none}</span>
      </div>
    );
  return (
    <div className={op.cardBody}>
      {restarted ? (
        <p className={op.note} role="status">
          <Icon icon={RefreshCw} size={14} />
          <span>{w.gaps.changed}</span>
        </p>
      ) : null}
      <p className={op.counts}>
        {view.total} · {view.kept}
      </p>
      {view.skipped ? <p className={cx(op.note, op.warnLine)}>{view.skipped}</p> : null}
      <div className={op.tallies}>
        <div>
          <small>{w.gaps.byReason}</small>
          <ul>
            {view.reasons.map((x) => (
              <li key={x.key}>
                <span>{x.label}</span>
                <b>{x.count}</b>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <small>{w.gaps.byFamily}</small>
          <ul>
            {view.families.map((x) => (
              <li key={x.key}>
                <span>{x.label}</span>
                <b>{x.count}</b>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <ul className={op.gaps} data-home-import-gap-rows="">
        {view.rows.map((g) => (
          <li key={g.key} className={op.gap}>
            <b>{g.title}</b>
            <small>
              {g.source} · <span className={op.mono}>{g.place}</span>
            </small>
            <small>{g.reason}</small>
          </li>
        ))}
      </ul>
      {state.state === 'failed' ? (
        <p className={op.refused} role="alert">
          <Icon icon={TriangleAlert} size={15} />
          <span>{state.error?.code === 'unreachable' ? w.gaps.offline : w.gaps.failed}</span>
        </p>
      ) : null}
      {view.more ? (
        <div className={styles.tfoot}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={more}
            disabled={state.state === 'reading'}
            aria-busy={state.state === 'reading' || undefined}
            data-home-import-gaps-more=""
          >
            {w.gaps.more}
          </button>
        </div>
      ) : null}
    </div>
  );
}
