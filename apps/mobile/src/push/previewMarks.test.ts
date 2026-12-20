import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { DEFAULT_WHOMBAT_IDENTITY, WHOMBAT_ICONS } from '@whombat/client/unified';
import { nativeThemes } from '@whombat/tokens';
import { afterEach, expect, it, vi } from 'vitest';
import { WhombatLive } from '../../modules/whombat-live';
import { COMMUNITY_ORG } from '../managed/community';
import { mixColor } from '../ui/HomeMark';
import { whombatAccentColor, whombatAccentText } from '../ui/WhombatMark';
import { whombatIdentities } from '../ui/whombatIdentity';
import { pushAddress } from './elsewhereStore';
import { previewMarks, syncPreviewMarks } from './previewMarks';
import { senderScope } from './visit';

const box = { load: vi.fn(), onWipe: vi.fn((_listener: () => void) => vi.fn()) };
vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { setPushNames: vi.fn() } }));
vi.mock('../ui/whombatIdentity', async () => {
  const { createWhombatIdentityStore } = await import('@whombat/client/unified');
  const data = new Map<string, string>();
  return {
    whombatIdentities: createWhombatIdentityStore(() => ({
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
    })),
  };
});

const office: KnownAppliance = {
  device: 'dev_office',
  peerId: 'peer-office',
  name: ' Office ',
  accent: 'teal',
  orgId: 'org',
  enrolled: true,
  pinSource: 'add-link',
  kitPending: false,
};
const joined = {
  ...office,
  device: 'peer-school',
  peerId: 'peer-school',
  orgId: COMMUNITY_ORG,
  accountId: 'person',
  name: 'École',
};
const source = { endpoint: 'phone', records: () => [office, joined], theme: nativeThemes.light };
const saved = { endpoint: 'phone', device: 'dev_school', code: 'old-code' };
const token = 'current-token';
const work = pushFromCode(token, office.device);
const school = pushFromCode(token, saved.device);
const send = vi.mocked(WhombatLive.setPushNames);

afterEach(() => {
  box.onWipe.mock.calls.at(-1)?.[0]?.();
  pushAddress.set(null);
  whombatIdentities.set(joined.peerId, DEFAULT_WHOMBAT_IDENTITY);
  vi.clearAllMocks();
});

it.each(['light', 'dark'] as const)(
  'uses the pinned choice and the two switcher colours in %s',
  async (mode) => {
    const theme = nativeThemes[mode];
    whombatIdentities.set(joined.peerId, { icon: 'music', accent: 'purple' });
    box.load.mockResolvedValue(saved);
    const { names, marks } = await previewMarks({ ...source, theme }, token, box);
    expect(box.load).toHaveBeenCalledExactlyOnceWith(senderScope(joined.peerId, joined.accountId), 'device');
    expect(names).toEqual({ [work]: 'Office', [school]: 'École' });
    expect(marks).toEqual({
      [work]: {
        icon: 'letter',
        letter: 'O',
        ink: whombatAccentText('teal', theme),
        fill: mixColor(whombatAccentColor('teal', theme), theme.colors.sf, 0.16),
      },
      [school]: {
        icon: 'music',
        letter: 'É',
        ink: whombatAccentText('purple', theme),
        fill: mixColor(whombatAccentColor('purple', theme), theme.colors.sf, 0.16),
      },
    });
  },
);

it('ignores a sender saved for another phone, ambiguous codes and unenrolled boxes', async () => {
  box.load.mockResolvedValueOnce({ ...saved, endpoint: 'different' });
  expect((await previewMarks(source, token, box)).names).toEqual({
    [work]: 'Office',
    [pushFromCode(token, joined.device)]: 'École',
  });
  box.load.mockResolvedValueOnce({ ...saved, device: office.device });
  expect(await previewMarks(source, token, box)).toEqual({ names: {}, marks: {} });
  const records = () => [office, { ...joined, enrolled: false }];
  expect(await previewMarks({ ...source, records }, token, box)).toEqual({ names: {}, marks: {} });
});

it('treats the same pinned Whombat enrolled both ways as one', async () => {
  const records = () => [office, { ...joined, peerId: office.peerId, device: office.peerId }];
  expect(await previewMarks({ ...source, records }, token, box)).toEqual({ names: {}, marks: {} });
});

it('distinguishes long matching names before the preview can cut them off and keeps both initials', async () => {
  const name = 'Studio for the design and production of community events';
  const records = () => [
    { ...office, peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH', name },
    {
      ...joined,
      peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur',
      name: ` ${name.toUpperCase()} `,
    },
  ];
  box.load.mockResolvedValue(saved);
  const { names, marks } = await previewMarks({ ...source, records }, token, box);
  expect(names).toEqual({ [work]: `UWY56 · ${name}`, [school]: `M4E4H · ${name.toUpperCase()}` });
  expect(marks[work]?.letter).toBe('S');
  expect(marks[school]?.letter).toBe('S');
});

it('replaces names and marks after edits, reset, token rotation and removal', async () => {
  let records = source.records();
  box.load.mockResolvedValue(saved);
  syncPreviewMarks({ ...source, records: () => records }, box);
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({}, {}));
  pushAddress.set(token);
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]?.[school]?.letter).toBe('É'));
  whombatIdentities.set(joined.peerId, { icon: 'star', accent: 'blue' });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]?.[school]?.icon).toBe('star'));
  records = [office, { ...joined, name: 'Lab' }];
  whombatIdentities.set(joined.peerId, DEFAULT_WHOMBAT_IDENTITY);
  await vi.waitFor(() =>
    expect(send.mock.lastCall?.[1]?.[school]).toMatchObject({ icon: 'letter', letter: 'L' }),
  );
  pushAddress.set('new-token');
  await vi.waitFor(() =>
    expect(send.mock.lastCall?.[0]).toEqual({
      [pushFromCode('new-token', office.device)]: 'Office',
      [pushFromCode('new-token', saved.device)]: 'Lab',
    }),
  );
  records = [office];
  whombatIdentities.set(joined.peerId, DEFAULT_WHOMBAT_IDENTITY);
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({}, {}));
});

it('does not restore a signed-out person’s marks when a pending read completes', async () => {
  let resolve!: (value: typeof saved) => void;
  const pending = new Promise<typeof saved>((done) => {
    resolve = done;
  });
  box.load.mockReturnValue(pending);
  pushAddress.set(token);
  syncPreviewMarks(source, box);
  expect(box.load).toHaveBeenCalledOnce();
  box.onWipe.mock.calls[0]?.[0]?.();
  resolve(saved);
  whombatIdentities.set(joined.peerId, { icon: 'star', accent: 'green' });
  await new Promise((done) => setImmediate(done));
  expect(send).not.toHaveBeenCalled();
  expect(box.load).toHaveBeenCalledOnce();
});

it('has a local Android drawing for every glyph in the picker', () => {
  const kotlin = readFileSync(
    join(__dirname, '../../modules/whombat-live/android/src/main/java/com/whombat/live/PushMark.kt'),
    'utf8',
  );
  const glyphs = Array.from(kotlin.matchAll(/"(\w+)" to "M/g), (m) => m[1]);
  expect(glyphs.sort()).toEqual(WHOMBAT_ICONS.filter((name) => name !== 'letter').sort());
});
