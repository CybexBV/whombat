import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DUSTY_CARDS } from '@whombat/avatars/cards';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const ART = join(here, '../../../../packages/avatars/art/cards');

describe('Dusty’s cards on the phone', () => {
  it('bundle the 3× file of every card', () => {
    const files = readFileSync(join(here, 'cardFiles.ts'), 'utf8');
    const required = [
      ...files.matchAll(/(\w+): require\('@whombat\/avatars\/art\/cards\/([\w@]+\.webp)'\)/g),
    ];
    expect(required.map(([, id]) => id)).toEqual([...DUSTY_CARDS]);
    for (const [, id, file] of required) {
      expect(file).toBe(`${id}@3x.webp`);
      expect(existsSync(join(ART, file as string))).toBe(true);
    }
  });
});
