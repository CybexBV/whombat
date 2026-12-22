/**
 * Whombat Home at a phone's width: what a finger presses is 44px wide and high, measured where a press really lands
 * (`elementFromPoint`), so an area around a small control counts and one a neighbour covers doesn't.
 */
import { expect, settle, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const family = 'dashboards/hb_familyaaaaaaaaaa';

/** The buttons, links and switches with less than 44px around their middle, on the page as it stands. */
function missed(): string[] {
  const inSentence = (el: Element) =>
    getComputedStyle(el).display === 'inline' &&
    [...(el.parentElement?.childNodes ?? [])].some(
      (n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 2,
    );
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(
    'a[href], button, [role="switch"], [role="slider"]',
  )) {
    // Not what a closed part keeps, nor a widget's picture in the editor; a link in a sentence is as high as its line.
    if (
      !el.checkVisibility({ visibilityProperty: true }) ||
      el.matches(':disabled') ||
      el.closest('[inert]') ||
      inSentence(el)
    )
      continue;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    // How far a press may be from the middle, one way, and still land on it.
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 44 && el.contains(document.elementFromPoint(x + dx * n, y + dy * n))) n++;
      return n;
    };
    const [wide, high] = [reach(-1, 0) + reach(1, 0), reach(0, -1) + reach(0, 1)];
    if (wide < 44 || high < 44)
      out.push(`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim()}: ${wide} × ${high}`);
  }
  return out;
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

for (const [name, path, ready] of [
  ['start', '', '[data-dash-room]'],
  ['kitchen dashboard', `/${family}?page=kitchen`, '[data-dash-light]'],
  ['lights dashboard', `/${family}?page=lights`, '[data-dash-light]'],
  ['dashboard editor', `/${family}/edit`, '[data-dash-add-section]'],
  ['room', '/rooms/kitchen', '[data-room-card="lights"]'],
  ['routines', '/routines', '[role="switch"]'],
  ['settings, Control', '/settings?section=control', '[role="switch"]'],
] as const)
  test(`${name}: a finger has 44px on everything it presses`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-home-dashboards', 'family');
      localStorage.setItem('whombat:fixture-home-household', 'ready');
    });
    await page.goto(`/homebox/${box}${path}`);
    await expect(page.locator(ready).first()).toBeVisible();
    await settle(page);
    expect(await page.evaluate(missed)).toEqual([]);
  });
