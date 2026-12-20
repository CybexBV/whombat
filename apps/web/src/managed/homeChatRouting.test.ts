import { homeBoxHandleOf } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, expect, it } from 'vitest';
import { OWN_HOME_BOXES_KEY, webOwnHomeBoxes } from '../features/homeBoxApp/stores';
import { homeChatUsesPool } from './ManagedRoot';

afterEach(() => localStorage.removeItem(OWN_HOME_BOXES_KEY));

it('keeps the Home sessions only for private Chat with an enrolled Whombat and a joined home', () => {
  const active = { enrolled: true };
  expect(homeChatUsesPool('/chat', active)).toBe(false);
  const homes = webOwnHomeBoxes();
  homes.put({
    box: FAKE_HOME_BOX.key,
    fingerprint: FAKE_HOME_BOX.fingerprint,
    handle: homeBoxHandleOf(FAKE_HOME_BOX.fingerprint),
    name: 'Linden Lane',
    address: null,
    ownLink: true,
    joined: '2026-12-09T10:00:00+01:00',
  });
  for (const path of ['/', '/chat', '/chat/']) {
    expect(homeChatUsesPool(path, active)).toBe(true);
    expect(homeChatUsesPool(path, { enrolled: false })).toBe(false);
    expect(homeChatUsesPool(path)).toBe(false);
  }
  for (const path of ['/feedback', '/settings', '/chats', '/account', '/chat/other'])
    expect(homeChatUsesPool(path, active)).toBe(false);
  homes.remove(FAKE_HOME_BOX.key);
  expect(homeChatUsesPool('/chat', active)).toBe(false);
});
