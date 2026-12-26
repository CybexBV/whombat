import { PERSONAL_PASSKEY_RP_IDS } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { APP_EXAMPLES, CALL_EXAMPLES, HOME_BOX, KEYS, LINK_EXAMPLES, PEOPLE } from '../src/v2/examples.js';
import {
  AppFrame,
  askerRefusal,
  BOX_ASKS,
  boxAskAllowed,
  CLAIM_JOBS,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_IMPORT_ZIP_MAX_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_MESSAGE_MAX_BYTES,
  HOME_PASSKEY_RP_IDS,
  HOME_SEALED_PIECE_BYTES,
  type HomeCallName,
  homeInviteLink,
  homeJsonBytes,
  homePasskeyChallenge,
  homeTunnelTopic,
  LINK_JOBS,
  LinkFrame,
  OtherWayIn,
  PersonRow,
  readHomeInviteLink,
  roleMay,
} from '../src/v2/index.js';

const homeBoxCalls = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].answeredBy === 'home_box');

describe('people and roles', () => {
  it('ranks owner over admin over member', () => {
    expect(roleMay('owner', 'admin')).toBe(true);
    expect(roleMay('admin', 'member')).toBe(true);
    expect(roleMay('admin', 'owner')).toBe(false);
    expect(roleMay('member', 'admin')).toBe(false);
  });

  it('gives every Home box call a least role, and none to a Whombat’s own', () => {
    for (const name of HOME_CALL_NAMES) {
      const spec = HOME_CALLS[name];
      expect(spec.need === null, name).toBe(spec.answeredBy === 'whombat');
      if (spec.answeredBy === 'home_box') expect(spec.whombatOwner, name).toBe(false);
    }
  });

  it('lets anyone signed in to a Whombat find Home boxes and carry tunnels, and only its owner change its links', () => {
    const open = HOME_CALL_NAMES.filter(
      (n) => HOME_CALLS[n].answeredBy === 'whombat' && !HOME_CALLS[n].whombatOwner,
    );
    expect(open.sort()).toEqual(['join.find', 'tunnel.close', 'tunnel.open', 'tunnel.send']);
  });

  it('keeps people, invites, joins, jobs, recovery, the Home box’s own Link, remote help, the builder, sharing, the move’s compatibility, channels, local push setup, groups and their actions, camera grants, workflow changes, equipment review, alarm setup, online accounts, confirming maintenance jobs and the assistant on the box to the owner', () => {
    const ownerOnly = homeBoxCalls.filter((n) => HOME_CALLS[n].need === 'owner').sort();
    expect(ownerOnly).toEqual(
      [
        'access.automation.set',
        'access.rights',
        'access.rights.set',
        'access.setup',
        'access.setup.remove',
        'access.setup.save',
        'access.setup.test',
        'alarm.checks',
        'alarm.evidence',
        'alarm.live',
        'alarm.operation',
        'alarm.sensors',
        'alarm.setup',
        'alarm.setup.preview',
        'alarm.setup.save',
        'assistant.host',
        'backup.list',
        'backup.recovery.check',
        'backup.restore',
        'backup.verification',
        'builder.learning.set',
        'builder.signin.cancel',
        'builder.signin.start',
        'builder.signin.status',
        'builder.signin.submit',
        'builder.signout',
        'cameras.access',
        'cameras.access.revoke',
        'cameras.access.set',
        'connections.setup',
        'connectors.share.preview',
        'connectors.share.send',
        'devices.channels',
        'devices.guide',
        'devices.replace',
        'energy.plan.use',
        'energy.setup.test',
        'equipment.review',
        'events.setup',
        'groups',
        'groups.actions',
        'health.doctor',
        'invites',
        'invites.cancel',
        'invites.make',
        'joins',
        'joins.approve',
        'joins.refuse',
        'migration.clearImport',
        'migration.compatibility',
        'migration.control',
        'migration.maintenance.confirm',
        'online',
        'online.set',
        'online.signIn',
        'ownLink',
        'ownLink.set',
        'pause',
        'pause.set',
        'people.jobs',
        'people.remove',
        'people.role',
        'people.ways.remove',
        'push.setup',
        'recovery.written',
        'remoteHelp',
        'remoteHelp.confirmBegin',
        'remoteHelp.start',
        'remoteHelp.stop',
        'remoteHelp.transcript',
        'remoteHelp.visits',
        'rules.prevent',
        'rules.prevention',
        'rules.suggestions',
        'rules.suggestions.set',
        'updates.channel.set',
        'updates.internet',
        'updates.internet.set',
        'updates.rehearsal',
        'voice.set',
        'weather.setup',
        'workflows.candidates',
        'workflows.grants',
        'workflows.payments',
        'workflows.setup',
      ].sort(),
    );
    for (const name of ownerOnly) {
      expect(askerRefusal(name, { who: 'person', role: 'admin' })).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(name, { who: 'person', role: 'owner' })).toBeNull();
    }
  });

  it('lets members read the home and look after themselves, and admins set it up', () => {
    for (const name of ['overview', 'room', 'compare', 'me', 'me.passkey.add', 'me.leave', 'people'] as const)
      expect(askerRefusal(name, { who: 'person', role: 'member' }), name).toBeNull();
    for (const name of ['sources.set', 'import.commit', 'compare.homeIsRight', 'settings'] as const) {
      expect(askerRefusal(name, { who: 'person', role: 'member' })).toEqual({
        code: 'not_allowed',
        need: 'admin',
      });
      expect(askerRefusal(name, { who: 'person', role: 'admin' })).toBeNull();
    }
  });

  it('lets a Whombat’s screen only read and control widgets, apply scenes, switch lights off and list cameras and media players, and only with the screens job', () => {
    const screenCalls: HomeCallName[] = [
      'widget',
      'control',
      'scenes.apply',
      'lights.off',
      'cameras',
      'media',
    ];
    for (const name of screenCalls) {
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens'] })).toBeNull();
      expect(askerRefusal(name, { who: 'screen', jobs: [] })).toEqual({ code: 'job_off', job: 'screens' });
    }
    for (const name of homeBoxCalls.filter((n) => !screenCalls.includes(n)))
      expect(askerRefusal(name, { who: 'screen', jobs: LINK_JOBS })?.code, name).toBe('not_allowed');
  });

  it('lets a Whombat’s assistant only read the home and draft rules and scenes, as its person, with the agents job', () => {
    const agents = homeBoxCalls.filter((n) => HOME_CALLS[n].agents);
    const drafts: HomeCallName[] = ['rules.draft', 'scenes.draft'];
    for (const name of agents) {
      if (drafts.includes(name)) {
        // A draft runs nothing; a person confirms it.
        expect(HOME_CALLS[name].changes, name).toBe('home_records');
        expect(HOME_CALLS[name].need, name).toBe('admin');
        expect(askerRefusal(name, { who: 'agent', role: 'member', jobs: ['agents'] })?.code).toBe(
          'not_allowed',
        );
        expect(askerRefusal(name, { who: 'agent', role: 'admin', jobs: ['agents'] })).toBeNull();
      } else {
        expect(HOME_CALLS[name].changes, name).toBe('nothing');
        expect(HOME_CALLS[name].need, name).toBe('member');
        expect(askerRefusal(name, { who: 'agent', role: 'member', jobs: ['agents'] })).toBeNull();
      }
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: [] })).toEqual({
        code: 'job_off',
        job: 'agents',
      });
    }
    expect(agents.filter((n) => drafts.includes(n)).sort()).toEqual([...drafts].sort());
    for (const name of [
      'me',
      'people',
      'joins.approve',
      'sources.set',
      'settings',
      'control',
      'rules.save',
      'rules.switch',
      'rules.delete',
      'scenes.save',
      'scenes.delete',
      'scenes.apply',
    ] as HomeCallName[])
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: LINK_JOBS })?.code, name).toBe(
        'not_allowed',
      );
  });

  it('never asks the Home box a Whombat’s own call', () => {
    expect(askerRefusal('tunnel.open', { who: 'person', role: 'owner' })).toEqual({
      code: 'unknown_call',
      call: 'tunnel.open',
    });
  });
});

