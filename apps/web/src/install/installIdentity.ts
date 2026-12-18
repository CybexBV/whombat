/**
 * Which app the open page installs as. `index.html` names Whombat's manifest and icon for every address; on Home's
 * pages this swaps in Home's (its own id, start page `/homebox`, scope and icons), at the first load and whenever the
 * address changes in the page (a link, Back), so Install, Add to Home Screen and an installed app's updates always see
 * the product that is showing. No inline script: it runs from the page's own module, under the strict policy.
 */
import { WEB_PRODUCT_IDENTITY, type WebProduct, webProductOfPath } from './webProduct';

/** Titles nothing has named yet: a page's own title (an unread count, a shared page's name) is left alone. */
const BARE_TITLES = new Set(['', ...Object.values(WEB_PRODUCT_IDENTITY).map((i) => i.name)]);

function setLink(doc: Document, rel: string, href: string): void {
  let link = doc.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = doc.createElement('link');
    link.rel = rel;
    doc.head.append(link);
  }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

function setMeta(doc: Document, name: string, content: string): void {
  let meta = doc.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = name;
    doc.head.append(meta);
  }
  if (meta.content !== content) meta.content = content;
}

/** Points the page at `product`'s manifest, home-screen icon and name. */
export function applyInstallIdentity(doc: Document, product: WebProduct): void {
  const identity = WEB_PRODUCT_IDENTITY[product];
  setLink(doc, 'manifest', identity.manifest);
  setLink(doc, 'apple-touch-icon', identity.appleTouchIcon);
  setMeta(doc, 'apple-mobile-web-app-title', identity.name);
  if (BARE_TITLES.has(doc.title)) doc.title = identity.name;
}

type HistoryWrite = 'pushState' | 'replaceState';

/**
 * Keeps the page's install identity with its address from now on. Returns the undo (tests). The router changes the
 * address through `history`, so its two writes are followed as well as Back and Forward; a failure here never stops a
 * navigation.
 */
export function watchInstallIdentity(win: Window = window): () => void {
  let current: WebProduct | null = null;
  const apply = () => {
    try {
      const next = webProductOfPath(win.location.pathname);
      if (next === current) return;
      current = next;
      applyInstallIdentity(win.document, next);
    } catch {
      // The page keeps the identity it has.
    }
  };
  apply();
  const history = win.history;
  const own = new Map<HistoryWrite, History[HistoryWrite] | undefined>();
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method];
    own.set(method, Object.hasOwn(history, method) ? original : undefined);
    history[method] = function write(this: History, ...args: Parameters<History[HistoryWrite]>) {
      const out = original.apply(this, args);
      apply();
      return out;
    };
  }
  win.addEventListener('popstate', apply);
  return () => {
    win.removeEventListener('popstate', apply);
    for (const [method, original] of own) {
      if (original) history[method] = original;
      else delete (history as Partial<History>)[method];
    }
  };
}
