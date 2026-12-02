import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ELDER_POSES, ELDERS } from '@whombat/avatars';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const ART = join(here, '../../../../packages/avatars/art/council');
const required = () =>
  [
    ...readFileSync(join(here, 'elderFiles.ts'), 'utf8').matchAll(
      /require\('@whombat\/avatars\/art\/council\/([\w@-]+\.webp)'\)/g,
    ),
  ].map(([, file]) => file as string);

describe('the council’s paintings on the phone', () => {
  it('bundles every elder in every pose (3×), each face and the wall, files that exist', () => {
    const files = required();
    expect(files).toEqual([
      ...ELDERS.flatMap((elder) => ELDER_POSES.map((pose) => `${elder}-${pose}@3x.webp`)),
      ...ELDERS.map((elder) => `${elder}-face.webp`),
      'room.webp',
    ]);
    for (const file of files) expect(existsSync(join(ART, file)), file).toBe(true);
  });
});
