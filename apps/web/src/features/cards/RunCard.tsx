import { runAttention, runAttentionLabel, runFrame } from '@whombat/client';
import type { Run } from '@whombat/core/domain';
import { formatAdditions, formatDeletions, formatTestsPassing, plural } from '@whombat/core/text';
import { cx } from '../../components/cx';
import { CARD_FRAME_WORDS } from '../../i18n/clientWords';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { runControls } from '../runs/runModel';
import { CardFrame, FrameButton, frameStyles as f } from './CardFrame';
import { runBranchHref, runHref } from './links';
import { CardLink, DiffStatText, type NavigateHandler } from './parts';
import run from './RunCard.module.css';

export interface RunCardProps {
  run: Run;
  onNavigate?: NavigateHandler;
  /** The branch room's link with its repo (`usePrHref`, AP-497); by default the PR number alone. */
  branchHref?: string | null;
  /** Try again on a failed run, as on its page (AP-699): the run page's `runs.retry` (`useRunControl`). */
  onRetry?: () => void;
  /** The retry was sent and hasn't answered yet. */
  retrying?: boolean;
  /** The viewer is a member: the run page and its branch room are the owner's, so the card links to neither. */
  member?: boolean;
}

/**
 * Run card, in the cards' one layout (docs/decisions/chat-threads-cards.md): its status (Working, Paused, Done, Didn’t
 * finish, Taken over) with when it started or ended, its title, what it does now (“Now: …”) or how it ended, the 6px bar
 * (width transition .6s), why a live run needs a person (`Run.attention`, CT-197; AP-597), then Watch run, Branch room
 * and Try again on a failed run where the run page offers it (`runControls`, AP-699). The run's number, branch, tests and
 * changes are under Details. Realtime `run.updated` events patch the embedded run, so the card streams.
 */
export function RunCard({
  run: r,
  onNavigate,
  branchHref: givenBranchHref,
  onRetry,
  retrying = false,
  member = false,
}: RunCardProps) {
  const { t } = useWebI18n();
  const branchHref = member ? null : givenBranchHref === undefined ? runBranchHref(r) : givenBranchHref;
  const retry = runControls(r.status).retry && onRetry !== undefined;
  const passing = r.tests !== null && r.tests.total > 0 && r.tests.passed >= r.tests.total;
  const progress = Math.max(0, Math.min(100, r.progress));
  const attention = runAttention(r);
  const frame = runFrame(r);
  return (
    <CardFrame
      card="run"
      frame={frame}
      className={run.card}
      data={{ 'data-status': r.status }}
      content={
        <>
          <div
            className={run.track}
            role="progressbar"
            aria-label={t('cards.runProgress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
          >
            <div className={run.bar} style={{ width: `${progress}%` }} />
          </div>
          {attention && (
            <p className={run.attention} data-testid="run-attention">
              <span className={run.attentionLabel}>{runAttentionLabel(currentLocale())}</span> · {attention}
            </p>
          )}
        </>
      }
      actions={
        <>
          {!member && (
            <CardLink href={runHref(r)} onNavigate={onNavigate} className={cx(f.button, f.main)}>
              {t('cards.watchRun')}
            </CardLink>
          )}
          {branchHref && (
            <CardLink href={branchHref} onNavigate={onNavigate} className={cx(f.button, f.other)}>
              {t('cards.branchRoom')}
            </CardLink>
          )}
          {retry && (
            <FrameButton disabled={retrying} aria-busy={retrying || undefined} onClick={onRetry}>
              {t('common.tryAgain')}
            </FrameButton>
          )}
        </>
      }
      details={
        <dl className={f.facts}>
          <dt>{CARD_FRAME_WORDS.runTerm}</dt>
          <dd>#{r.number}</dd>
          <dt>{CARD_FRAME_WORDS.branch}</dt>
          <dd>{r.branch}</dd>
          {r.tests && (
            <>
              <dt>{t('cards.tests')}</dt>
              <dd className={cx(run.tests, passing && run.testsPassing)}>
                {formatTestsPassing(r.tests, currentLocale())}
              </dd>
            </>
          )}
          <dt>{t('cards.changes')}</dt>
          <dd>
            <DiffStatText
              add={formatAdditions(r.diff.add)}
              del={formatDeletions(r.diff.del)}
              suffix={<span className={run.files}>· {plural(r.diff.files, 'file')}</span>}
            />
          </dd>
        </dl>
      }
    />
  );
}
