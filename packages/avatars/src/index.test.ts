import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_FACES, DEFAULT_AGENT_FACE } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import {
  AVATAR_FACES,
  AVATAR_VARIANTS,
  avatarFileOf,
  avatarVariant,
  DEFAULT_AVATAR_FACE,
  FACE_STATES,
} from './index';
import { AVATAR_URLS, SMALL_AVATAR_URL } from './urls';

const ART_DIR = join(import.meta.dirname, '../art');

/**
 * The exported pictures, byte for byte: `scripts/export-art.sh` makes them from the approved masters
 * (docs/design-handoff/dusty/approved). A new export changes these on purpose; nothing else may.
 */
const ART_SHA256: Record<string, string> = {
  'dusty-asleep-160.webp': '316ffce7166f72d9aca7acce5ece847ec51e14ac1e3143a2ebabe8b5c8dff78c',
  'dusty-asleep-480.webp': '8f84557651375aba01d5f8e019e0e7f246bda7591d60b74c9c42f085d946ca1a',
  'dusty-asleep-head.webp': 'd847ebd9176f22b4eb108b535b150eefd97220fbf7d67d350a10b21a4ff5151c',
  'dusty-celebrate-160.webp': '321724c607e1a05f0a64a5219d0f068b2a2a1d3991a388cc3ee022db46feb983',
  'dusty-celebrate-480.webp': '194019c76acecccce45b7594ebc2957779b75574ff661d824bebb4094e58f829',
  'dusty-celebrate-head.webp': '8bbbdd10350f1666a00d14daa96755a2d7fe56a7e9d97d13cdb15a47e752de7b',
  'dusty-done-160.webp': '90a7855ddb80598c874d36c935dd57a40c6d024af9bb4d2a3d5f0a5cb8487f31',
  'dusty-done-480.webp': 'ff748ef067aeced997007e664a994e5e63403868636ea4c478009d736e99a327',
  'dusty-done-head.webp': 'cda01745e98096c5d4c03df2af6d86b631b90e916484c146f9ec5e482b091152',
  'dusty-idle-160.webp': '2fbe7e4a8565b936081d4253acb85530dc71623474d66d8705919e010fe28f73',
  'dusty-idle-480.webp': '8ce477f9713d702e485b97c45d40313085fbfc34db08e7c4cce5a02fcfdf94c5',
  'dusty-idle-head.webp': '29368fc329db7077c9b8f1209793691dba19814889203705b21427ff824eaa7a',
  'dusty-listening-160.webp': '7f92f443f57cdfa1dd118c7d4a5ce63f9e2aa1cf6accf830c11528ec05ad0ad1',
  'dusty-listening-480.webp': 'f7950bba0fd3798ef88073cae8d96fac15805047e8394430baa7982242a6ee0f',
  'dusty-listening-head.webp': '8d2fccc5f9c611287d121c308dc3d53630ba5d3afae504c1e34af38ad2897d8f',
  'dusty-needs-160.webp': 'bff7f3a179afe7b4af94d217dc0e0526b3c217cd6d14e9f39044bc3cc0fbbb65',
  'dusty-needs-480.webp': 'a954f93f039d63cec7c96c62654a63e3c9f52b9f01f88e7cc637140566bee1e0',
  'dusty-needs-head.webp': '54d05de439bda0dbbe7b4239cd3008362a6a43cf360f784e9a0a5604cc69f2ba',
  'dusty-small.webp': 'f01a6cc0d0cb2fff16b2ca2f62195ac728e9c79b1a8f555f51fc69d6b320fd17',
  'dusty-sorry-160.webp': '553714202de08e8a4faaddc77c3b4a59b35519f1b173f69daa3ef4ea8c781493',
  'dusty-sorry-480.webp': 'fd457923e749db300919395195ce12da21c195e4ffe1d34a4cf4759b5bb0b14e',
  'dusty-sorry-head.webp': '53e1b3b45507a7dbf1f8ff096cc271e84be14999f6c400592939c950cc470193',
  'dusty-speaking-160.webp': '0faed730fccc74c9d2a1792194ef9ae91e04b976f22137715baff8ef6f6afcfe',
  'dusty-speaking-480.webp': 'f1d333f23f09a04f6c76afce9b49afcbc8c6e0a6e91d401185c3c0e5b445e45a',
  'dusty-speaking-head.webp': '2e326c6c303dbe875db33181490b9e63e721f1247ecf9e23e1731cfcfc8437fa',
  'dusty-thinking-160.webp': 'f11962c2188f0aa5aee321fbef726f30382c7b532eef8e747101121a080c65a5',
  'dusty-thinking-480.webp': '1cd724d1d09f000b3e9a17390014cc7205abb7347b81ffa99df36b88e779ff05',
  'dusty-thinking-head.webp': 'c23168f5c9fa382cae611ff00a59e0293ba88fc655949f4e5d8d36bc3b9ecbcf',
  'dusty-welcome-160.webp': '5bd3ee2f7a14e46dc0c26652e2a32d50a4203d66416f14339b6847784bd9f194',
  'dusty-welcome-480.webp': 'e6596202910c49478c3b17b416b82340a63acfa5a20c052d8bb718db83a39b26',
  'dusty-welcome-head.webp': 'cafb581eba27146690c3f0a77317439f148a627a37a7529d472ef2c2d6996918',
  'dusty-working-160.webp': '6a8218cde9fc7e6187c7f150479dc2627f628164ab62c10cf8d0d455faace649',
  'dusty-working-480.webp': '0e372a65f883c9842b899362d24b39bbc4e6f5d5ac1b7b04bc8b69d80af3b296',
  'dusty-working-head.webp': 'a3462955d37acdb5daa51af5f0e7e4afce7b3cb50f0374f64a6d239dbd676749',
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

  it('give every state its three files and URLs, plus one small head', () => {
    const expected = [
      ...FACE_STATES.flatMap((state) =>
        AVATAR_VARIANTS.filter((v) => v !== 'small').map((v) => avatarFileOf(state, v)),
      ),
      'dusty-small.webp',
    ].sort();
    expect(webps()).toEqual(expected);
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
});

describe('the faces on the wire', () => {
  // This package keeps its own copy of the contracts' lists; they must not drift apart.
  it('are the contracts’ five faces and default (core, pinned)', () => {
    expect([...AVATAR_FACES]).toEqual([...AGENT_FACES]);
    expect(DEFAULT_AVATAR_FACE).toBe(DEFAULT_AGENT_FACE);
  });
});
