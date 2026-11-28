import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIGURE_POSES } from '@whombat/avatars/figures';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), 'utf8');
const ART = join(here, '../../../../packages/avatars/art/figures');

describe('Dusty standing on the phone', () => {
  it('bundles the 3× file of every pose', () => {
    const required = [
      ...source('figureFiles.ts').matchAll(
        /(\w+): require\('@whombat\/avatars\/art\/figures\/([\w@]+\.webp)'\)/g,
      ),
    ];
    expect(required.map(([, pose]) => pose)).toEqual([...FIGURE_POSES]);
    for (const [, pose, file] of required) {
      expect(file).toBe(`${pose}@3x.webp`);
      expect(existsSync(join(ART, file as string))).toBe(true);
    }
  });

  it('is hidden from screen readers and stands on a drawn ground', () => {
    const figure = source('DustyFigure.tsx');
    expect(figure).toContain('accessibilityElementsHidden');
    expect(figure).toContain('importantForAccessibility="no-hide-descendants"');
    expect(figure).toContain('<RadialGradient');
  });

  it('greets in an empty chat in the pose of the hour, and steps aside when there is no room', () => {
    const screen = source('../screens/ChatRoomScreen.tsx');
    expect(screen).toContain('figurePoseAt(new Date().getHours())');
    expect(screen).toMatch(/height >= GREETING_FIGURE_MIN \? <DustyFigure/);
    expect(screen.match(/<DustyGreeting text=\{words\.chatEmpty\} \/>/g)?.length).toBe(2);
  });
});