describe('nobody sees another person’s Whombats', () => {
  it('shows another person’s ways in by kind and date only', () => {
    // `via` is the id of their passkey that let a device in, never its name or key.
    expect(Object.keys(OtherWayIn.shape).sort()).toEqual(['jobs', 'kind', 'lastSeen', 'since', 'via', 'way']);
    const row = PersonRow.parse({
      ...CALL_EXAMPLES.people.output.people[1],
      ways: [
        {
          ...CALL_EXAMPLES.people.output.people[1]?.ways[0],
          name: 'Office Whombat',
          key: KEYS.teoHomeWhombat,
        },
      ],
    });
    expect(JSON.stringify(row)).not.toContain(KEYS.teoHomeWhombat);
    expect(JSON.stringify(row)).not.toContain('Office Whombat');
  });

  it('gives the owner’s People page no key of anyone else’s, and a member no ways at all', () => {
    const people = JSON.stringify(CALL_EXAMPLES.people.output);
    for (const key of [KEYS.teoHomeWhombat, KEYS.teoOfficeWhombat, KEYS.inesPhone, KEYS.teoBrowser])
      expect(people).not.toContain(key);
    expect(PersonRow.parse({ ...CALL_EXAMPLES.people.output.people[0], ways: null }).ways).toBeNull();
  });

  it('tells a Whombat only about its own person’s link', () => {
    const welcome = LINK_EXAMPLES.find((f) => f.t === 'welcome');
    expect(welcome).toMatchObject({ link: { person: PEOPLE.teo.person } });
    expect(JSON.stringify(welcome)).not.toContain(PEOPLE.mara.person);
  });
});

