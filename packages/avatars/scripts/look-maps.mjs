#!/usr/bin/env node
// Writes the friends' file maps from what `art/looks/` holds, for the bundlers that need every path literal:
//   packages/avatars/src/lookUrls.ts      the web's URLs of the friends' avatars (states and small head)
//   packages/avatars/src/lookArtUrls.ts   the web's URLs of their figures, daily paintings, cards and ways of talking
//   apps/mobile/src/avatars/lookFiles.ts  the phone's `require()`s of all of them
// export-art.sh runs it after the export; run it by hand only after changing it. A picture a friend lacks is left out,
// and the apps show Dusty's in its place.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const art = join(pkg, 'art/looks');
const mobile = join(pkg, '../../apps/mobile/src/avatars/lookFiles.ts');

const LOOKS = ['penny', 'clover', 'bram', 'romy'];
const STATES = [
  'idle',
  'listening',
  'thinking',
  'working',
  'speaking',
  'needs',
  'done',
  'sorry',
  'asleep',
  'welcome',
  'celebrate',
];
const VARIANTS = [
  ['bust-160', '160'],
  ['bust-480', '480'],
  ['head', 'head'],
];

const has = (rel) => existsSync(join(art, rel));
const names = (look, folder, suffix) =>
  existsSync(join(art, look, folder))
    ? readdirSync(join(art, look, folder))
        .filter((f) => f.endsWith(suffix))
        .map((f) => f.slice(0, -suffix.length))
        .sort()
    : [];
const key = (name) => (/^[a-z][a-z0-9]*$/.test(name) ? name : `'${name}'`);
const url = (rel) => `new URL('../art/looks/${rel}', import.meta.url).href`;
const req = (rel) => `require('@whombat/avatars/art/looks/${rel}') as ImageSourcePropType`;

function block(lines, indent) {
  return lines.map((l) => `${' '.repeat(indent)}${l}`).join('\n');
}

// One map per kind: each friend, then each picture it has.
function perLook(entry) {
  return LOOKS.map((look) => {
    const inner = entry(look);
    return inner.length ? `  ${look}: {\n${block(inner, 4)}\n  },` : `  ${look}: {},`;
  }).join('\n');
}

const states = (file) => (look) =>
  STATES.filter((s) => VARIANTS.every(([, suffix]) => has(`${look}/${look}-${s}-${suffix}.webp`))).flatMap(
    (s) => [
      `${key(s)}: {`,
      ...VARIANTS.map(
        ([variant, suffix]) => `  '${variant}': ${file(`${look}/${look}-${s}-${suffix}.webp`)},`,
      ),
      '},',
    ],
  );
const small = (file) =>
  LOOKS.filter((look) => has(`${look}/${look}-small.webp`))
    .map((look) => `  ${look}: ${file(`${look}/${look}-small.webp`)},`)
    .join('\n');
const pairs = (folder) => (look) =>
  names(look, folder, '@2x.webp').flatMap((n) => [
    `${key(n)}: {`,
    `  x2: ${url(`${look}/${folder}/${n}@2x.webp`)},`,
    `  x3: ${url(`${look}/${folder}/${n}@3x.webp`)},`,
    '},',
  ]);
const x2Only = (folder) => (look) =>
  names(look, folder, '@2x.webp').flatMap((n) => [
    `${key(n)}: {`,
    `  x2: ${url(`${look}/${folder}/${n}@2x.webp`)},`,
    '},',
  ]);
const singles =
  (folder, suffix, file, fileSuffix = suffix) =>
  (look) =>
    names(look, folder, suffix).map((n) => `${key(n)}: ${file(`${look}/${folder}/${n}${fileSuffix}`)},`);

const header = (what) => `/**
 * ${what}
 * Written by \`scripts/look-maps.mjs\` from what \`art/looks/\` holds (export-art.sh runs it): don't edit it by hand. A
 * picture a friend lacks isn't here, and the apps show Dusty's in its place.
 */`;

