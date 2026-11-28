import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DUSTY_CARDS } from '@whombat/avatars/cards';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), 'utf8');
const ART = join(here, '../../../../packages/avatars/art/cards');

describe('Dusty’s cards on the phone', () => {
  it('bundle the 3× file of every card', () => {
    const files = source('cardFiles.ts');
    const required = [
      ...files.matchAll(/(\w+): require\('@whombat\/avatars\/art\/cards\/([\w@]+\.webp)'\)/g),
    ];
    expect(required.map(([, id]) => id)).toEqual([...DUSTY_CARDS]);
    for (const [, id, file] of required) {
      expect(file).toBe(`${id}@3x.webp`);
      expect(existsSync(join(ART, file as string))).toBe(true);
    }
  });

  it('are hidden from screen readers and draw a mark only on the screen card', () => {
    const card = source('DustyCard.tsx');
    expect(card).toContain('accessibilityElementsHidden');
    expect(card).toContain('importantForAccessibility="no-hide-descendants"');
    expect(card).toMatch(/card\.card === 'screen'[\s\S]*<BrandMark/);
    expect(card).toContain('if (!card) return null;');
  });

  it('sit under the server’s and the connection’s head', () => {
    const server = source('../screens/ServerScreen.tsx');
    expect(server).toContain('serverCard(');
    expect(server).toContain('<DustyCard');
    const thing = source('../screens/ThingPageScreen.tsx');
    expect(thing).toContain('<DustyCard card={thingPageCard(');
  });
});
