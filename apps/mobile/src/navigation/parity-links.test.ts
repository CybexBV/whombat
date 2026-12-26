/**
 * Links to the parity screens (mobile-parity.md MQ-01…MQ-06): the audit log opens on the phone at its event (a
 * receipt's `log` link, `/log?open=…`), Settings → Agent opens at its part (one-agent.md AP-4961); the linking config
 * names each screen's path. Members is gone (one person per Whombat, one-person-android.md AP-5730).
 */
import { describe, expect, it } from 'vitest';
import { appScreenUrlForPath, routeForLink, urlTarget } from './routes';

describe('the audit log on the phone (MQ-03)', () => {
  it('opens a receipt’s log link at its event, or with “Only …”', () => {
    expect(routeForLink({ type: 'log' }, null)).toEqual({ name: 'AuditLog', params: {} });
    expect(routeForLink({ type: 'log', eventId: 'evt_9f18', who: 'banjo' }, null)).toEqual({
      name: 'AuditLog',
      params: { who: 'banjo', open: 'evt_9f18' },
    });
  });

  it('opens the web’s /log in either form, its filters kept and anything odd dropped', () => {
    expect(appScreenUrlForPath('/log')).toBe('whombat://log');
    expect(appScreenUrlForPath('/burrow-hq/log?who=banjo&open=evt_9f18')).toBe(
      'whombat://log?who=banjo&open=evt_9f18',
    );
    expect(appScreenUrlForPath('/log?actor=agents&kind=code&evil=1')).toBe(
      'whombat://log?actor=agents&kind=code',
    );
    expect(appScreenUrlForPath('/log?who=%3Cscript%3E')).toBe('whombat://log');
    // An approval in the log is the approval's screen, as before.
    expect(appScreenUrlForPath('/log?approval=12')).toBe('whombat://approvals/12');
    expect(urlTarget('https://app.whombat.com/log?open=evt_1', ['https://app.whombat.com'])).toEqual({
      kind: 'app',
      url: 'whombat://log?open=evt_1',
      burrow: null,
      path: '/log?open=evt_1',
    });
  });

  it('opens a canvas on its read-only screen (MQ-05), in either path form', () => {
    expect(routeForLink({ type: 'canvas', slug: 'launch-plan' }, null)).toEqual({
      name: 'Canvas',
      params: { slug: 'launch-plan' },
    });
    expect(appScreenUrlForPath('/canvases/launch-plan')).toBe('whombat://canvases/launch-plan');
    expect(appScreenUrlForPath('/burrow-hq/canvases/launch%20plan')).toBe('whombat://canvases/launch%20plan');
    expect(appScreenUrlForPath('/canvases')).toBeNull();
  });

  it('opens Deploys on its own screen where the Whombat records them, Needs you for the rest of Work (AP-860, NYL-09)', () => {
    expect(routeForLink({ type: 'work', section: 'deploys' }, null)).toEqual({ name: 'Deploys', params: {} });
    expect(
      routeForLink({ type: 'work', section: 'deploys' }, null, '#releases', { deployments: true }),
    ).toEqual({
      name: 'Deploys',
      params: { back: '#releases' },
    });
    const inbox = { name: 'Tabs', params: { screen: 'NeedsYou' } };
    expect(routeForLink({ type: 'work', section: 'deploys' }, null, 'Back', { deployments: false })).toEqual(
      inbox,
    );
    expect(routeForLink({ type: 'work', section: 'needs_you' }, null)).toEqual(inbox);
    expect(routeForLink({ type: 'work' }, null)).toEqual(inbox);
  });

  it('opens Work’s old addresses and the web’s Inbox and Deploys pages, in either form (AP-860, AP-862)', () => {
    expect(appScreenUrlForPath('/work/deploys/')).toBe('whombat://deploys');
    expect(appScreenUrlForPath('/burrow-hq/work/deploys')).toBe('whombat://deploys');
    expect(appScreenUrlForPath('/work?burrow=side-quest')).toBe('whombat://inbox');
    expect(appScreenUrlForPath('/burrow-hq/work')).toBe('whombat://inbox');
    // `c` and `agents` are no screens' any more (OA-04, OA-09): a burrow of that name, and its Work the inbox.
    expect(appScreenUrlForPath('/c/work')).toBe('whombat://inbox');
    expect(appScreenUrlForPath('/agents/work')).toBe('whombat://inbox');
    expect(appScreenUrlForPath('/inbox?filter=needs_you')).toBe('whombat://inbox');
    expect(appScreenUrlForPath('/burrow-hq/inbox')).toBe('whombat://inbox');
    expect(appScreenUrlForPath('/deploys')).toBe('whombat://deploys');
  });
});

