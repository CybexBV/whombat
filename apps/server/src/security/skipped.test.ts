import { describe, expect, it } from 'vitest';
import { COMPARED, comparedHow } from './skipped';
import { SOFTWARE, softwareOfKind } from './software';
import { namesListed, toPlace } from './view';

describe('the connections Whombat doesn’t compare', () => {
  it('says “compared” of exactly the kinds whose software it knows', () => {
    const known = new Set(SOFTWARE.flatMap((s) => s.catalog ?? []));
    const said = Object.entries(COMPARED).flatMap(([kind, how]) => (how === 'compared' ? [kind] : []));
    expect(said.sort()).toEqual([...known].sort());
  });

  it('tells a person’s own server from the one its maker runs', () => {
    expect(comparedHow('gitlab', 'https://git.example.com')).toBe('compared');
    expect(comparedHow('gitlab', 'https://gitlab.com')).toBe('makers');
    expect(comparedHow('forgejo', 'https://codeberg.org')).toBe('makers');
    expect(comparedHow('grafana', 'https://acme.grafana.net')).toBe('makers');
    expect(comparedHow('gitlab', 'https://gitlab.com.example.com')).toBe('compared');
    expect(comparedHow('notion', 'https://api.notion.com')).toBe('makers');
    expect(comparedHow('custom_api', 'https://api.example.com')).toBe('skipped');
  });

  it('tells Forgejo from Gitea by what it says it is, not by its number', () => {
    expect(softwareOfKind('forgejo', '17.0.0', 'Forgejo')?.key).toBe('forgejo');
    expect(softwareOfKind('forgejo', '28.2.0', 'Gitea')?.key).toBe('gitea');
    // Not read yet: still a kind Whombat compares.
    expect(softwareOfKind('forgejo', '')).not.toBeNull();
  });

  it('names as many as fit in the row, and counts the rest', () => {
    expect(namesListed(['Notion'], 'en')).toBe('Notion');
    expect(namesListed(['GitHub', 'Google', 'Notion'], 'en')).toBe('GitHub, Google and Notion');
    expect(namesListed(['GitHub', 'Google', 'Notion'], 'nl')).toBe('GitHub, Google en Notion');
    const names = Array.from({ length: 60 }, (_, i) => `${'x'.repeat(100)}${i}`);
    for (const locale of ['en', 'nl'])
      for (const why of ['makers', 'skipped']) {
        const { words } = toPlace(
          { thing: `connections:${why}`, name: '', state: 'unsupported', why, names },
          locale,
        );
        expect(words.length).toBeLessThanOrEqual(300);
        expect(words).toContain('59');
      }
  });
});
