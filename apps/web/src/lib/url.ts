/**
 * The address to open in a new tab, or null when it isn't a plain web page. Links on cards and jobs come from agents
 * and other machines (T3 Code's thread pages are ordinary http(s) addresses), so anything else — `javascript:`,
 * `data:`, `vbscript:`, a file — is never handed to the browser.
 */
export function safeExternalHref(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
}

/** Opens a web address in a new tab without giving the page a handle on this one; anything else is ignored. */
export function openExternal(url: string | null | undefined): void {
  const href = safeExternalHref(url);
  if (href) window.open(href, '_blank', 'noopener,noreferrer');
}

/** An address's host (`example.com:8080`), or the text itself when it isn't an address. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
