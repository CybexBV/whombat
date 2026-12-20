import { expect, it } from 'vitest';
import { whombatNames } from './whombatNames';

const a = { device: 'box-a', peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH', name: 'Studio' };
const b = { device: 'box-b', peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur', name: 'Studio' };

it('puts a distinct group before even a long name and keeps the original for the mark', () => {
  const name = 'Studio '.repeat(8).trim();
  const names = whombatNames([
    { ...a, name },
    { ...b, name: name.toLowerCase() },
  ]);
  expect(names.get(a.device)).toMatchObject({
    name,
    label: `UWY56 · ${name}`,
    fingerprint: 'UWY56 PIHYS 2H3IR 2B25F W276N',
  });
  expect(names.get(b.device)?.label).toBe(`M4E4H · ${name.toLowerCase()}`);
});

it('counts two ways of joining the same Whombat once', () => {
  const joined = { ...a, device: a.peerId };
  const names = whombatNames([a, joined]);
  expect(names.get(a.device)?.label).toBe('Studio');
  expect(names.get(joined.device)?.label).toBe('Studio');
  const withOther = whombatNames([a, joined, b]);
  expect(withOther.get(joined.device)?.label).toBe(withOther.get(a.device)?.label);
  expect(withOther.get(joined.device)?.label).not.toBe(withOther.get(b.device)?.label);
});

it('uses another fingerprint group when a real name already looks like the label, in either order', () => {
  const real = { device: 'box-c', name: 'UWY56 · Studio' };
  for (const boxes of [
    [a, b, real],
    [real, b, a],
  ]) {
    const names = whombatNames(boxes);
    expect(names.get(a.device)?.label).toBe('PIHYS · Studio');
    expect(names.get(b.device)?.label).toBe('4BNF3 · Studio');
    expect(names.get(real.device)?.label).toBe(real.name);
  }
});

it('uses the end of the device id when a pin is missing or unreadable', () => {
  const names = whombatNames([
    { device: 'box-101112', name: 'Studio' },
    { device: 'box-121314', name: 'studio', peerId: 'invalid' },
  ]);
  expect(names.get('box-101112')?.label).toBe('101112 · Studio');
  expect(names.get('box-121314')?.label).toBe('121314 · studio');
});