describe('link jobs', () => {
  it('has the four jobs the owner may allow, all on for the owner’s first Whombat', () => {
    expect([...LINK_JOBS].sort()).toEqual(['agents', 'backups', 'screens', 'updates']);
    expect(CLAIM_JOBS).toEqual(LINK_JOBS);
  });

  it('lets the Home box ask a link only what its jobs allow, and the time on any link', () => {
    expect(boxAskAllowed('time', [])).toBe(true);
    // Telling the link's person that someone waits for their yes needs no job: it is for the owner's own Whombat.
    expect(boxAskAllowed('notify', [])).toBe(true);
    for (const ask of Object.keys(BOX_ASKS) as (keyof typeof BOX_ASKS)[]) {
      const job = BOX_ASKS[ask].job;
      if (job === null) continue;
      expect(boxAskAllowed(ask, []), ask).toBe(false);
      expect(boxAskAllowed(ask, [job]), ask).toBe(true);
    }
  });
});

describe('Home Assistant', () => {
  it('is read by the Home box itself: no link reads it, carries its summary or holds its token', () => {
    expect(Object.keys(BOX_ASKS).filter((ask) => ask.startsWith('ha.'))).toEqual([]);
    const ask = LINK_EXAMPLES.find((f) => f.t === 'ask');
    const attached = { kind: 'home_assistant_summary', bytes: 3, sha256: 'a'.repeat(64) };
    expect(LinkFrame.parse({ ...ask, attached })).not.toHaveProperty('attached');
    for (const name of ['homeAssistant', 'homeAssistant.set', 'import.preview'] as const) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].need, name).toBe('admin');
    }
    const shown = JSON.stringify(CALL_EXAMPLES['homeAssistant.set'].output);
    expect(shown).not.toContain(CALL_EXAMPLES['homeAssistant.set'].input.connection.token);
  });

  it('brings in from the Home box’s own connection, or a zip the admin’s app sends in its own session', () => {
    expect(HOME_CALLS['import.preview'].input.parse({})).toEqual({ from: { kind: 'home_assistant' } });
    const call = AppFrame.parse(APP_EXAMPLES.find((f) => f.t === 'call' && f.call === 'import.preview'));
    if (call.t !== 'call') throw new Error('not a call');
    const input = HOME_CALLS['import.preview'].input.parse(call.input);
    const chunks = APP_EXAMPLES.filter((f) => f.t === 'chunk' && f.id === call.id);
    expect(chunks.length).toBeGreaterThan(0);
    if (input.from.kind !== 'zip') throw new Error('not a zip');
    const bytes = chunks.reduce((n, f) => n + atob(f.t === 'chunk' ? f.data : '').length, 0);
    expect(bytes).toBe(input.from.bytes);
    expect(HOME_IMPORT_ZIP_MAX_BYTES).toBe(256 * 1024 * 1024);
  });
});

