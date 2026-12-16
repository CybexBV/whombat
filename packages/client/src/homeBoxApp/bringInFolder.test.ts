/**
 * Bring in from Home Assistant's folder through the person's own Whombat (docs/decisions/home.md HOM-275): which folder
 * choices the app offers, in which order, and what it says while it reads and when it can't.
 */
import type { HaCandidate } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error, HomeHaFolderError } from '../homeBox/v2/whombat';
import {
  type HomeFolderAnswer,
  homeBringInFolderChoices,
  homeFolderCombinedRetry,
  homeFolderCombinedRetryText,
  homeFolderProblemText,
  homeFolderSameHa,
  homeFolderStageText,
} from './bringInFolder';

const CHECKED = '2026-12-15T09:00:00.000Z';

const candidate = (
  connection: string,
  url: string,
  ha: string | null,
  files: HaCandidate['files'],
): HaCandidate => ({
  connection,
  name: connection === 'con_cabin' ? 'Cabin' : 'Home Assistant',
  url,
  ha,
  version: '2026.12.0',
  test: {
    state: 'works',
    checked: CHECKED,
    found: { devices: 10, rooms: 4, automations: 6, scenes: 2, knx: true },
  },
  ...(files !== undefined && { files }),
});

const ready = (server: string) => ({ state: 'ready' as const, server, checked: CHECKED });

const answer = (device: string, name: string, candidates: HaCandidate[], reads = true): HomeFolderAnswer => ({
  device,
  name,
  answer: { candidates },
  reads,
});

