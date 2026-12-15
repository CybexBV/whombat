/**
 * Which of the person's Whombats the move from Home Assistant asks (docs/decisions/home.md): their own, over an open
 * session that answers the move's calls without a link to the Home box.
 */
import { HOME_IMPORT_ZIP_MAX_BYTES } from '@whombat/home-api/v2';
import { HOME_HA_FOLDER_MINOR, HOME_HA_OWN_WHOMBATS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { type ApplianceSession, StreamError } from '../../session/types';
import { answersHaHandOver, HomeHaFolderError, haHandOverWhombats, readHaFolderZip } from './whombat';

const session = (status: 'open' | 'connecting', minor = HOME_HA_OWN_WHOMBATS_MINOR) =>
  ({
    state: () => (status === 'open' ? { status, info: { protocol: { major: 5, minor } } } : { status }),
  }) as unknown as ApplianceSession;

describe('the Whombats the move from Home Assistant asks', () => {
  it('asks only the person’s own Whombats over an open session that answers without a link', () => {
    const mine = { device: 'hq', name: 'Burrow HQ', owner: true, session: session('open') };
    expect(answersHaHandOver(mine)).toBe(true);
    expect(answersHaHandOver({ ...mine, owner: false })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: null })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: session('connecting') })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: session('open', HOME_HA_OWN_WHOMBATS_MINOR - 1) })).toBe(
      false,
    );
    expect(
      haHandOverWhombats([mine, { ...mine, device: 'river', owner: false }]).map((w) => w.device),
    ).toEqual(['hq']);
  });
});

/** A session whose `homeBox.haFiles` export opens with these chunks, or refuses with this error. */
const exporting = (opened: Uint8Array[] | Error) => {
  const asked: unknown[] = [];
  let cancelled = false;
  const s = {
    state: () => ({ status: 'open', info: { protocol: { major: 5, minor: HOME_HA_FOLDER_MINOR } } }),
    async openResource(spec: unknown) {
      asked.push(spec);
      if (opened instanceof Error) throw opened;
      return {
        meta: { kind: 'export', contentType: 'application/zip', name: 'home-assistant.zip', size: null },
        chunks: (async function* () {
          for (const chunk of opened) yield chunk;
        })(),
        cancel: () => {
          cancelled = true;
        },
      };
    },
  } as unknown as ApplianceSession;
  return { s, asked, cancelled: () => cancelled };
};

const problemOf = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HomeHaFolderError);
  return (err as HomeHaFolderError).problem;
};

describe('Home Assistant’s folder through a Whombat', () => {
  it('reads the zip from the Whombat’s export, and only from one at session minor 138', async () => {
    const head = new Uint8Array(20).fill(7);
    const { s, asked } = exporting([head, Uint8Array.of(1, 2), Uint8Array.of(3)]);
    expect(await readHaFolderZip(s, 'con_main')).toEqual(Uint8Array.of(...head, 1, 2, 3));
    // Less than an empty zip isn't one.
    expect(await problemOf(readHaFolderZip(exporting([Uint8Array.of(1)]).s, 'con_main'))).toBe('failed');
    expect(asked).toEqual([{ kind: 'export', op: 'homeBox.haFiles', input: { connection: 'con_main' } }]);

    const mine = { device: 'hq', name: 'Burrow HQ', owner: true };
    const [reads] = haHandOverWhombats([{ ...mine, session: s }]);
    expect(reads?.folder).toBeTypeOf('function');
    const [older] = haHandOverWhombats([{ ...mine, session: session('open', HOME_HA_FOLDER_MINOR - 1) }]);
    expect(older).toBeDefined();
    expect(older?.folder).toBeUndefined();
  });

  it('says the Whombat’s own reason it can’t, and only the reasons it knows', async () => {
    const refused = (problem: string) =>
      new StreamError('refused', 'The SSH server shows another host key.', { code: 'ha_files', problem });
    expect(await problemOf(readHaFolderZip(exporting(refused('host_key')).s, 'con_main'))).toBe('host_key');
    expect(await problemOf(readHaFolderZip(exporting(refused('no_server')).s, 'con_main'))).toBe('no_server');
    expect(await problemOf(readHaFolderZip(exporting(refused('whatever')).s, 'con_main'))).toBe('failed');
    expect(
      await problemOf(
        readHaFolderZip(exporting(new StreamError('lost', 'The connection dropped.')).s, 'con_main'),
      ),
    ).toBe('failed');
  });

  it('stops reading a zip bigger than Bring in takes', async () => {
    // Stand-ins with only a length: the read stops before it copies a byte.
    const huge = { byteLength: HOME_IMPORT_ZIP_MAX_BYTES } as Uint8Array;
    const e = exporting([huge, Uint8Array.of(1)]);
    expect(await problemOf(readHaFolderZip(e.s, 'con_main'))).toBe('too_big');
    expect(e.cancelled()).toBe(true);
  });
});