describe('invites, passkeys and tunnels', () => {
  it('writes an invite as a link whose secret stays after the #', () => {
    // The owner may invite themselves: it is how she adds her office Whombat from away.
    const forOwner = { ...CALL_EXAMPLES['invites.make'].input, person: PEOPLE.mara.person };
    expect(HOME_CALLS['invites.make'].input.safeParse(forOwner).success).toBe(true);
    const invite = CALL_EXAMPLES['invites.make'].output.link;
    const link = homeInviteLink(invite);
    expect(link.split('#')[0]).toBe('https://app.whombat.com/home/join');
    expect(readHomeInviteLink(link)).toEqual(invite);
    expect(readHomeInviteLink(` ${link.split('#')[1]} `)).toEqual(invite);
    expect(readHomeInviteLink('https://app.whombat.com/home/join#nothing')).toBeNull();
  });

  it('carries the Home box’s own address after the code, so the invite works from anywhere', () => {
    const invite = { ...CALL_EXAMPLES['invites.make'].output.link, host: 'linden.whombat.app' };
    const link = homeInviteLink(invite);
    expect(link.endsWith('.linden.whombat.app')).toBe(true);
    expect(readHomeInviteLink(link)).toEqual(invite);
    expect(readHomeInviteLink(link.replace('linden.whombat.app', 'Linden.Whombat.App'))).toEqual(invite);
    // An address that isn't a hostname makes the link no invite, never a half-read one.
    expect(readHomeInviteLink(`${link.split('.linden')[0]}.10.0.0.1`)).toBeNull();
    expect(HOME_CALLS.ownLink.output.parse(CALL_EXAMPLES.ownLink.output).host).toBe('linden.whombat.app');
  });

  it('takes passkeys from the relying parties Whombat’s own passkeys use', () => {
    expect([...HOME_PASSKEY_RP_IDS]).toEqual([...PERSONAL_PASSKEY_RP_IDS]);
  });

  it('binds a passkey to this Home box, this app’s key and this session', () => {
    const session = {
      homeBoxPeerId: HOME_BOX.key,
      appPeerId: KEYS.teoBrowser,
      nonce: 'EBESExQVFhcYGRobHB0eHw',
    };
    const challenge = homePasskeyChallenge(session);
    expect(new TextDecoder().decode(challenge)).toContain(KEYS.teoBrowser);
    expect(challenge).not.toEqual(homePasskeyChallenge({ ...session, appPeerId: KEYS.inesPhone }));
    expect(challenge).not.toEqual(homePasskeyChallenge({ ...session, nonce: 'AAAAAAAAAAAAAAAAAAAAAA' }));
  });

  it('keeps a whole sealed piece inside one link frame, one session request and one live message', () => {
    const data = Buffer.alloc(HOME_SEALED_PIECE_BYTES).toString('base64');
    expect(data).toHaveLength(Math.ceil(HOME_SEALED_PIECE_BYTES / 3) * 4);
    const tunnel = CALL_EXAMPLES['tunnel.open'].output.tunnel;
    const frame = { t: 'sealed', tunnel, seq: 0xffff_ffff, data };
    expect(LinkFrame.safeParse(frame).success).toBe(true);
    expect(homeJsonBytes(frame)).toBeLessThan(HOME_LINK_FRAME_MAX_BYTES);
    const call = {
      api: { major: 2, minor: 0 },
      lang: 'en',
      call: 'tunnel.send',
      input: { tunnel, seq: 0, data },
    };
    expect(homeJsonBytes(call)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    const event = {
      type: 'homeBox.message',
      api: call.api,
      message: { kind: 'sealed', tunnel, seq: 0, data },
    };
    expect(homeJsonBytes(event)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    expect(homeTunnelTopic(tunnel)).toBe(`homebox:${tunnel}`);
  });
});
