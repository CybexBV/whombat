import { NEWS_SOURCES_MAX, NEWS_WORDS, placeFromTimeZone } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ApiError } from './http/errors';
import {
  countryName,
  fieldProblem,
  newsHasRoom,
  newsIdsWith,
  newsIdsWithout,
  newsSuggestedTitle,
  placeRowText,
} from './weatherNews';

const guess = placeFromTimeZone('Europe/Amsterdam');
const eindhoven = {
  name: 'Eindhoven',
  lat: 51.44,
  lon: 5.48,
  country: 'NL',
  region: 'NL-NB',
  regionName: 'Noord-Brabant',
  guessed: false,
};

describe('the place and the news in Settings', () => {
  it('say where the Whombat is, and when it was only guessed', () => {
    expect(placeRowText(guess)).toContain('Amsterdam');
    expect(placeRowText(guess)).toContain('guessed');
    expect(placeRowText(eindhoven)).toBe('Eindhoven, Noord-Brabant');
    expect(placeRowText(null)).toBeTruthy();
  });

  it('suggest for the region when it is known, else the country', () => {
    expect(newsSuggestedTitle(eindhoven)).toContain('Noord-Brabant');
    expect(newsSuggestedTitle(guess)).toContain('Netherlands');
    expect(newsSuggestedTitle(null)).toBeNull();
    expect(countryName('BE')).toBe('Belgium');
  });

  it('turn a site on at the end and off where it is', () => {
    const view = { chosen: [{ id: 'nl-nos' }, { id: 'own-abc' }] } as never;
    expect(newsIdsWith(view, 'nl-omroep-brabant')).toEqual(['nl-nos', 'own-abc', 'nl-omroep-brabant']);
    expect(newsIdsWithout(view, 'nl-nos')).toEqual(['own-abc']);
    expect(newsHasRoom({ chosen: Array.from({ length: NEWS_SOURCES_MAX }) } as never)).toBe(false);
  });

  it('read a refusal’s words for its field only', () => {
    const refused = new ApiError(422, 'validation_failed', 'Check the fields.', {}, 'news.addSite', {
      url: [NEWS_WORDS.notFeed],
    });
    expect(fieldProblem(refused, 'url')).toBe(NEWS_WORDS.notFeed);
    expect(fieldProblem(refused, 'ids')).toBeNull();
    expect(fieldProblem(new Error('x'), 'url')).toBeNull();
  });
});
