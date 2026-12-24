/**
 * Find My's rows read as people: what a row says as Find My lists it and once its person is chosen, in the Mac's own
 * language, and who is who when a name is there twice. Made-up names and places only.
 */
import { describe, expect, it } from 'vitest';
import {
  buttonsOf,
  findMyPersonId,
  findMyRows,
  geocodeQuery,
  hasLocation,
  isUnnamed,
  parseFindMyRow,
  rowId,
  rowParts,
  rowsByName,
} from './findmy-rows';
import { toHostUiElement } from './map';
import { DOT } from './testing/fake-findmy';

describe('Find My’s rows', () => {
  it('split on the middle dot and its no-break spaces', () => {
    expect(rowParts(`Mara Visser${DOT}Nearby${DOT}Home${DOT}Now`)).toEqual([
      'Mara Visser',
      'Nearby',
      'Home',
      'Now',
    ]);
    expect(rowParts('Mara Visser · Home')).toEqual(['Mara Visser', 'Home']);
  });

  it('read as name, place, street, when and nearby, wherever Find My puts “Nearby”', () => {
    expect(parseFindMyRow(`Mara Visser${DOT}Nearby${DOT}Home${DOT}Now`)).toEqual({
      name: 'Mara Visser',
      place: 'Home',
      address: null,
      when: 'Now',
      nearby: true,
    });
    expect(parseFindMyRow(`Ruben Visser${DOT}Nearby${DOT}Lelystad${DOT}5 min ago`)).toMatchObject({
      place: 'Lelystad',
      when: '5 min ago',
      nearby: true,
    });
    // A chosen row adds the street.
    expect(
      parseFindMyRow(`Mara Visser${DOT}Home${DOT}Nearby${DOT}Damrak 1, Amsterdam${DOT}5 minutes ago`),
    ).toEqual({
      name: 'Mara Visser',
      place: 'Home',
      address: 'Damrak 1, Amsterdam',
      when: '5 minutes ago',
      nearby: true,
    });
    expect(parseFindMyRow(`Ruben Visser${DOT}Lelystad${DOT}Now`)).toMatchObject({
      place: 'Lelystad',
      nearby: false,
    });
  });

  it('never take the distance for the street or the place, also with a decimal comma', () => {
    expect(parseFindMyRow(`Ruben Visser${DOT}5,5 km${DOT}Lelystad${DOT}Now`)).toEqual({
      name: 'Ruben Visser',
      place: 'Lelystad',
      address: null,
      when: 'Now',
      nearby: false,
    });
    expect(parseFindMyRow(`Ruben Visser${DOT}5,5 km${DOT}Stationsplein 1, Lelystad${DOT}Now`)).toMatchObject({
      place: null,
      address: 'Stationsplein 1, Lelystad',
    });
    for (const far of ['3.4 mi', '800 m', '12 km', '1,2\u00a0km', '<0.1 mi'])
      expect(parseFindMyRow(`Ruben Visser${DOT}${far}${DOT}Lelystad${DOT}Now`)).toMatchObject({
        place: 'Lelystad',
        address: null,
      });
  });

  it('have no place with fewer than three parts', () => {
    expect(parseFindMyRow(`Mara’s Keys${DOT}No location found`)).toEqual({
      name: 'Mara’s Keys',
      place: null,
      address: null,
      when: 'No location found',
      nearby: false,
    });
    expect(parseFindMyRow('Mara Visser')).toMatchObject({ name: 'Mara Visser', place: null, when: null });
    expect(parseFindMyRow(' · ')).toBeNull();
  });

  it('are the buttons with the middle dot, each name once; pins, tabs and the map are not', () => {
    const el = (role: string, desc: string) => toHostUiElement({ id: desc, role, desc });
    const rows = findMyRows([
      el('AXRadioButton', 'People'),
      el('AXButton', `Mara Visser${DOT}Nearby${DOT}Home${DOT}Now`),
      el('AXGenericElement', 'Mara Visser,Map pin'),
      el('AXButton', `Mara Visser${DOT}Home${DOT}Now`),
      el('AXButton', 'Zoom in'),
      el('AXImage', 'Map'),
      el('AXButton', `Noor Visser${DOT}No location found`),
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Mara Visser', 'Noor Visser']);
  });

  it('give each person an id that stays with the name', () => {
    expect(findMyPersonId('Mara Visser')).toMatch(/^[0-9a-f]{12}$/);
    expect(findMyPersonId('Mara Visser')).toBe(findMyPersonId('Mara Visser'));
    expect(findMyPersonId('Mara Visser')).not.toBe(findMyPersonId('Ruben Visser'));
  });

  it('ask the geocoder for the street, else a place that is somewhere', () => {
    expect(geocodeQuery({ address: 'Damrak 1, Amsterdam', place: 'Home' })).toBe('Damrak 1, Amsterdam');
    expect(geocodeQuery({ address: null, place: 'Lelystad' })).toBe('Lelystad');
    expect(geocodeQuery({ address: null, place: 'Home' })).toBeNull();
    expect(geocodeQuery({ address: null, place: null })).toBeNull();
  });
});

describe('a row in any language and any country', () => {
  const row = (...words: string[]) => parseFindMyRow(['Mara Visser', ...words].join(DOT));
  const chosen = (place: string | null, ...words: string[]) =>
    parseFindMyRow(['Mara Visser', ...words].join(DOT), { place });

  it('knows “Nearby” by its word, or by where it stands', () => {
    for (const nearby of ['Nearby', 'In de buurt', 'In der Nähe', 'À proximité', 'I närheten'])
      expect(row(nearby, 'Thuis', 'Nu'), nearby).toMatchObject({ place: 'Thuis', nearby: true });
    expect(chosen('Hemma', 'Hemma', 'I närheten', 'Storgatan 4, Uppsala', 'Nu')).toMatchObject({
      place: 'Hemma',
      address: 'Storgatan 4, Uppsala',
      nearby: true,
    });
  });

  it('takes a town with its country for a town, and a chosen row for the street in it', () => {
    for (const town of ['Cologne, Germany', 'Keulen, Duitsland', 'Köln, Deutschland', 'Lyon, Rhône, France'])
      expect(row('210 km', town, 'Now'), town).toMatchObject({ place: town, address: null });
    // Mostly without a number; the country is the list's, since another one may have the same street and town.
    expect(chosen('Cologne, Germany', '210 km', 'Domstraße, Cologne', 'Now')).toMatchObject({
      place: 'Cologne, Germany',
      address: 'Domstraße, Cologne, Germany',
    });
    expect(chosen('Cologne, Germany', '210 km', 'Domstraße 4, Cologne, Germany', 'Now')?.address).toBe(
      'Domstraße 4, Cologne, Germany',
    );
    expect(chosen('Wilgendam', '2 km', 'Kerkpad, Wilgendam', 'Now')).toMatchObject({
      place: 'Wilgendam',
      address: 'Kerkpad, Wilgendam',
    });
    // A town that is called as its country is.
    expect(chosen('Luxembourg', '300 km', 'Rue Basse, Luxembourg', 'Now')?.address).toBe(
      'Rue Basse, Luxembourg',
    );
  });

  it('never takes a town for a street when Find My names no street', () => {
    expect(chosen('Cologne, Germany', '210 km', 'Cologne, Germany', 'Now')).toMatchObject({
      place: 'Cologne, Germany',
      address: null,
    });
    expect(chosen('Cologne, Germany', '190 km', 'Bonn, Germany', 'Now')).toMatchObject({
      place: 'Bonn, Germany',
      address: null,
    });
    expect(chosen('Home', 'Home', 'Nearby', 'Cologne, Germany', 'Now')).toMatchObject({
      place: 'Home',
      address: null,
      nearby: true,
    });
  });

  it('never takes “Address unavailable” for a place or a street', () => {
    expect(chosen('Home', 'Home', 'Nearby', 'Address unavailable', 'Now')).toMatchObject({
      place: 'Home',
      address: null,
      nearby: true,
    });
    for (const none of [
      row('5 km', 'Address unavailable', 'Now'),
      chosen('Lelystad', 'Address unavailable', 'Now'),
    ]) {
      expect(none).toMatchObject({ place: 'Address unavailable', address: null });
      expect(none && isUnnamed(none) && hasLocation(none)).toBe(true);
      expect(none && geocodeQuery(none)).toBeNull();
    }
    expect(isUnnamed({ place: 'Lelystad', address: null })).toBe(false);
  });

  it('takes a town with its state for a town, in the list and once chosen', () => {
    expect(row('5 mi', 'San Jose, CA', 'Now')).toMatchObject({ place: 'San Jose, CA', address: null });
    expect(chosen('San Jose, CA', '5 mi', '123 Main St, San Jose, CA', 'Now')).toMatchObject({
      place: 'San Jose, CA',
      address: '123 Main St, San Jose, CA',
    });
    expect(chosen('San Jose, CA', '5 mi', 'San Jose, CA', 'Now')).toMatchObject({
      place: 'San Jose, CA',
      address: null,
    });
    // Another town, not a street in the last one.
    expect(chosen('San Jose, CA', '9 mi', 'Palo Alto, CA', 'Now')).toMatchObject({
      place: 'Palo Alto, CA',
      address: null,
    });
  });

  it('reads a chosen row that still looks as listed as listed', () => {
    expect(chosen('Home', 'Nearby', 'Home', 'Now')).toMatchObject({
      place: 'Home',
      address: null,
      nearby: true,
    });
    // Another place, not another street.
    expect(chosen('Home', '5,5 km', 'Lelystad', 'Now')).toMatchObject({ place: 'Lelystad', address: null });
    // The street of someone without a card of their own; the list says which town.
    expect(chosen('Lelystad', '5,5 km', 'Stationsplein 2, Lelystad', 'Now')).toMatchObject({
      place: 'Lelystad',
      address: 'Stationsplein 2, Lelystad',
    });
  });

  it('never looks up the person’s own places by name', () => {
    for (const place of ['Home', 'Thuis', 'Werk', 'Zuhause', 'Domicile', 'Casa', 'Trabajo'])
      expect(geocodeQuery({ place, address: null }), place).toBeNull();
  });
});

describe('a name that is there twice', () => {
  const el = (words: string[], at: { x?: number; w?: number } = {}) =>
    toHostUiElement({
      id: 'w0',
      role: 'AXButton',
      desc: ['Sam Visser', ...words].join(DOT),
      x: 0,
      w: 300,
      ...at,
    });

  it('is one person when both rows say the same, and two when they don’t', () => {
    expect(findMyRows([el(['Nearby', 'Home', 'Now']), el(['Nearby', 'Home', 'Now'])])).toHaveLength(1);
    // Listed once more with the street, as a chosen row is.
    expect(findMyRows([el(['5 km', 'Lelystad', 'Now']), el(['Kade 1, Lelystad', 'Now'])])).toHaveLength(1);
    const two = findMyRows([el(['5 km', 'Lelystad', 'Now']), el(['9 km', 'Dronten', 'Now'])]);
    expect(two.map((r) => r.twin)).toEqual([1, 2]);
    expect(new Set([...two.map(rowId), findMyPersonId('Sam Visser')]).size).toBe(3);
  });

  it('is one person when the other button isn’t in the list but on the map', () => {
    const elements = [el(['5 km', 'Lelystad', 'Now']), el(['Kade 9, Rietveen', 'Now'], { x: 900, w: 200 })];
    expect(findMyRows(elements)).toMatchObject([{ place: 'Lelystad', twin: 0 }]);
    expect(rowsByName(elements).get('Sam Visser')).toHaveLength(1);
    // Once Sam is chosen the street may stand in either: the list comes first.
    expect(buttonsOf([...elements].reverse(), 'Sam Visser').map((e) => e.x)).toEqual([0, 900]);
  });
});
