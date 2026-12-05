import { countVisibleNeedsYou } from '@whombat/client/session';
import { unifiedWords, type WhombatPoolSnapshot } from '@whombat/client/unified';
import type { BurrowPurpose } from '@whombat/core';
import { Layers, Plus, User } from 'lucide-react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';
import { accentClassName, PurposeGlyph } from './WhombatPill';

function monogramOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words[0] && words[1]) {
    return `${words[0].charAt(0)}${words[1].charAt(0)}`.toUpperCase();
  }
  const single = words[0] ?? '';
  if (single.length >= 2) {
    return `${single.charAt(0).toUpperCase()}${single.charAt(1).toLowerCase()}`;
  }
  return single ? single.toUpperCase() : 'W';
}

function visibleWaitingCount(box: WhombatPoolSnapshot): number {
  return box.needsYou.length > 0 ? countVisibleNeedsYou(box.needsYou) : box.waitingCount;
}

export type RailSelection = { kind: 'all'; tab: 'inbox' | 'chat' } | { kind: 'box'; device: string };

export interface WhombatRailProps {
  boxes: readonly WhombatPoolSnapshot[];
  selection: RailSelection;
  onSelectAll: () => void;
  onSelectBox: (device: string) => void;
  onAdd?: () => void;
  onAccount?: () => void;
}

/**
 * Left vertical Whombat switcher rail for `app.whombat.com`:
 * All Whombats (Unified Inbox & Chat) at top, each Whombat below with its purpose icon (or 2-letter monogram
 * when a purpose repeats), accent colour, live status dot and waiting badge, plus Add a Whombat and Account.
 */
export function WhombatRail({
  boxes,
  selection,
  onSelectAll,
  onSelectBox,
  onAdd,
  onAccount,
}: WhombatRailProps) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale).rail;
  const totalWaiting = boxes.reduce((sum, b) => sum + visibleWaitingCount(b), 0);

  const purposeCounts = new Map<BurrowPurpose, number>();
  for (const box of boxes) {
    if (box.purpose && box.purpose !== 'general') {
      purposeCounts.set(box.purpose, (purposeCounts.get(box.purpose) ?? 0) + 1);
    }
  }

  return (
    <nav className={styles.rail} aria-label={w.navigationLabel}>
      <button
        type="button"
        className={cx(styles.railBtn, selection.kind === 'all' && styles.railBtnActive)}
        onClick={onSelectAll}
        title={w.allWhombats}
        aria-label={totalWaiting > 0 ? `${w.allWhombats} (${w.waiting(totalWaiting)})` : w.allWhombats}
        aria-current={selection.kind === 'all' ? 'page' : undefined}
      >
        <Layers size={20} aria-hidden="true" />
        {totalWaiting > 0 && (
          <span className={styles.railBadge}>{totalWaiting > 99 ? '99+' : totalWaiting}</span>
        )}
      </button>

      <div className={styles.railDivider} aria-hidden="true" />

      <div className={styles.railList}>
        {boxes.map((box) => {
          const active = selection.kind === 'box' && selection.device === box.device;
          const waiting = visibleWaitingCount(box);
          const showPurposeGlyph =
            box.purpose !== null && box.purpose !== 'general' && purposeCounts.get(box.purpose) === 1;
          const dotClass =
            box.status === 'open'
              ? styles.railDotOpen
              : box.status === 'connecting' || box.status === 'updating'
                ? styles.railDotWarn
                : styles.railDotOffline;
          const statusLabel =
            box.status === 'open'
              ? ''
              : box.status === 'updating'
                ? ` · ${w.updating}`
                : box.status === 'connecting'
                  ? ` · ${w.connecting}`
                  : box.status === 'unenrolled'
                    ? ` · ${w.needsSetup}`
                    : ` · ${w.offline}`;
          const label =
            waiting > 0 ? `${box.name}${statusLabel} (${w.waiting(waiting)})` : `${box.name}${statusLabel}`;

          return (
            <button
              key={box.device}
              type="button"
              className={cx(
                styles.railBtn,
                styles.railTile,
                accentClassName(box.accent),
                active && styles.railTileActive,
              )}
              onClick={() => onSelectBox(box.device)}
              title={label}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
            >
              {showPurposeGlyph ? (
                <PurposeGlyph purpose={box.purpose} size={19} />
              ) : (
                <span className={styles.railMonogram} aria-hidden="true">
                  {monogramOf(box.name)}
                </span>
              )}
              <span className={cx(styles.railDot, dotClass)} aria-hidden="true" />
              {waiting > 0 && <span className={styles.railBadge}>{waiting > 99 ? '99+' : waiting}</span>}
            </button>
          );
        })}
      </div>

      {(onAdd || onAccount) && (
        <div className={styles.railBottom}>
          {onAdd && (
            <button
              type="button"
              className={styles.railBtn}
              onClick={onAdd}
              title={w.addWhombat}
              aria-label={w.addWhombat}
            >
              <Plus size={20} aria-hidden="true" />
            </button>
          )}
          {onAccount && (
            <button
              type="button"
              className={styles.railBtn}
              onClick={onAccount}
              title={w.account}
              aria-label={w.account}
            >
              <User size={19} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </nav>
  );
}