describe('Settings → Agent (MQ-01, MQ-02; one-agent.md AP-4961)', () => {
  it('opens Settings → Agent at its part, from the agent’s link and the web’s tab', () => {
    expect(routeForLink({ type: 'agent' }, null)).toEqual({ name: 'SettingsAgent', params: {} });
    // Its old parts open where they went: schedules in Automations, notes in Memory.
    expect(appScreenUrlForPath('/settings?tab=agent&part=schedules')).toBe('whombat://automations');
    expect(appScreenUrlForPath('/burrow-hq/settings/agent?part=notes')).toBe(
      'whombat://settings/agent?part=memory',
    );
    // The agents' pages are gone (OA-09): no screen of theirs.
    expect(appScreenUrlForPath('/agents/banjo/settings?tab=spend')).toBeNull();
    expect(appScreenUrlForPath('/agents/banjo')).toBeNull();
  });
});

describe('Open to the internet (internet-exposure.md)', () => {
  it('opens /internet, where a new opening’s line leads, on its own screen in either form', () => {
    expect(appScreenUrlForPath('/internet')).toBe('whombat://internet');
    expect(appScreenUrlForPath('/burrow-hq/internet')).toBe('whombat://internet');
  });
});

describe('Security (security-watch.md)', () => {
  it('opens /security on its own screen in either form, apart from Settings’ Security', () => {
    expect(appScreenUrlForPath('/security')).toBe('whombat://security');
    expect(appScreenUrlForPath('/burrow-hq/security')).toBe('whombat://security');
    expect(appScreenUrlForPath('/settings/security')).not.toBe('whombat://security');
  });
});

describe('Servers and Connections as places (servers-connections-places.md)', () => {
  it('opens Infrastructure directly and from a Whombat’s address', () => {
    expect(appScreenUrlForPath('/infrastructure')).toBe('whombat://infrastructure');
    expect(appScreenUrlForPath('/burrow-hq/infrastructure/')).toBe('whombat://infrastructure');
    expect(appScreenUrlForPath('/infrastructure?tab=problems')).toBe('whombat://infrastructure?tab=problems');
    expect(appScreenUrlForPath('/infrastructure?tab=risks')).toBe('whombat://infrastructure?tab=risks');
    expect(appScreenUrlForPath('/infrastructure?tab=unknown')).toBe('whombat://infrastructure');
    expect(appScreenUrlForPath('/infrastructure?node=server%3Apve-02&ask=1')).toBe(
      'whombat://infrastructure?node=server%3Apve-02',
    );
    expect(appScreenUrlForPath('/settings/infrastructure')).not.toBe('whombat://infrastructure');
  });

  it('opens /servers and /connected on their list screens, in either form', () => {
    expect(appScreenUrlForPath('/servers')).toBe('whombat://servers');
    expect(appScreenUrlForPath('/connected')).toBe('whombat://connected');
    expect(appScreenUrlForPath('/connected/')).toBe('whombat://connected');
    expect(appScreenUrlForPath('/burrow-hq/servers')).toBe('whombat://servers');
  });
});
