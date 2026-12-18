/**
 * Whombat Home's addresses on the web (docs/decisions/product-apps.md): its own pages under `/homebox` are never read as
 * a home, and a shared page remembers it was opened from Home.
 */
import { describe, expect, it } from 'vitest';
import {
  HOME_ENTRY_PATH,
  homeBoxKeyOfPath,
  homeEntryPageOf,
  isHomeOnlyPath,
  isHomeProductPath,
  openedFromHome,
  withFromHome,
} from './homeOnlyPath';

const KEY = `12D3KooW${'A'.repeat(44)}`;

describe('Whombat Home’s addresses', () => {
  it('tells Home’s own pages from a home’s pages', () => {
    expect(homeEntryPageOf(HOME_ENTRY_PATH)).toBe('entry');
    expect(homeEntryPageOf('/homebox/')).toBe('entry');
    expect(homeEntryPageOf('/homebox/homes')).toBe('homes');
    expect(homeEntryPageOf('/homebox/add')).toBe('add');
    expect(homeEntryPageOf('/homebox/welcome')).toBe('welcome');
    expect(homeEntryPageOf(`/homebox/${KEY}`)).toBeNull();
    expect(homeEntryPageOf('/homebox/homes/more')).toBeNull();
    expect(homeBoxKeyOfPath('/homebox/homes')).toBeNull();
    expect(homeBoxKeyOfPath('/homebox')).toBeNull();
    expect(homeBoxKeyOfPath(`/homebox/${KEY}/people`)).toBe(KEY);
    expect(isHomeOnlyPath('/homebox/welcome')).toBe(false);
    expect(isHomeOnlyPath(`/homebox/${KEY}`)).toBe(true);
    expect(isHomeOnlyPath('/home/join')).toBe(true);
  });

  it('counts Home’s sign-in pages as Home’s, and never Whombat’s', () => {
    expect(isHomeProductPath('/home/auth/verify')).toBe(true);
    expect(isHomeProductPath('/home/auth/phone')).toBe(true);
    expect(isHomeProductPath('/homebox/add')).toBe(true);
    expect(isHomeProductPath('/auth/verify')).toBe(false);
    expect(isHomeProductPath('/home')).toBe(false);
  });

  it('marks a shared page as opened from Home', () => {
    expect(withFromHome('/add')).toBe('/add?app=home');
    expect(withFromHome('/add?code=ABCD-EFGH')).toBe('/add?code=ABCD-EFGH&app=home');
    expect(openedFromHome('?code=ABCD-EFGH&app=home')).toBe(true);
    expect(openedFromHome('?app=whombat')).toBe(false);
    expect(openedFromHome('')).toBe(false);
  });
});
