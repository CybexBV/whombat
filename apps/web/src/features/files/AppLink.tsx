import type { AnchorHTMLAttributes, FocusEvent, MouseEvent, PointerEvent } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { useLinkIntent } from '../../app/routing/prefetch';

/**
 * A real link to an app path (`/files/c/general?folder=…`) that navigates in the app; modified clicks open a tab. Rested
 * on, reached by the keyboard or pressed, it fetches what it opens first (`useLinkIntent`): the screen's code and, for
 * the places that have them, their first reads. The caller's own handlers run too.
 */
export function AppLink({
  href,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  onBlur,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const navigateHref = useNavigateHref();
  const intent = useLinkIntent(href);
  return (
    <a
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
          return;
        event.preventDefault();
        navigateHref(href);
      }}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event);
        intent.onPointerEnter(event);
      }}
      onPointerLeave={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(event);
        intent.onPointerLeave(event);
      }}
      onPointerDown={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerDown?.(event);
        intent.onPointerDown(event);
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event);
        intent.onFocus(event);
      }}
      onBlur={(event: FocusEvent<HTMLAnchorElement>) => {
        onBlur?.(event);
        intent.onBlur(event);
      }}
      {...rest}
    />
  );
}
