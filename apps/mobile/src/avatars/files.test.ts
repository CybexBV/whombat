import { AVATAR_VARIANTS, avatarFileOf, FACE_STATES } from '@whombat/avatars';
import { describe, expect, it } from 'vitest';
import { AVATAR_FILES, avatarSource, SMALL_AVATAR_FILE } from './files';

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
});
