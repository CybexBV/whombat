import type { BurrowAccent, BurrowPurpose } from '@whombat/core';
import { Code2, Headset, Home, ReceiptEuro, Server, ShieldAlert, Sparkles } from 'lucide-react';
import { cx } from '../../components/cx';
import styles from './unified.module.css';

export function accentClassName(accent: BurrowAccent | null | undefined): string | undefined {
  switch (accent) {
    case 'green':
      return styles.accentGreen;
    case 'blue':
      return styles.accentBlue;
    case 'amber':
      return styles.accentAmber;
    case 'purple':
      return styles.accentPurple;
    case 'teal':
      return styles.accentTeal;
    default:
      return styles.accentSlate;
  }
}

export function PurposeGlyph({
  purpose,
  size = 16,
}: {
  purpose: BurrowPurpose | null | undefined;
  size?: number;
}) {
  switch (purpose) {
    case 'home':
      return <Home size={size} aria-hidden="true" />;
    case 'homelab':
      return <Server size={size} aria-hidden="true" />;
    case 'helpdesk':
      return <Headset size={size} aria-hidden="true" />;
    case 'software':
      return <Code2 size={size} aria-hidden="true" />;
    case 'finance':
      return <ReceiptEuro size={size} aria-hidden="true" />;
    default:
      return <Sparkles size={size} aria-hidden="true" />;
  }
}

export interface WhombatPillProps {
  name: string;
  purpose: BurrowPurpose | null | undefined;
  accent: BurrowAccent;
  productionCaution?: boolean;
  productionLabel?: string;
  compact?: boolean;
}

/** Coloured pill showing a Whombat's purpose icon and name across Unified Inbox, Unified Chat, and composers. */
export function WhombatPill({
  name,
  purpose,
  accent,
  productionCaution = false,
  productionLabel,
  compact = false,
}: WhombatPillProps) {
  return (
    <span className={cx(styles.pill, accentClassName(accent), compact && styles.pillCompact)}>
      <PurposeGlyph purpose={purpose} size={compact ? 12 : 14} />
      <span className={styles.pillName}>{name}</span>
      {productionCaution && productionLabel && (
        <span className={styles.productionTag}>
          <ShieldAlert size={11} aria-hidden="true" />
          {productionLabel}
        </span>
      )}
    </span>
  );
}
