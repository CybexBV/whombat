/**
 * Only the Whombat logo: its geometry and `<WhombatLogo>`, without the other marks (`@whombat/brand/react` has those
 * too). Boot, loading and sign-in screens import this, so the first page doesn't carry every connection's logo.
 */
import { type CSSProperties, type ReactElement, useMemo } from 'react';
import { buildLogo, type LogoProduct, type LogoVariant } from './logoShapes.js';
import { renderNode } from './renderNode.js';

export * from './logoShapes.js';

export interface WhombatLogoProps {
  product?: LogoProduct;
  /** `symbol` (default) or `lockup` (symbol + wordmark). */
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
  product = 'whombat',
  variant = 'symbol',
  height,
  label,
  className,
  style,
}: WhombatLogoProps): ReactElement {
  const tree = useMemo(
    () => buildLogo({ product, variant, height, color: 'currentColor' }),
    [product, variant, height],
  );
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };
  return renderNode(tree, {
    'data-logo': variant,
    'data-product': product,
    focusable: 'false',
    className,
    style: { display: 'block', flex: 'none', ...style, color: 'var(--logo)' },
    ...a11y,
  });
}
