import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_FACES, DEFAULT_AGENT_FACE } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import {
  AVATAR_FACES,
  AVATAR_VARIANTS,
  avatarFile,
  avatarFileOf,
  avatarVariant,
  DEFAULT_AVATAR_FACE,
  FACE_STATES,
  isAvatarFace,
  isFaceState,
} from './index';
import { AVATAR_URLS, avatarUrl, SMALL_AVATAR_URL } from './urls';

const ART_DIR = join(import.meta.dirname, '../art');

/**
 * The exported pictures, byte for byte: `scripts/export-art.sh` makes them from the approved masters
 * (docs/design-handoff/dusty/approved). A new export changes these on purpose; nothing else may.
 */
const ART_SHA256: Record<string, string> = {
  'dusty-asleep-160.webp': 'e3c12fd955a03112a1aa24b4e62927ecebce1f2d4b5050f88843b6e831e1fdbe',
  'dusty-asleep-480.webp': 'f164c21d3372a9188057d37712c07636527009befd6c8e331f3aff2626a7be89',
  'dusty-asleep-head.webp': '0bc125c4c7e95e5a066bc1da12756d69b2474dcde16b5ab72ce2d5357a808eb3',
  'dusty-celebrate-160.webp': 'f726914db6d8a74cad233ebfac557a89eeb87d0ce9df27c4d1a0301f9ef59ed1',
  'dusty-celebrate-480.webp': '4eed1f6abc9efe352fb81a7413d5af08744b66e3a5cc02a5820eef062f8bbbb4',
  'dusty-celebrate-head.webp': 'e46567b8f2f88f40889f04aba2d9b9a9634a747da21f689f37e144d30fb8a31e',
  'dusty-done-160.webp': '3e3310f5858f98b2ed7bb449e8f795ac280e392451f6342d5f5fac97c1f61b6f',
  'dusty-done-480.webp': '5ba3ffc6b4bf2653686c474fdf20c0b99140aa65662d40bea1a52ac7bf0c4623',
  'dusty-done-head.webp': '54040edc04bd1a269cbd1f5cb55719b4662f4c444755e0f0e91e064937014e1c',
  'dusty-idle-160.webp': '759a09842b15644f7e2a9b6839b26cc072dd55e81b08b1586ed80279b7a458f6',
  'dusty-idle-480.webp': '398e5d6f46a6ede5375df9332c00f709262bba44620d6ea6c684b91a06ca7d8a',
  'dusty-idle-head.webp': 'e40ab29340af68e68294a2e0dab12c1648e8297344b729a7a7a7092c3554f8f2',
  'dusty-listening-160.webp': 'a610ca10e6c5c28fc417f78ccf8c5f5ccfbe36e1c2fffb0559f2f1a128d1a3d5',
  'dusty-listening-480.webp': '29307d69803f829104e3e68d7696283f17ca1862ef5415860c40b2c76cf31e3a',
  'dusty-listening-head.webp': 'a7de08cbf9afe5daa148b2fead3b88deb4dcad9d3a15c9c164e1cbc1fbbeb894',
  'dusty-needs-160.webp': '0e056ce21d5f810cb3d38a4dad3487fa0a43a2c520282de8196781a06af865f4',
  'dusty-needs-480.webp': '7b8588d4489a6252f72503d90cb189c21f22a74fb73cb3418e4d8ad4439badfa',
  'dusty-needs-head.webp': 'ce0221c2c37d90f5ed89e369eadc374f663a59fa69d4d58a1eb4e6a4e2103bfb',
  'dusty-small.webp': '329e2e519ff914586de274190625e8c4d5bf92647891b08b5d5bd5a44d9c74ed',
  'dusty-sorry-160.webp': 'c30ed859c01f017151222c7bcbfecf78327084edd3ac2243ca6ffcba7dd0c839',
  'dusty-sorry-480.webp': '64bb9e538ccfc885cd34b6af7614785dc8436de4a8844bba4f69650e799a6404',
  'dusty-sorry-head.webp': '88e064c8aac391eecef37a3aa219a80605c3c4cef8980ac81e5bf815392684b4',
  'dusty-speaking-160.webp': '31dbc78b0805e2cabbad737e22bbfaf02a6d878e8b826b8af164ebdebee01c3b',
  'dusty-speaking-480.webp': 'e6ca3d6bdbd80b56a4682991f96546296d6ae1c1b973bb6ea085545c37e79d6d',
  'dusty-speaking-head.webp': '8079a35fe23c888cc72e1e98c3233267c23d38485a33fe3d65f5bf64328d4ce8',
  'dusty-thinking-160.webp': '06d22c178940d8d0a2de85c98968922f4bb4d162548982ce1cf4b4c887f504f3',
  'dusty-thinking-480.webp': 'e423933deb638b52ccd4188c333c5138a66878f3e0a13079498ce742e3c8c451',
  'dusty-thinking-head.webp': 'cf2f0e9eab9a748d9bf6efa09f3b635b7546e8ca96ceedb3acfad8ed0d95b9d1',
  'dusty-welcome-160.webp': '25fc3a5bcb520f04b2c78b7d14b758f11916dd437e0c45d973270ed2944f087e',
  'dusty-welcome-480.webp': '68de1f5d27b75aeccb6905900f5f88e3c7ce1b5ce9e83f370a3bc36850c8617f',
  'dusty-welcome-head.webp': '6c8d49b06c8ba3b01c2418b2d818a6d2ad72180131ff57412d74a2fdf815d198',
  'dusty-working-160.webp': '6201420d58948e601697a4217095cb353879d91f7b2009b156478d68b77af78b',
  'dusty-working-480.webp': 'bb2ede746c0fbcebdb73021af98f84539acd818b13ec9c255a4b12d8ed4c1702',
  'dusty-working-head.webp': '0cdcb0f722a31131ae21492982b6008a0e45f7b3134631b336a140e8d902dfc9',
};

