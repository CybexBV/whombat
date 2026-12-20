import type { QueryClient } from '@tanstack/react-query';
import { isBurrowRoutePath } from '@whombat/client';
import { PLACE_PREFIX, placeScope } from '../../managed/placeStorage';

const ID = /^[\w-]{1,160}$/;
const THREAD = /^msg_[\w-]{1,160}$/;

/** Store only screens and their selection. Never keep a URL's credentials, free text, fragments,
 * approval dialogs or commands. Validate on read too, since local storage isn't trusted. */
export function safePlace(path: string): string | null {
  if (!path.startsWith('/') || path.length > 1024) return null;
  const [page] = path.split(/[?#]/);
  if (!page || !/^\/(?:[\w/:-]|%3A)+$/i.test(page) || page.includes('//') || !isBurrowRoutePath(page))
    return null;
  if (
    /^\/home(?:\/|$)/.test(page) ||
    page === '/' ||
    page === '/reports/new' ||
    page === '/settings/feedback/new'
  )
    return null;
  const params = new URLSearchParams(path.split('#')[0]?.split('?')[1] ?? '');
  const keep = new URLSearchParams();
  const id = (name: string) => {
    const value = params.get(name);
    if (value && ID.test(value)) keep.set(name, value);
  };
  if (/^\/(chat|feedback|channels\/[^/]+|pr\/\d+)$/.test(page)) {
    const thread = params.get('thread');
    if (thread && THREAD.test(thread) && !thread.startsWith('msg_local-')) {
      keep.set('thread', thread);
      if (params.get('focus') === '1') keep.set('focus', '1');
    } else if (params.get('new') === '1') keep.set('new', '1');
    else if (params.get('settled') === '1') keep.set('settled', '1');
    const repo = params.get('repo');
    if (page.startsWith('/pr/') && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) keep.set('repo', repo);
  } else if (page === '/settings') {
    id('tab');
    id('part');
  } else if (page === '/connections' && params.get('connection') !== 'add') {
    id('connection');
  }
  return keep.size ? `${page}?${keep}` : page;
}

export function rememberPlace(cache: QueryClient, path: string) {
  const scope = placeScope(cache);
  if (!scope) return;
  const place = safePlace(path);
  if (!place) return;
  try {
    localStorage.setItem(PLACE_PREFIX + scope, place);
  } catch {
    // The browser may refuse storage.
  }
}

/** Only an unqualified start or a switch from the name menu resumes a place. */
export function lastPlace(cache: QueryClient, search: string, hash: string): string | null {
  const scope = placeScope(cache);
  if (!scope || hash || [...new URLSearchParams(search).keys()].some((key) => key !== 'box')) return null;
  try {
    return safePlace(localStorage.getItem(PLACE_PREFIX + scope) ?? '');
  } catch {
    return null;
  }
}
