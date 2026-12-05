import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { momentHeight } from './momentHeight';

describe('Dusty in the quiet places', () => {
  it('stands as tall as the place wants, smaller on a short screen, and not at all on a very short one', () => {
    expect(momentHeight(140, 844)).toBe(140);
    expect(momentHeight(150, 700)).toBe(150);
    expect(momentHeight(140, 667)).toBe(110);
    expect(momentHeight(100, 667)).toBe(100);
    expect(momentHeight(140, 599)).toBeNull();
  });

  it('steps aside while the keyboard is up, so the words and buttons stay above it', () => {
    // The phone's tests don't load React Native: this reads the component as Metro bundles it.
    const moment = readFileSync(join(import.meta.dirname, 'DustyMoment.tsx'), 'utf8');
    expect(moment).toContain('keyboardWillShow');
    expect(moment).toMatch(/if \(size === null \|\| keyboardUp\) return null;/);
  });
});
