/**
 * The person's homes in Whombat's Inbox on the phone: off until the person turns it on, then a Check per home that is
 * one read over the home's own address with the list's passkey, never on its own. What a read found shows while the
 * Inbox does, opens the home's page, and goes when the Inbox goes, when it is turned off or when the home refuses.
 */
import type { HomeInboxRead, ReadHomeInboxSummaryOptions } from '@whombat/client/home-box/v2';
import { allWhombatsWords } from '@whombat/client/unified';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { generateIdentity } from '@whombat/secure-channel';
import { Linking } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EN } from '../i18n/catalog';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { homeInboxChoice } from './homeIssues';

const peer = async () => (await generateIdentity()).peerId;
const [WORK, LINDEN] = await Promise.all([peer(), peer()]);

const LIST = {
  record: { credentialId: 'cred-mara', userHandle: 'owner-mara', appliances: [WORK, LINDEN] },
  places: [{ appliance: LINDEN, host: 'linden.example.com' }],
  homeBoxes: [LINDEN],
} as unknown as PersonalPasskeyList;

const data = new Map<string, string>();
const env = {
  passkeys: { get: vi.fn() },
  list: { get: vi.fn((): PersonalPasskeyList | null => LIST), unlinked: () => [] as string[] },
  openRoute: vi.fn(),
  choice: homeInboxChoice(() => ({
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  })),
  uiOrigin: 'https://app.example.com',
  openWeb: vi.fn(),
};
vi.mock('./homeInboxEnv', () => ({ homeInboxEnv: () => env }));

const reads: { options: ReadHomeInboxSummaryOptions; answer: ReturnType<typeof deferred<HomeInboxRead>> }[] =
  [];
vi.mock('@whombat/client/home-box/v2', async (original) => ({
  ...(await original<typeof import('@whombat/client/home-box/v2')>()),
  readHomeInboxSummary: (options: ReadHomeInboxSummaryOptions) => {
    const answer = deferred<HomeInboxRead>();
    reads.push({ options, answer });
    return answer.promise;
  },
}));
const open = vi.fn();
vi.mock('../managed/homeProductLink', () => ({ openHomeProduct: open }));

const { HomeInboxSection } = await import('./homes');

const words = allWhombatsWords('en').homes;
const SUMMARY: HomeInboxRead = {
  kind: 'summary',
  box: LINDEN,
  summary: { home: 'Linden Lane', joins: 2, backupLate: true, devices: 0, paused: false },
};

beforeEach(() => {
  data.clear();
  reads.length = 0;
  open.mockClear();
  env.openWeb.mockClear();
  env.list.get.mockImplementation(() => LIST);
});

async function turnedOn() {
  const phone = await renderOnPhone(<HomeInboxSection showing />);
  await phone
    .buttons()
    .find((b) => b.label === EN['homeInbox.offer.turnOn'])
    ?.press();
  return phone;
}

