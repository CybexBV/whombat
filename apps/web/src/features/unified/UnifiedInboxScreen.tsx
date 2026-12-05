import {
  buildUnifiedInbox,
  type UnifiedInboxRow,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import { WifiOff } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';
import { accentClassName, WhombatPill } from './WhombatPill';

export interface UnifiedInboxScreenProps {
  boxes: readonly WhombatPoolSnapshot[];
  onOpenWhombat: (device: string, targetPath?: string) => void;
  onDecideApproval?: (row: UnifiedInboxRow, decision: 'approve' | 'decline') => Promise<void>;
}

function inboxItemPath(row: UnifiedInboxRow): string {
  if (row.item.href?.startsWith('/')) return row.item.href;
  const slug = row.whombat.burrowSlug;
  if (!slug) return '/inbox';
  return `/${encodeURIComponent(slug)}/inbox`;
}

/**
 * Unified Inbox across every Whombat: merges `Needs you` items with unmistakable Whombat colour pills,
 * production caution highlights for Helpdesk/Finance approvals, and inline approve/decline actions.
 */
export function UnifiedInboxScreen({ boxes, onOpenWhombat, onDecideApproval }: UnifiedInboxScreenProps) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale).inbox;
  const [filterDeviceId, setFilterDeviceId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const model = buildUnifiedInbox(boxes, { filterDeviceId, locale });

  const decide = async (row: UnifiedInboxRow, decision: 'approve' | 'decline') => {
    if (!onDecideApproval) return;
    setBusyKey(row.key);
    setActionError(null);
    try {
      await onDecideApproval(row, decision);
    } catch {
      setActionError(w.actionFailed);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className={styles.scrollArea}>
      <div className={styles.pageWrap}>
        <div>
          <h1 className={styles.heading}>{w.title}</h1>
          <p className={styles.sub}>{w.subtitle}</p>
        </div>

        <div className={styles.chips} role="tablist" aria-label={w.title}>
          {model.chips.map((chip) => (
            <button
              key={chip.device ?? 'all'}
              type="button"
              role="tab"
              aria-selected={chip.selected}
              className={cx(
                styles.chip,
                chip.accent && accentClassName(chip.accent),
                chip.selected && styles.chipSelected,
              )}
              onClick={() => setFilterDeviceId(chip.device)}
            >
              {chip.accent && <span className={styles.chipDot} aria-hidden="true" />}
              <span>{chip.label}</span>
              {chip.count > 0 && <span className={styles.tabCount}>{chip.count}</span>}
            </button>
          ))}
        </div>

        {model.offlineBannerText && (
          <div className={styles.offlineBanner} role="status">
            <WifiOff size={15} aria-hidden="true" />
            <span className={styles.offlineBannerText}>{model.offlineBannerText}</span>
          </div>
        )}

        {actionError && (
          <p className={styles.inlineError} role="alert">
            {actionError}
          </p>
        )}

        {model.rows.length === 0 ? (
          <div className={styles.emptyState}>{model.emptyText}</div>
        ) : (
          <div className={styles.inboxList}>
            {model.rows.map((row) => {
              const approvalNum = row.item.approvalNumber;
              const canDecide = Boolean(onDecideApproval && approvalNum !== undefined && row.actionable);
              const busy = busyKey === row.key;
              return (
                <article
                  key={row.key}
                  className={cx(styles.inboxCard, row.productionCaution && styles.inboxCardProduction)}
                >
                  <div className={styles.inboxCardTop}>
                    <WhombatPill
                      name={row.whombat.name}
                      purpose={row.whombat.purpose}
                      accent={row.whombat.accent}
                      productionCaution={row.productionCaution}
                      productionLabel={w.productionBadge}
                    />
                  </div>
                  <div>
                    <h2 className={styles.inboxTitle}>{row.item.title}</h2>
                    {row.item.body && <p className={styles.inboxBody}>{row.item.body}</p>}
                  </div>
                  {row.productionCaution && canDecide && (
                    <p className={styles.productionHint}>{w.productionHint(row.whombat.name)}</p>
                  )}
                  <div className={styles.actionsRow}>
                    {canDecide && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void decide(row, 'approve')}
                        >
                          {w.approve}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void decide(row, 'decline')}
                        >
                          {w.decline}
                        </Button>
                      </>
                    )}
                    <Button
                      variant={canDecide ? 'ghost' : 'secondary'}
                      size="sm"
                      onClick={() => onOpenWhombat(row.whombat.device, inboxItemPath(row))}
                    >
                      {w.open}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
