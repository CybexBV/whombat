/** Asking a distribution's own site for a whole public list. */

import { headerOf, type OpenDataAnswer, openDataGet } from '../../lib/open-data';
import { OutboundError } from '../../lib/outbound';
import type { Services } from '../../services';
import { DistroError } from './types';

const LIMITS = { maxBytes: 32 * 1024 * 1024, timeoutMs: 30_000, deadlineMs: 180_000 } as const;

const CONDITION = { etag: 'if-none-match', 'last-modified': 'if-modified-since' } as const;

/** The answer (200), or null when the list is still the one with this mark. A hiccup is asked again once. */
export async function getList(
  services: Services,
  url: string,
  headers: Record<string, string> = {},
): Promise<OpenDataAnswer | null> {
  for (let again = true; ; again = false) {
    let res: OpenDataAnswer;
    try {
      res = await openDataGet(services, url, headers, LIMITS);
    } catch (err) {
      if (again && err instanceof OutboundError && err.reason === 'network') continue;
      throw err;
    }
    if (res.status === 200 && !res.truncated) return res;
    if (res.status === 304 && (headers['if-none-match'] || headers['if-modified-since'])) return null;
    if (!again || res.status < 500) throw new DistroError(`${new URL(url).hostname} answered ${res.status}`);
  }
}

/**
 * A list whose address stays the same: null when it didn't change since `cursor`, which keeps its ETag, or its date
 * for Red Hat's site, which gives an ETag but never looks at one.
 */
export async function getChanged(
  services: Services,
  url: string,
  cursor: Record<string, string>,
  by: 'etag' | 'last-modified' = 'etag',
): Promise<{ body: Buffer; cursor: Record<string, string> } | null> {
  const known = cursor[url];
  const res = await getList(services, url, known ? { [CONDITION[by]]: known } : {});
  if (!res) return null;
  const mark = headerOf(res, by);
  return { body: res.body, cursor: mark ? { [url]: mark } : {} };
}

/** Lets the server do something else for a moment. */
export const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