const webps = () =>
  readdirSync(ART_DIR)
    .filter((f) => f.endsWith('.webp'))
    .sort();

describe('the pictures', () => {
  it('are the export of the approved masters, unchanged', () => {
    expect(webps()).toEqual(Object.keys(ART_SHA256).sort());
    for (const file of webps()) {
      const sha = createHash('sha256')
        .update(readFileSync(join(ART_DIR, file)))
        .digest('hex');
      expect(sha, file).toBe(ART_SHA256[file]);
    }
  });

  it('give every state its three files, plus one small head', () => {
    const expected = [
      ...FACE_STATES.flatMap((state) =>
        AVATAR_VARIANTS.filter((v) => v !== 'small').map((v) => avatarFileOf(state, v)),
      ),
      'dusty-small.webp',
    ].sort();
    expect(webps()).toEqual(expected);
  });

  it('are WebP files', () => {
    for (const file of webps()) {
      const head = readFileSync(join(ART_DIR, file)).subarray(0, 12);
      expect(head.subarray(0, 4).toString('latin1'), file).toBe('RIFF');
      expect(head.subarray(8, 12).toString('latin1'), file).toBe('WEBP');
    }
  });

  it('have one URL per state and file', () => {
    expect(Object.keys(AVATAR_URLS)).toEqual([...FACE_STATES]);
    for (const state of FACE_STATES) {
      expect(AVATAR_URLS[state]['bust-160']).toMatch(`dusty-${state}-160.webp`);
      expect(AVATAR_URLS[state]['bust-480']).toMatch(`dusty-${state}-480.webp`);
      expect(AVATAR_URLS[state].head).toMatch(`dusty-${state}-head.webp`);
    }
    expect(SMALL_AVATAR_URL).toMatch('dusty-small.webp');
  });
});

describe('avatarVariant', () => {
  it('picks the bust from 40px (the big file from 54px), the head from 25px and the small head at 24px and below', () => {
    expect(avatarVariant(160)).toBe('bust-480');
    expect(avatarVariant(54)).toBe('bust-480');
    expect(avatarVariant(53)).toBe('bust-160');
    expect(avatarVariant(40)).toBe('bust-160');
    expect(avatarVariant(39)).toBe('head');
    expect(avatarVariant(25)).toBe('head');
    expect(avatarVariant(24)).toBe('small');
    expect(avatarVariant(16)).toBe('small');
  });

  it('honours a forced crop above 24px only', () => {
    expect(avatarVariant(32, 'bust')).toBe('bust-160');
    expect(avatarVariant(64, 'head')).toBe('head');
    expect(avatarVariant(24, 'bust')).toBe('small');
    expect(avatarVariant(20, 'head')).toBe('small');
  });

  it('names the file by state and size', () => {
    expect(avatarFile('thinking', 32)).toBe('dusty-thinking-head.webp');
    expect(avatarFile('working', 96)).toBe('dusty-working-480.webp');
    expect(avatarFile('done', 48)).toBe('dusty-done-160.webp');
    expect(avatarFile('sorry', 16)).toBe('dusty-small.webp');
    expect(avatarUrl('welcome', 128)).toBe(AVATAR_URLS.welcome['bust-480']);
    expect(avatarUrl('needs', 18)).toBe(SMALL_AVATAR_URL);
  });
});

describe('the faces on the wire', () => {
  it('are the contracts’ five faces and default (core, pinned)', () => {
    expect([...AVATAR_FACES]).toEqual([...AGENT_FACES]);
    expect(DEFAULT_AVATAR_FACE).toBe(DEFAULT_AGENT_FACE);
    expect(isAvatarFace('neo')).toBe(true);
    expect(isAvatarFace('operator')).toBe(false);
    expect(isFaceState('asleep')).toBe(true);
    expect(isFaceState('poke')).toBe(false);
  });
});
