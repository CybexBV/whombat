import { QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { draftKeyFor, flushDrafts, readDraft, useDraft, writeDraft } from '../../features/messaging/drafts';
import {
  browserStorageScope,
  clearBoxBrowserCache,
  wipeAllBrowserCache,
} from '../../managed/browserCacheWipe';
import { bindPlaceScope, PLACE_PREFIX, placeScope } from '../../managed/placeStorage';
import { lastPlace, rememberPlace, safePlace } from './lastPlace';

function viewer(box: string, person: string, browser = 'device-a') {
  const cache = new QueryClient();
  const storage = browserStorageScope('org', box, browser);
  const scope = { orgId: 'org', applianceId: box, accountId: person, authzGeneration: 1 };
  bindPlaceScope(cache, storage, () => scope);
  return { cache, storage, scope, key: draftKeyFor(cache, 'hq', 'cnv_1', 'msg_root') };
}

afterEach(() => localStorage.clear());

describe('reopening a Whombat', () => {
  it('resumes its own screen and conversation only for this browser, person and permission generation', () => {
    const a = viewer('box-a', 'alex');
    rememberPlace(a.cache, '/chat?thread=msg_200&focus=1&box=box-a#msg_210');
    const b = viewer('box-b', 'alex');
    rememberPlace(b.cache, '/settings?tab=security&code=secret#token=secret');
    expect(lastPlace(viewer('box-a', 'alex').cache, '?box=box-a', '')).toBe('/chat?thread=msg_200&focus=1');
    expect(lastPlace(b.cache, '', '')).toBe('/settings?tab=security');
    expect(lastPlace(viewer('box-a', 'bea').cache, '', '')).toBeNull();
    expect(lastPlace(viewer('box-a', 'alex', 'device-b').cache, '', '')).toBeNull();
    for (const search of ['?approval=42', '?push=message', '?open=elsewhere', '?burrow=other'])
      expect(lastPlace(a.cache, search, '')).toBeNull();
    expect(lastPlace(a.cache, '', 'secret')).toBeNull();
    a.scope.authzGeneration++;
    expect(lastPlace(a.cache, '', '')).toBeNull();
  });

  it('cannot replay commands or untrusted addresses, even from stored data', () => {
    for (const path of [
      '//example.com',
      '/home/join',
      '/auth/verify#token=secret',
      '/things/%2F..',
      '/reports/new',
      '/chat/../login',
      '/unknown',
      '/all',
      '/',
    ])
      expect(safePlace(path), path).toBeNull();
    expect(safePlace('/channels/c_1?thread=msg_2&approval=42&open=example.com')).toBe(
      '/channels/c_1?thread=msg_2',
    );
    expect(safePlace('/chat?thread=msg_local-1')).toBe('/chat');
    expect(safePlace('/search?q=private')).toBe('/search');
    expect(safePlace('/things/server%3Aabc')).toBe('/things/server%3Aabc');
    const { cache } = viewer('one', 'alex');
    localStorage.setItem(PLACE_PREFIX + placeScope(cache), 'https://example.com');
    expect(lastPlace(cache, '', '')).toBeNull();
  });

  it('keeps unsent text across switches but clears even debounced writes on forget and sign-out', async () => {
    const a = viewer('box-a', 'alex');
    const b = viewer('box-b', 'alex');
    const { result, rerender, unmount } = renderHook((key) => useDraft(key), { initialProps: a.key });
    act(() => result.current[1]('draft A'));
    rerender(b.key);
    expect(result.current[0]).toBe('');
    act(() => result.current[1]('draft B'));
    rerender(a.key);
    expect(result.current[0]).toBe('draft A');
    expect(readDraft(viewer('box-a', 'bea').key)).toBe('');
    expect(readDraft(viewer('box-a', 'alex', 'device-b').key)).toBe('');
    rememberPlace(a.cache, '/inbox');
    rememberPlace(b.cache, '/chat');
    await act(() => clearBoxBrowserCache(a.storage));
    flushDrafts();
    expect(result.current[0]).toBe('');
    expect(readDraft(a.key)).toBe('');
    expect(lastPlace(a.cache, '', '')).toBeNull();
    expect(readDraft(b.key)).toBe('draft B');
    expect(lastPlace(b.cache, '', '')).toBe('/chat');
    unmount();
    await wipeAllBrowserCache();
    expect(readDraft(b.key)).toBe('');
    expect(lastPlace(b.cache, '', '')).toBeNull();
    bindPlaceScope(a.cache, a.storage, () => null);
    const key = draftKeyFor(a.cache, 'hq', 'cnv_1');
    writeDraft(key, 'anonymous');
    expect(readDraft(key)).toBe('');
  });
});
