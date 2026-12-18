/**
 * Which app the open page installs as. `index.html` names Whombat's manifest and icons for every address; on Home's
 * pages this swaps in Home's (its own id, start page `/homebox`, scope, icons and tab icon), at the first load and
 * whenever the address changes in the page (a link, Back), so Install, Add to Home Screen, an installed app's updates
 * and the tab always show the product that is showing. No inline script: it runs from the page's own module, under the
 * strict policy.
 */
import { WEB_PRODUCT_IDENTITY, type WebProduct, type WebProductIcon, webProductOfPath } from './webProduct';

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

/**
 * Gives the tab `icons`. Ones that already say so are left alone; otherwise the page's icons are replaced by new
 * elements, so a page that later puts back an icon it changed itself (the unread dot) puts back none of the other
 * product's.
 */
function setIcons(doc: Document, icons: readonly WebProductIcon[]): void {
  const links = [...doc.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
  if (
    links.length === icons.length &&
    links.every((link, i) => {
      const icon = icons[i];
      return (
        icon !== undefined &&
        link.getAttribute('href') === icon.href &&
        (link.getAttribute('type') ?? undefined) === icon.type &&
        (link.getAttribute('sizes') ?? undefined) === icon.sizes
      );
    })
  )
    return;
  const made = icons.map((icon) => {
    const link = doc.createElement('link');
    link.rel = 'icon';
    link.setAttribute('href', icon.href);
    if (icon.type) link.setAttribute('type', icon.type);
    if (icon.sizes) link.setAttribute('sizes', icon.sizes);
    return link;
  });
  const first = links[0];
  if (first) first.before(...made);
  else doc.head.append(...made);
  for (const link of links) link.remove();
}

/** Points the page at `product`'s manifest, home-screen icon, tab icon and name. */
export function applyInstallIdentity(doc: Document, product: WebProduct): void {
  const identity = WEB_PRODUCT_IDENTITY[product];
  setIcons(doc, identity.icons);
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