describe('Bring in from Home Assistant’s folder', () => {
  it('offers each Home Assistant a Whombat reads over SSH once: ready ones first, the Home box’s own first', () => {
    const choices = homeBringInFolderChoices(
      [
        answer('river', 'Riverside', [
          candidate('con_cabin', 'http://cabin.example:8123', 'ha-cabin', ready('cabin-ssh')),
          // The same Home Assistant the other Whombat reads, but it can't now: offered through the one that can.
          candidate('con_main2', 'http://ha.example:8123', 'ha-main', {
            state: 'cant_read',
            server: 'main-ssh',
            checked: CHECKED,
            problem: 'host_key',
          }),
        ]),
        answer('hq', 'Burrow HQ', [
          candidate('con_main', 'http://ha.example:8123', 'ha-main', ready('main-ssh')),
          // No SSH server at this address: not offered.
          candidate('con_none', 'http://other.example:8123', 'ha-other', null),
          // An older Whombat says nothing of files: not offered.
          candidate('con_old', 'http://old.example:8123', 'ha-old', undefined),
        ]),
        // A Whombat the app can't have read a folder: not asked.
        answer('old', 'Old', [candidate('con_x', 'http://x.example:8123', 'ha-x', ready('x'))], false),
      ],
      'http://HA.example:8123/',
      'en',
    );
    expect(choices.map((c) => c.key)).toEqual(['hq con_main', 'river con_cabin']);
    expect(choices[0]).toMatchObject({
      device: 'hq',
      connection: 'con_main',
      whombat: 'Burrow HQ',
      server: 'main-ssh',
      ready: true,
      title: 'Home Assistant’s folder, through Burrow HQ',
    });
    expect(choices[0]?.line).toContain('reads the folder over SSH as main-ssh');
    expect(choices[0]?.line).toContain('never secrets.yaml');
    // Each Home Assistant by its own name, so two on one Whombat aren't mixed up.
    expect(choices[1]?.title).toBe('Cabin’s folder, through Riverside');
  });

  it('says why a folder can’t be read now, in the person’s language', () => {
    const [cant] = homeBringInFolderChoices(
      [
        answer('hq', 'Burrow HQ', [
          candidate('con_main', 'http://ha.example:8123', 'ha-main', {
            state: 'cant_read',
            server: 'main-ssh',
            checked: CHECKED,
            problem: 'host_key',
          }),
        ]),
      ],
      null,
      'nl',
    );
    expect(cant).toMatchObject({ ready: false, title: 'De map van Home Assistant, via Burrow HQ' });
    expect(cant?.line).toContain('main-ssh');
    expect(cant?.line).not.toContain('{');
  });

  it('says where reading is, and why it didn’t work', () => {
    expect(homeFolderStageText({ step: 'reading' }, 'Burrow HQ', 'en')).toBe(
      'Burrow HQ is reading Home Assistant’s folder…',
    );
    expect(homeFolderStageText({ step: 'sending', sent: 0.426 }, 'Burrow HQ', 'en')).toBe(
      'Giving it to the Home box… 43 %',
    );
    expect(homeFolderStageText({ step: 'sending', sent: 7 }, 'Burrow HQ', 'en')).toContain('100 %');
    expect(homeFolderStageText({ step: 'previewing' }, 'Burrow HQ', 'en')).not.toContain('{');

    const choice = { whombat: 'Burrow HQ', server: 'main-ssh' };
    expect(homeFolderProblemText(new HomeHaFolderError('refused'), choice, 'en')).toBe(
      'main-ssh doesn’t take Burrow HQ’s SSH key.',
    );
    expect(homeFolderProblemText(new HomeHaFolderError('too_big'), choice, 'en')).toBe(
      'Home Assistant’s folder is too big to bring in this way.',
    );
    // The Home box's own refusal of the zip is said as any Home box refusal.
    const boxSays = homeFolderProblemText(
      new HomeBoxV2Error({ code: 'import_source', source: 'zip', problem: 'unreadable' }),
      choice,
      'en',
    );
    expect(boxSays).toBe('The Home box couldn’t open what Burrow HQ read. Try again.');
    const say = (error: ConstructorParameters<typeof HomeBoxV2Error>[0]) =>
      homeFolderProblemText(new HomeBoxV2Error(error), choice, 'en');
    expect(say({ code: 'import_source', source: 'zip', problem: 'too_big' })).toBe(
      'Home Assistant’s folder is too big to bring in this way.',
    );
    expect(say({ code: 'too_big' })).toBe('Home Assistant’s folder is too big to bring in this way.');
    expect(say({ code: 'import_source', source: 'zip', problem: 'no_config' })).toContain(
      'finds no Home Assistant folder',
    );
  });

  it('reads both sources in one preview only for the exact Home Assistant the Home box reads (2.22)', () => {
    const box = { url: 'http://ha.example:8123', ha: 'ha-main' };
    // The same id wins over the address, and another id loses whatever the address.
    expect(homeFolderSameHa({ ha: 'ha-main', url: 'http://10.0.0.5:8123' }, box)).toBe(true);
    expect(homeFolderSameHa({ ha: 'ha-cabin', url: 'http://ha.example:8123' }, box)).toBe(false);
    // Without an id on either side, only the same scheme, host and port.
    expect(homeFolderSameHa({ ha: null, url: 'http://HA.example:8123/lovelace' }, box)).toBe(true);
    expect(homeFolderSameHa({ ha: null, url: 'https://ha.example:8123' }, box)).toBe(false);
    expect(homeFolderSameHa({ ha: null, url: 'http://ha.example:8124' }, box)).toBe(false);
    expect(homeFolderSameHa({ ha: 'ha-main', url: 'http://ha.example:8123' }, null)).toBe(false);

    const answers = [
      answer('hq', 'Burrow HQ', [
        candidate('con_main', 'http://ha.example:8123', 'ha-main', ready('main-ssh')),
        candidate('con_cabin', 'http://cabin.example:8123', 'ha-cabin', ready('cabin-ssh')),
      ]),
    ];
    const both = homeBringInFolderChoices(answers, box.url, 'en', box);
    expect(both.map((c) => [c.connection, c.combines])).toEqual([
      ['con_main', true],
      ['con_cabin', false],
    ]);
    expect(both[0]).toMatchObject({ ha: 'ha-main', url: 'http://ha.example:8123' });
    // Below 2.22, or without a working connection, the app gives no box: every read is the folder alone.
    expect(homeBringInFolderChoices(answers, box.url, 'en').every((c) => !c.combines)).toBe(true);
  });

  it('offers the one source that can still be read when both couldn’t', () => {
    const error = (e: ConstructorParameters<typeof HomeBoxV2Error>[0]) => new HomeBoxV2Error(e);
    // The folder isn't from the Home Assistant the Home box reads: its connection alone.
    expect(
      homeFolderCombinedRetry(error({ code: 'import_source', source: 'zip', problem: 'not_found' })),
    ).toBe('live');
    // The Home box can't read Home Assistant: the folder alone.
    expect(homeFolderCombinedRetry(error({ code: 'home_assistant', problem: 'not_connected' }))).toBe(
      'files',
    );
    expect(homeFolderCombinedRetry(error({ code: 'home_assistant', problem: 'unreachable' }))).toBe('files');
    expect(
      homeFolderCombinedRetry(error({ code: 'import_source', source: 'zip', problem: 'unreadable' })),
    ).toBe('live');
    expect(homeFolderCombinedRetry(new HomeHaFolderError('refused'))).toBe('live');
    expect(homeFolderCombinedRetry(error({ code: 'unreachable', since: new Date().toISOString() }))).toBe(
      null,
    );
    for (const locale of ['en', 'nl']) {
      const live = homeFolderCombinedRetryText('live', locale);
      const files = homeFolderCombinedRetryText('files', locale);
      expect(live.button).not.toBe(files.button);
      expect(`${live.line}${files.line}`).not.toContain('{');
    }
  });
});
