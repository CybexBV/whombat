import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as everything from './index.js';
import { buildLogo, WhombatLogo } from './logo.js';
import { WhombatLogo as ReactWhombatLogo } from './react.js';

describe('@whombat/brand/logo', () => {
  it('is the same logo as the full package', () => {
    expect(ReactWhombatLogo).toBe(WhombatLogo);
    expect(everything.buildLogo).toBe(buildLogo);
    expect(renderToStaticMarkup(<WhombatLogo height={24} label="Whombat" />)).toBe(
      renderToStaticMarkup(<ReactWhombatLogo height={24} label="Whombat" />),
    );
  });

  it("doesn't import the marks", () => {
    const sources = ['logo.tsx', 'logoShapes.ts', 'renderNode.ts'].map((f) =>
      readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'),
    );
    for (const source of sources) {
      const imports = [...source.matchAll(/from '(\.[^']+)'/g)].map((m) => m[1] ?? '');
      expect(imports.filter((i) => !['./logoShapes.js', './renderNode.js'].includes(i))).toEqual([]);
    }
  });
});
