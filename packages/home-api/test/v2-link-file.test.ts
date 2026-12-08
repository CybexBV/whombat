import { HomeBoxCallOutput } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, HOME_BOX, LINK_FILE_EXAMPLES } from '../src/v2/examples.js';
import {
  BoxesAddInput,
  HOME_API,
  HOME_BOXES_PER_WHOMBAT_MAX,
  HOME_LINK_FILES_MAX,
  HOME_LINKS_DIR,
  HomeAnswer,
  HomeLinkFile,
  homeLinkFileName,
  LinkedBox,
  linkedBoxOf,
  OwnLinkHost,
} from '../src/v2/index.js';

describe('a Whombat’s link file', () => {
  it('reads every example and keeps it the same through JSON', () => {
    for (const file of Object.values(LINK_FILE_EXAMPLES)) {
      const read = HomeLinkFile.parse(file);
      expect(HomeLinkFile.parse(JSON.parse(JSON.stringify(read)))).toEqual(read);
    }
  });

  it('names the home only once linked: a waiting join has heard no name', () => {
    expect(HomeLinkFile.safeParse({ ...LINK_FILE_EXAMPLES.waiting, name: 'Linden Lane' }).success).toBe(
      false,
    );
    const { name: _, ...unnamed } = LINK_FILE_EXAMPLES.teoHome.link;
    expect(HomeLinkFile.safeParse({ ...LINK_FILE_EXAMPLES.teoHome, link: unnamed }).success).toBe(false);
  });

  it('is named by the Home box’s key, in a folder of its own', () => {
    expect(`${HOME_LINKS_DIR}/${homeLinkFileName(HOME_BOX.key)}`).toBe(`home-links/${HOME_BOX.key}.json`);
    expect(() => homeLinkFileName('../secrets')).toThrow();
  });

  it('holds no key, token or anything it doesn’t name', () => {
    expect(HomeLinkFile.safeParse({ ...LINK_FILE_EXAMPLES.teoHome, linkKey: 'c2VjcmV0' }).success).toBe(
      false,
    );
    expect(HomeLinkFile.safeParse({ ...LINK_FILE_EXAMPLES.teoHome, v: 2 }).success).toBe(false);
  });

  it('defaults the link port on the home network', () => {
    const { port: _, ...reach } = LINK_FILE_EXAMPLES.teoHome.reach;
    expect(HomeLinkFile.parse({ ...LINK_FILE_EXAMPLES.teoHome, reach }).reach).toMatchObject({ port: 4791 });
  });

  it('answers `boxes` from the file and the link’s state', () => {
    const file = HomeLinkFile.parse(LINK_FILE_EXAMPLES.teoHome);
    const up = linkedBoxOf(file, { state: 'connected', since: '2026-12-12T03:12:00+01:00' });
    expect(LinkedBox.parse(up)).toEqual(CALL_EXAMPLES.boxes.output.boxes[0]);
    expect(linkedBoxOf(file, null)).toMatchObject({
      link: { state: 'unreachable', since: '2026-12-12T03:12:00+01:00' },
    });
    const never = HomeLinkFile.parse(LINK_FILE_EXAMPLES.teoOffice);
    expect(linkedBoxOf(never, null)).toMatchObject({ link: { state: 'unreachable', since: never.since } });
    const waiting = HomeLinkFile.parse(LINK_FILE_EXAMPLES.waiting);
    expect(LinkedBox.parse(linkedBoxOf(waiting, null))).toEqual(CALL_EXAMPLES['boxes.add'].output);
  });

  it('answers `full` past the most Home boxes one Whombat links, in the session’s words too', () => {
    const full = { ok: false, api: HOME_API, error: { code: 'full', what: 'boxes' } };
    expect(HomeAnswer.parse(full)).toEqual(full);
    expect(HomeBoxCallOutput.parse(full)).toEqual(full);
    expect(HOME_LINK_FILES_MAX).toBe(HOME_BOXES_PER_WHOMBAT_MAX);
  });

  it('accepts an optional own-address host on own_link reach and rejects invalid hosts', () => {
    expect(OwnLinkHost.parse('linden.whombat.app')).toBe('linden.whombat.app');
    expect(OwnLinkHost.parse('linden.box.whombat.app')).toBe('linden.box.whombat.app');
    for (const bad of [
      '127.0.0.1',
      '10.100.0.1',
      'localhost',
      'linden.whombat.app:443',
      'https://a.b',
      'a/b.com',
    ]) {
      expect(OwnLinkHost.safeParse(bad).success, `should reject ${bad}`).toBe(false);
    }
    const withHost = HomeLinkFile.parse({
      ...LINK_FILE_EXAMPLES.teoOffice,
      reach: { route: 'own_link', host: 'linden.whombat.app' },
    });
    expect(withHost.reach).toEqual({ route: 'own_link', host: 'linden.whombat.app' });
    expect(
      BoxesAddInput.parse({
        box: HOME_BOX.key,
        via: { route: 'own_link', host: 'linden.whombat.app' },
      }).via,
    ).toEqual({ route: 'own_link', host: 'linden.whombat.app' });
  });
});
