import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ELDERS } from '@whombat/avatars';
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

describe('the elders’ faces on the phone', () => {
  it('bundles each elder’s face, files that exist', () => {
    const files = required();
    expect(files).toEqual(ELDERS.map((elder) => `${elder}-face.webp`));
    for (const file of files) expect(existsSync(join(ART, file)), file).toBe(true);
  });
});
