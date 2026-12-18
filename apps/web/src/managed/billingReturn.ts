import { openedFromHome } from '../features/homeBoxApp/homeOnlyPath';

// Checkout, cancellation and the subscription portal all return to shared account pages. Remember only the
// product in this tab, never an address, an account, a code or anything from the payment page.
const HOME_BILLING = 'whombat.home-billing';

export function rememberBillingProduct() {
  try {
    if (openedFromHome(window.location.search)) window.sessionStorage.setItem(HOME_BILLING, '1');
    else window.sessionStorage.removeItem(HOME_BILLING);
  } catch {
    // The shared account page still works with storage turned off.
  }
}

/** Consume the hint once on return. An explicit product always wins. */
export function initialManagedLocation(): string {
  const { pathname, search, hash } = window.location;
  try {
    const home = window.sessionStorage.getItem(HOME_BILLING) === '1';
    if (home) window.sessionStorage.removeItem(HOME_BILLING);
    if (home && (pathname === '/billing' || pathname === '/account')) {
      const query = new URLSearchParams(search);
      if (!query.has('app')) {
        query.set('app', 'home');
        const path = `${pathname}?${query}`;
        window.history.replaceState(window.history.state, '', path + hash);
        return path;
      }
    }
  } catch {
    // No tab storage or history access.
  }
  return pathname + search;
}
