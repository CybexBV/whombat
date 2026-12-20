import { QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { draftKeyFor, flushDrafts, readDraft, useDraft, writeDraft } from '../../features/messaging/drafts';
import {
  browserStorageScope,
  clearBoxBrowserCache,
  wipeAllBrowserCache,
} from '../../managed/browserCacheWipe';
import {
  bindPlaceScope,
  channelChoiceKey,
  forgetNewChatBox,
  forgetPlaces,
  NEW_CHAT_KEY,
  PLACE_PREFIX,
  placeScope,
} from '../../managed/placeStorage';
import { lastPlace, rememberPlace, safePlace } from './lastPlace';
import {
  bindReadingPosition,
  conversationPosition,
  resumeReading,
  saveReadingPosition,
  showReadingPlace,
  threadPosition,
} from './readingPosition';

function viewer(box: string, person: string, browser = 'device-a') {
  const cache = new QueryClient();
  const storage = browserStorageScope('org', box, browser);
  const scope = { orgId: 'org', applianceId: box, accountId: person, authzGeneration: 1 };
  bindPlaceScope(cache, storage, () => scope);
  return { cache, storage, scope, key: draftKeyFor(cache, 'hq', 'cnv_1', 'msg_root') };
}

/** Leave a conversation partway through and close its browser router. */
function savedConversation() {
  const { cache } = viewer('box-a', 'alex');
  const original = { state: history.state, url: location.href };
  const place = '/pr/482?thread=msg_200';
  const main = document.createElement('main');
  const room = document.createElement('div');
  room.dataset.conversationScroll = '';
  Object.defineProperty(room, 'scrollHeight', { value: 1000 });
  main.append(room);
  document.body.append(main);
  onTestFinished(() => {
    main.remove();
    history.replaceState(original.state, '', original.url);
    forgetPlaces();
  });
  const stop = bindReadingPosition(cache);
  history.replaceState({ __TSR_key: 'first' }, '', place);
  showReadingPlace(cache, 'first', rememberPlace(cache, place));
  room.scrollTop = 42;
  saveReadingPosition();
  stop();
  const reopen = (next: QueryClient, path = place) => {
    history.replaceState({ __TSR_key: 'second', ...resumeReading(next, path) }, '', path);
    return conversationPosition();
  };
  return { back: history.state, room, reopen, place };
}

afterEach(() => localStorage.clear());

describe('reopening a Whombat', () => {
  it('keeps mixed thread anchors out of history and drops them on forget', () => {
    const original = { state: history.state, url: location.href };
    const main = document.createElement('main');
    const list = document.createElement('div');
    list.dataset.threadScroll = '';
    const row = document.createElement('div');
    row.dataset.messageId = 'msg_private';
    row.getBoundingClientRect = () => new DOMRect(0, 0, 100, 25);
    Object.defineProperty(list, 'scrollHeight', { value: 1000 });
    list.append(row);
    list.scrollTop = 42;
    main.append(list);
    document.body.append(main);
    onTestFinished(() => {
      main.remove();
      history.replaceState(original.state, '', original.url);
    });
    history.replaceState({ __TSR_key: 'mixed' }, '', '/all');
    saveReadingPosition();
    expect(threadPosition()).toMatchObject({ top: 42, anchor: 'msg_private' });
    expect(JSON.stringify(history.state)).not.toContain('msg_private');
    forgetPlaces('work');
    expect(threadPosition()).toBeUndefined();
  });

  it('only gives the signed-in viewer a channel key, even with cached account details', () => {
    const a = viewer('box-a', 'acc_alex');
    const key = channelChoiceKey(a.cache, 'acc_alex');
    expect(key).toBeTruthy();
    expect(channelChoiceKey(a.cache, 'acc_bea')).toBeNull();
    expect(channelChoiceKey(a.cache, undefined)).toBeNull();
    expect(channelChoiceKey(new QueryClient(), 'acc_alex')).toBeNull();
    a.scope.authzGeneration++;
    expect(channelChoiceKey(a.cache, 'acc_alex')).not.toBe(key);
    bindPlaceScope(a.cache, a.storage, () => null);
    expect(channelChoiceKey(a.cache, 'acc_alex', 'fixture')).toBeNull();
  });

  it('forgets every viewer of one box without needing its channel list to be open', async () => {
    const a = viewer('box-a', 'acc_alex');
    const b = viewer('box-b', 'acc_alex');
    const keys = [a, viewer('box-a', 'acc_bea'), b, viewer('box-a', 'acc_alex', 'device-b')].map(
      ({ cache, scope }) => channelChoiceKey(cache, scope.accountId) as string,
    );
    expect(new Set(keys).size).toBe(4);
    for (const key of keys) localStorage.setItem(key, 'saved');
    localStorage.setItem('unrelated', 'kept');
    await clearBoxBrowserCache(a.storage);
    expect(keys.map((key) => localStorage.getItem(key))).toEqual([null, null, 'saved', 'saved']);
    await wipeAllBrowserCache();
    expect(Object.keys(localStorage)).toEqual(['unrelated']);
  });

  it('clears the last new-chat destination on forget or sign-out', async () => {
    localStorage.setItem(NEW_CHAT_KEY, 'studio');
    forgetNewChatBox('office');
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBe('studio');
    forgetNewChatBox('studio');
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBeNull();
    localStorage.setItem(NEW_CHAT_KEY, 'office');
    await wipeAllBrowserCache();
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBeNull();
  });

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

  it('keeps the screen without carrying a different selection’s scroll onto it', () => {
    const { cache } = viewer('box-a', 'alex');
    expect(rememberPlace(cache, '/pr/482?tab=files&file=notes')).toBeUndefined();
    expect(lastPlace(cache, '', '')).toBe('/pr/482');
    expect(rememberPlace(cache, '/search?q=private')).toBeUndefined();
    expect(lastPlace(cache, '', '')).toBe('/search');
    expect(rememberPlace(cache, '/chat?thread=msg_200&box=box-a#msg_210')).toBe('/chat?thread=msg_200');
  });

  it('only resumes a matching bookmark and leaves Back its own position', () => {
    const { back, room, reopen, place } = savedConversation();
    const next = viewer('box-a', 'alex');
    onTestFinished(bindReadingPosition(next.cache));
    expect(reopen(next.cache, '/pr/482?thread=msg_201')).toBeUndefined();
    expect(reopen(next.cache, '/pr/483?thread=msg_200')).toBeUndefined();
    // An explicit link has its own entry, even for the same conversation.
    history.replaceState({ __TSR_key: 'link' }, '', place);
    expect(conversationPosition()).toBeUndefined();
    expect(reopen(next.cache)).toBe(42);
    showReadingPlace(next.cache, 'second', place);
    room.scrollTop = 124;
    saveReadingPosition();
    history.replaceState(back, '', place);
    expect(conversationPosition()).toBe(42);
    expect(reopen(next.cache)).toBe(124);
  });

  it('checks browser, box, viewer and permissions for both the menu and Back', () => {
    const { back, reopen } = savedConversation();
    const changed = viewer('box-a', 'alex');
    changed.scope.authzGeneration++;
    for (const { cache } of [
      viewer('box-b', 'alex'),
      viewer('box-a', 'bea'),
      viewer('box-a', 'alex', 'device-b'),
      changed,
    ]) {
      const stop = bindReadingPosition(cache);
      onTestFinished(stop);
      expect(reopen(cache)).toBeUndefined();
      history.replaceState(back, '');
      expect(conversationPosition()).toBeUndefined();
      stop();
    }
  });

  it.each(['forget', 'sign out'])('discards the bookmark and old history entries on %s', (action) => {
    const { back, reopen, place } = savedConversation();
    const { cache, storage } = viewer('box-a', 'alex');
    onTestFinished(bindReadingPosition(cache));
    expect(reopen(cache)).toBe(42);
    showReadingPlace(cache, 'second', place);
    forgetPlaces(action === 'forget' ? storage : undefined);
    expect(conversationPosition()).toBeUndefined();
    // Leaving the forgotten box can still request a save, before the screen unmounts.
    saveReadingPosition();
    expect(reopen(cache)).toBeUndefined();
    history.replaceState(back, '');
    showReadingPlace(cache, 'first', place);
    expect(conversationPosition()).toBeUndefined();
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