describe('homes in Whombat’s Inbox on the phone', () => {
  it('starts off, offers itself, and asks nothing until the person checks', async () => {
    const phone = await renderOnPhone(<HomeInboxSection showing />);
    expect(phone.texts()).toContain(EN['homeInbox.offer.title']);
    expect(phone.buttons().map((b) => b.label)).toEqual([EN['homeInbox.offer.turnOn']]);
    await phone.buttons()[0]?.press();
    expect(phone.texts()).toContain(EN['homeInbox.idle']);
    expect(reads).toHaveLength(0);
    expect(env.passkeys.get).not.toHaveBeenCalled();
    await phone.unmount();
  });

  it('reads once per Check, at the home’s own address only, and shows what needs the owner', async () => {
    const phone = await turnedOn();
    const check = phone.buttons().find((b) => b.label.includes(EN['homeInbox.check']));
    await check?.press();
    // A second press while the first read runs asks nothing more.
    await phone
      .buttons()
      .find((b) => b.label.includes(EN['homeInbox.check']))
      ?.press();
    expect(reads).toHaveLength(1);
    const read = reads[0];
    expect(read?.options.box).toBe(LINDEN);
    expect(read?.options.reach).toEqual([{ route: 'own_link', host: 'linden.example.com' }]);
    expect(phone.texts()).toContain(EN['homeInbox.checking']);

    read?.answer.resolve(SUMMARY);
    await phone.settle();
    const texts = phone.texts();
    expect(texts).toContain('Linden Lane');
    expect(texts).toContain(words.joinsMany(2));
    expect(texts).toContain(words.backupLate);

    const rows = phone.buttons().filter((b) => b.label.includes('Linden Lane'));
    await rows.find((b) => b.label.includes(words.joinsMany(2)))?.press();
    expect(open).toHaveBeenLastCalledWith({ screen: 'box', box: LINDEN, page: 'people' });
    await rows.find((b) => b.label.includes(words.backupLate))?.press();
    expect(open).toHaveBeenLastCalledWith({ screen: 'box', box: LINDEN, page: 'settings' });

    // Leaving the Inbox forgets it; coming back asks nothing by itself.
    await phone.rerender(<HomeInboxSection showing={false} />);
    await phone.rerender(<HomeInboxSection showing />);
    expect(phone.texts()).not.toContain('Linden Lane');
    expect(phone.texts()).toContain(EN['homeInbox.idle']);
    expect(reads).toHaveLength(1);
    await phone.unmount();
  });

  it('stops a read and forgets it when the Inbox goes', async () => {
    const phone = await turnedOn();
    await phone
      .buttons()
      .find((b) => b.label.includes(EN['homeInbox.check']))
      ?.press();
    const read = reads[0];
    await phone.rerender(<HomeInboxSection showing={false} />);
    expect(read?.options.signal?.aborted).toBe(true);
    read?.answer.resolve(SUMMARY);
    await phone.rerender(<HomeInboxSection showing />);
    await phone.settle();
    expect(phone.texts()).not.toContain('Linden Lane');
    await phone.unmount();
  });

  it('drops what it showed when the home refuses the passkey', async () => {
    const phone = await turnedOn();
    await phone
      .buttons()
      .find((b) => b.label.includes(EN['homeInbox.check']))
      ?.press();
    reads[0]?.answer.resolve(SUMMARY);
    await phone.settle();
    await phone
      .buttons()
      .find((b) => b.label === EN['homeInbox.checkAgain'])
      ?.press();
    reads[1]?.answer.resolve({ kind: 'refused', reason: 'passkey' });
    await phone.settle();
    expect(phone.texts()).not.toContain(words.backupLate);
    expect(phone.texts()).toContain(EN['homeInbox.refused']);
    await phone.unmount();
  });

  it('offers the web for an older home', async () => {
    const phone = await turnedOn();
    await phone
      .buttons()
      .find((b) => b.label.includes(EN['homeInbox.check']))
      ?.press();
    reads[0]?.answer.resolve({
      kind: 'unsupported',
      api: { major: 2, minor: 40 },
      whoMustUpdate: 'home_box',
    });
    await phone.settle();
    expect(phone.texts()).toContain(EN['homeInbox.olderHome']);
    await phone
      .buttons()
      .find((b) => b.label === EN['homeInbox.web'])
      ?.press();
    expect(env.openWeb).toHaveBeenCalledWith(`https://app.example.com/homebox/${encodeURIComponent(LINDEN)}`);
    await phone.unmount();
  });

  it('turns off for good, forgetting what it found', async () => {
    const phone = await turnedOn();
    await phone
      .buttons()
      .find((b) => b.label.includes(EN['homeInbox.check']))
      ?.press();
    reads[0]?.answer.resolve(SUMMARY);
    await phone.settle();
    await phone
      .buttons()
      .find((b) => b.label === EN['homeInbox.turnOff'])
      ?.press();
    expect(phone.texts()).not.toContain('Linden Lane');
    expect(phone.texts()).toContain(EN['homeInbox.offer.title']);
    await phone.unmount();
  });

  it('offers the home’s pages as plain links: Whombat Home opens them, Ask opens on the web', async () => {
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const phone = await turnedOn();
    const doors = phone.buttons().filter((b) => b.label.endsWith(`, ${EN['homeInbox.home']}`));
    expect(doors.map((b) => b.label.split(',')[0])).toEqual([
      EN['homeInbox.door.rooms'],
      EN['homeInbox.door.energy'],
      EN['homeInbox.door.devices'],
      EN['homeInbox.door.routine'],
      EN['homeInbox.door.ask'],
    ]);
    await doors.find((b) => b.label.startsWith(EN['homeInbox.door.energy']))?.press();
    expect(openURL).toHaveBeenLastCalledWith(
      `https://app.example.com/homebox/${encodeURIComponent(LINDEN)}/energy`,
    );
    await doors.find((b) => b.label.startsWith(EN['homeInbox.door.ask']))?.press();
    expect(env.openWeb).toHaveBeenLastCalledWith(
      `https://app.example.com/homebox/${encodeURIComponent(LINDEN)}/assistant`,
    );
    // Nothing was read to offer them.
    expect(reads).toHaveLength(0);
    openURL.mockRestore();
    await phone.unmount();
  });

  it('shows nothing for a person whose list names no home, or another person on this phone', async () => {
    env.list.get.mockImplementation(() => null);
    const none = await renderOnPhone(<HomeInboxSection showing />);
    expect(none.texts()).toEqual([]);
    await none.unmount();

    data.set('whombat:home-inbox-owner', 'owner-someone-else');
    env.list.get.mockImplementation(() => LIST);
    const other = await renderOnPhone(<HomeInboxSection showing />);
    expect(other.texts()).toContain(EN['homeInbox.offer.title']);
    await other.unmount();
  });
});