writeFileSync(
  join(pkg, 'src/lookUrls.ts'),
  `${header("Dusty's friends' avatars for the web, as `urls.ts` has Dusty's: each state's three files and the small head.")}
import type { FaceState } from './index';
import type { FriendLook } from './looks';
import type { StateUrls } from './urls';

export const LOOK_STATE_URLS: Readonly<Record<FriendLook, Partial<Record<FaceState, StateUrls>>>> = {
${perLook(states(url))}
};

export const LOOK_SMALL_URLS: Readonly<Partial<Record<FriendLook, string>>> = {
${small(url)}
};
`,
);

writeFileSync(
  join(pkg, 'src/lookArtUrls.ts'),
  `${header("Dusty's friends' figures, daily paintings, cards and ways of talking for the web.")}
import type { CardFiles } from './cardUrls';
import type { DustyCardId } from './cards';
import type { DailyFigure } from './daily';
import type { FigureFiles } from './figureUrls';
import type { FigureName } from './figures';
import type { FriendLook } from './looks';
import type { VoiceFace } from './voiceUrls';

export const LOOK_FIGURE_URLS: Readonly<Record<FriendLook, Partial<Record<FigureName, FigureFiles>>>> = {
${perLook(pairs('figures'))}
};

export const LOOK_DAILY_URLS: Readonly<Record<FriendLook, Partial<Record<DailyFigure, FigureFiles>>>> = {
${perLook(pairs('daily'))}
};

export const LOOK_CARD_URLS: Readonly<Record<FriendLook, Partial<Record<DustyCardId, CardFiles>>>> = {
${perLook(x2Only('cards'))}
};

export const LOOK_VOICE_URLS: Readonly<Record<FriendLook, Partial<Record<VoiceFace, string>>>> = {
${perLook(singles('voices', '.webp', url))}
};
`,
);

writeFileSync(
  mobile,
  `${header("Dusty's friends as the phone bundles them, as `files.ts` and its neighbours have Dusty. Metro reads `@2x`/`@3x` as a scale and needs each `require` literal.")}
import type { FaceState } from '@whombat/avatars';
import type { DustyCardId } from '@whombat/avatars/cards';
import type { DailyFigure } from '@whombat/avatars/daily';
import type { FigureName } from '@whombat/avatars/figures';
import type { FriendLook } from '@whombat/avatars/looks';
import type { VoiceFace } from '@whombat/avatars/voice-urls';
import type { ImageSourcePropType } from 'react-native';

type StateFiles = Record<'bust-160' | 'bust-480' | 'head', ImageSourcePropType>;

export const LOOK_STATE_FILES: Readonly<Record<FriendLook, Partial<Record<FaceState, StateFiles>>>> = {
${perLook(states(req))}
};

export const LOOK_SMALL_FILES: Readonly<Partial<Record<FriendLook, ImageSourcePropType>>> = {
${small(req)}
};

export const LOOK_FIGURE_FILES: Readonly<Record<FriendLook, Partial<Record<FigureName, ImageSourcePropType>>>> = {
${perLook(singles('figures', '@2x.webp', req, '@3x.webp'))}
};

export const LOOK_DAILY_FILES: Readonly<Record<FriendLook, Partial<Record<DailyFigure, ImageSourcePropType>>>> = {
${perLook(singles('daily', '@2x.webp', req, '@3x.webp'))}
};

export const LOOK_CARD_FILES: Readonly<Record<FriendLook, Partial<Record<DustyCardId, ImageSourcePropType>>>> = {
${perLook(singles('cards', '@2x.webp', req))}
};

export const LOOK_VOICE_FILES: Readonly<Record<FriendLook, Partial<Record<VoiceFace, ImageSourcePropType>>>> = {
${perLook(singles('voices', '.webp', req))}
};
`,
);

// In the repository's own format, so `pnpm lint` passes on what was written.
const written = [join(pkg, 'src/lookUrls.ts'), join(pkg, 'src/lookArtUrls.ts'), mobile];
execFileSync('pnpm', ['exec', 'biome', 'check', '--write', ...written], {
  cwd: join(pkg, '../..'),
  stdio: 'ignore',
});
console.log('look-maps: wrote src/lookUrls.ts, src/lookArtUrls.ts and apps/mobile/src/avatars/lookFiles.ts');
