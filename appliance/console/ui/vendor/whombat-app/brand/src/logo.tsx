/**
 * Only the Whombat logo: its geometry and `<WhombatLogo>`, without the other marks (`@whombat/brand/react` has those
 * too). Boot, loading and sign-in screens import this, so the first page doesn't carry every connection's logo.
 */
import { type CSSProperties, type ReactElement, useId, useMemo } from 'react';
import { buildLogo, type LogoVariant } from './logoShapes.js';
import { renderNode } from './renderNode.js';

export * from './logoShapes.js';

export interface WhombatLogoProps {
  /** `symbol` (the face, default) or `lockup` (face + wordmark). */
  variant?: LogoVariant;
  /** Height in px; the width follows. At 32 px and below the small symbol is drawn. */
  height: number;
  /** Accessible name ("Whombat"). Omit when decorative, e.g. next to visible text. */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * The Whombat logo, one flat color: `var(--logo)` (burrow ink on light, paper on dark). The brand rules
 * forbid other colors, so there is no color prop.
 */
export function WhombatLogo({
  variant = 'symbol',
  height,
  label,
  className,
  style,
}: WhombatLogoProps): ReactElement {
  const id = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const tree = useMemo(
    () => buildLogo({ variant, height, color: 'currentColor', idPrefix: `wl${id}` }),
    [variant, height, id],
  );
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };
  return renderNode(tree, {
    'data-logo': variant,
    focusable: 'false',
    className,
    style: { display: 'block', flex: 'none', ...style, color: 'var(--logo)' },
    ...a11y,
  });
}
