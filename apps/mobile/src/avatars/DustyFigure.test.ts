import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAILY_FIGURES } from '@whombat/avatars/daily';
import { FIGURES } from '@whombat/avatars/figures';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), 'utf8');
const ART = join(here, '../../../../packages/avatars/art/figures');

describe('Dusty standing on the phone', () => {
  it('bundles the 3× file of every figure', () => {
    const required = [
      ...source('figureFiles.ts').matchAll(
        /(\w+): require\('@whombat\/avatars\/art\/figures\/([\w@]+\.webp)'\)/g,
      ),
    ];
    expect(required.map(([, pose]) => pose)).toEqual([...FIGURES]);
    for (const [, pose, file] of required) {
      expect(file).toBe(`${pose}@3x.webp`);
      expect(existsSync(join(ART, file as string))).toBe(true);
    }
  });

  it('bundles the 3× file of every daily painting', () => {
    const required = [
      ...source('dailyFiles.ts').matchAll(
        /(\w+): require\('@whombat\/avatars\/art\/daily\/([\w@]+\.webp)'\)/g,
      ),
    ];
    expect(required.map(([, name]) => name).sort()).toEqual([...DAILY_FIGURES].sort());
    for (const [, name, file] of required) {
      expect(file).toBe(`${name}@3x.webp`);
      expect(existsSync(join(ART, '../daily', file as string))).toBe(true);
    }
  });

  it('is hidden from screen readers, as his card is', () => {
    for (const file of ['DustyFigure.tsx', 'DustyCard.tsx']) {
      expect(source(file)).toContain('accessibilityElementsHidden');
      expect(source(file)).toContain('importantForAccessibility="no-hide-descendants"');
    }
  });
});
