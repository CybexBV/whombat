/** React DOM renderer: `<WhombatLogo>` (symbol or horizontal lockup) in the `logo` theme color, and `<BrandMark>`. */
import { type ReactElement, useMemo } from 'react';
import { buildBrandMark, type MarkLike, markKey } from './marks.js';
import { renderNode } from './renderNode.js';

export { WhombatLogo, type WhombatLogoProps } from './logo.js';

export interface BrandMarkProps {
  /** A bundled mark by its name, or a connection's own logo. */
  mark: MarkLike;
  /** Square size in px (guide choices use 24). */
  size: number;
  className?: string;
}

/**
 * Another company's mark (AG-16), drawn as its owner publishes it: fixed colours, or the text colour for marks
 * published in flat black or white. Always decorative: the provider's name is in the text beside it.
 */
export function BrandMark({ mark, size, className }: BrandMarkProps): ReactElement {
  const tree = useMemo(() => buildBrandMark(mark, size), [mark, size]);
  return renderNode(tree, {
    'data-mark': markKey(mark),
    'aria-hidden': true,
    focusable: 'false',
    className,
    style: { display: 'block', flex: 'none' },
  });
}
