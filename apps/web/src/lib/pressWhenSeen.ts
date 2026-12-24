/**
 * A list's “Show more” that presses itself when the person scrolls down to it (docs/decisions/reply-fold.md): the next
 * page is there before they look for it, and nobody has to press for it. Give it to the button as its `ref`. The button
 * stays for a keyboard and for a browser that can't tell what is on screen. Only for a list with nothing to reach
 * under it: what stands below would keep moving away.
 */

/** A page that came in moves the button at least this far, in px; a page that failed leaves it where it was. */
const MOVED_PX = 8;

export function pressWhenSeen(button: HTMLButtonElement | null): (() => void) | undefined {
  if (!button || typeof IntersectionObserver === 'undefined') return undefined;
  let seen = false;
  let pressedAt: number | null = null;
  const press = () => {
    if (!seen || button.disabled || !button.isConnected) return;
    // Still on screen after a press: again only when a page came in, never over and over for one that fails.
    const top = button.getBoundingClientRect().top;
    if (pressedAt !== null && Math.abs(top - pressedAt) < MOVED_PX) return;
    pressedAt = top;
    button.click();
  };
  const onScreen = new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting ?? false;
    if (!seen) pressedAt = null;
    press();
  });
  // Disabled while a page loads; enabled again, it may still be on screen when the page was short.
  const onReady = new MutationObserver(press);
  onScreen.observe(button);
  onReady.observe(button, { attributes: true, attributeFilter: ['disabled'] });
  return () => {
    onScreen.disconnect();
    onReady.disconnect();
  };
}
