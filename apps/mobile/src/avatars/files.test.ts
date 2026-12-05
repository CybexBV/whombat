import { AVATAR_VARIANTS, avatarFileOf, FACE_STATES, FRIEND_LOOKS } from '@whombat/avatars';
import { describe, expect, it } from 'vitest';
import { AVATAR_FILES, avatarSource, SMALL_AVATAR_FILE } from './files';
import { LOOK_SMALL_FILES, LOOK_STATE_FILES } from './lookFiles';

describe('Dusty’s pictures on the phone', () => {
  it('bundle every state’s three files and the small head, the web’s files', () => {
    expect(Object.keys(AVATAR_FILES)).toEqual([...FACE_STATES]);
    for (const state of FACE_STATES)
      for (const variant of AVATAR_VARIANTS.filter((v) => v !== 'small'))
        expect(String(AVATAR_FILES[state][variant as 'head'])).toMatch(avatarFileOf(state, variant));
    expect(String(SMALL_AVATAR_FILE)).toMatch('dusty-small.webp');
  });

  it('pick the file from the state and the size', () => {
    expect(avatarSource('thinking', 112)).toBe(AVATAR_FILES.thinking['bust-480']);
    expect(avatarSource('working', 40)).toBe(AVATAR_FILES.working['bust-160']);
    expect(avatarSource('sorry', 32)).toBe(AVATAR_FILES.sorry.head);
    expect(avatarSource('done', 24)).toBe(SMALL_AVATAR_FILE);
    expect(avatarSource('idle', 44, 'head')).toBe(AVATAR_FILES.idle.head);
  });

  it('draw a friend from the friend’s own files, and Dusty’s where the phone has none of the friend’s yet', () => {
    for (const look of FRIEND_LOOKS) {
      for (const state of FACE_STATES) {
        const own = LOOK_STATE_FILES[look][state];
        expect(avatarSource(state, 112, 'auto', look)).toBe(
          own?.['bust-480'] ?? AVATAR_FILES[state]['bust-480'],
        );
        expect(avatarSource(state, 32, 'auto', look)).toBe(own?.head ?? AVATAR_FILES[state].head);
      }
      expect(avatarSource('done', 24, 'auto', look)).toBe(LOOK_SMALL_FILES[look] ?? SMALL_AVATAR_FILE);
    }
  });

  it('draw Dusty for Dusty and without a look', () => {
    expect(avatarSource('idle', 40, 'auto', 'dusty')).toBe(AVATAR_FILES.idle['bust-160']);
    expect(avatarSource('idle', 40, 'auto', null)).toBe(AVATAR_FILES.idle['bust-160']);
    expect(avatarSource('idle', 24)).toBe(SMALL_AVATAR_FILE);
  });
});
