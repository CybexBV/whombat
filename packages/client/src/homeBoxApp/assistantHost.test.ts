/**
 * The assistant on the Home machine as the apps word it (Home API 2.47): only the owner sees it and approves only at
 * home; the buttons are the status's own offers in its order, worded by state; an install's approval carries the
 * disclosure shown and its internet use; a code is shown only for the approval sent and never longer than the contract
 * allows; the guides link only to the account site's pages, in English and Dutch.
 */
import {
  ASSISTANT_HOST_CODE_SECONDS,
  ASSISTANT_HOST_DISCLOSURE,
  type AssistantHostAuthorizeInput,
  type AssistantHostOutput,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  homeAssistantHostActions,
  homeAssistantHostApproval,
  homeAssistantHostAuthorizeInput,
  homeAssistantHostCode,
  homeAssistantHostConsoleSteps,
  homeAssistantHostGroups,
  homeAssistantHostLeft,
  homeAssistantHostLinks,
  homeAssistantHostMayMoveOff,
  homeAssistantHostMove,
  homeAssistantHostPlace,
  homeAssistantHostReadsAgain,
  homeAssistantHostSaidText,
  homeAssistantHostSetup,
  homeAssistantHostSpelled,
  homeAssistantHostView,
  homeAssistantHostWords,
} from './assistantHost';
import { fakeAssistantHostStatus } from './assistantHostFake';

const NOW = Date.parse('2026-12-19T10:00:00Z');
const V47 = { major: 2, minor: 47 };
const W = homeAssistantHostWords('en');
const NL = homeAssistantHostWords('nl');

describe('who sees it, and where', () => {
  it('shows nothing below 2.47 or to anyone but the owner, and approvals only on the home network', () => {
    expect(
      homeAssistantHostPlace({ version: { major: 2, minor: 46 }, role: 'owner', route: 'home_network' }),
    ).toBe('older');
    expect(homeAssistantHostPlace({ version: null, role: 'owner', route: 'home_network' })).toBe('older');
    expect(homeAssistantHostPlace({ version: V47, role: 'admin', route: 'home_network' })).toBe(
      'unavailable',
    );
    expect(homeAssistantHostPlace({ version: V47, role: 'member', route: 'home_network' })).toBe(
      'unavailable',
    );
    expect(homeAssistantHostPlace({ version: V47, role: null, route: 'home_network' })).toBe('unavailable');
    expect(homeAssistantHostPlace({ version: V47, role: 'owner', route: 'own_link' })).toBe('status');
    expect(homeAssistantHostPlace({ version: V47, role: 'owner', route: 'whombat' })).toBe('status');
    expect(homeAssistantHostPlace({ version: V47, role: 'owner', route: null })).toBe('status');
    expect(homeAssistantHostPlace({ version: V47, role: 'owner', route: 'home_network' })).toBe('approve');
  });
});

describe('the status as words', () => {
  it('offers exactly the steps the status offers, in its order, worded by state', () => {
    const at = (state: Parameters<typeof fakeAssistantHostStatus>[0]) =>
      homeAssistantHostActions(fakeAssistantHostStatus(state)).map((a) => [a.purpose, a.label, a.primary]);
    expect(at('available')).toEqual([['install', W.act.install, true]]);
    expect(at('running')).toEqual([
      ['stop', W.act.stop, false],
      ['disable', W.act.disable, false],
    ]);
    expect(at('stopped')).toEqual([
      ['start', W.act.start, true],
      ['disable', W.act.disable, false],
    ]);
    // A first setup that didn't finish is tried again or cleared, never kept off: there is nothing finished to keep.
    expect(at('failed')).toEqual([
      ['install', W.act.installAgain, true],
      ['discard', W.act.discard, false],
    ]);
    // Kept off: it starts again from the disk it has, without installing again.
    expect(at('disabled')).toEqual([['start', W.act.switchOn, true]]);
    expect(at('unknown')).toEqual([]);
    expect(at('unsupported')).toEqual([]);
    // Whatever a state offers is worded by that state, so a Home box that offers another step needs no new app.
    const installAfterOff = homeAssistantHostActions({ state: 'disabled', offers: ['install'] });
    expect(installAfterOff).toEqual([{ purpose: 'install', label: W.act.switchOn, primary: true }]);
  });

  it('directs the owner to support when Home cannot tell whether setup finished', () => {
    for (const locale of ['en', 'nl']) {
      const status = fakeAssistantHostStatus('attention');
      const view = homeAssistantHostView(status, { locale });
      expect(view.line).toMatch(/Whombat[ -]support/);
      expect(view.actions).toEqual([]);
      expect(view.installed).toBe(false);
      expect(homeAssistantHostAuthorizeInput(status, 'discard')).toBeNull();
      expect(homeAssistantHostAuthorizeInput(status, 'install')).toBeNull();
    }
  });

  it('says why the hardware can’t run it, why it failed, what it uses and how it downloads', () => {
    const o = { locale: 'en', now: new Date(NOW) };
    const unsupported = homeAssistantHostView(fakeAssistantHostStatus('unsupported'), o);
    expect(unsupported.reasons).toEqual([W.reasons.memory, W.reasons.storage]);
    expect(unsupported.internet).toBeNull();
    expect(unsupported.tone).toBe('mut');

    const failed = homeAssistantHostView(
      fakeAssistantHostStatus('failed', {
        failure: 'verification',
        downloads: { ownLink: false, direct: false },
      }),
      o,
    );
    expect(failed.failure).toBe(W.failure.verification);
    expect(failed.downloads).toBe('none');
    expect(failed.downloadsLine).toBe(W.downloads.none);
    expect(failed.installed).toBe(false);
    // Not even when its first start failed: an unfinished setup is never moved.
    expect(homeAssistantHostView(fakeAssistantHostStatus('failed', { failure: 'start' }), o).installed).toBe(
      false,
    );

    const available = homeAssistantHostView(
      fakeAssistantHostStatus('available', { downloads: { ownLink: false, direct: true } }),
      o,
    );
    expect(available.internet).toBe(W.internet.yes);
    expect(available.downloads).toBe('direct');
    expect(available.reported).toContain('Checked');

    expect(homeAssistantHostView(fakeAssistantHostStatus('unknown'), o).reported).toBeNull();
    expect(homeAssistantHostView(fakeAssistantHostStatus('running'), o).installed).toBe(true);
    expect(homeAssistantHostView(fakeAssistantHostStatus('disabled'), o).installed).toBe(true);
  });

  it('names a waiting approval’s step and end, never a code, and leaves out one that ended', () => {
    const o = { locale: 'en', now: new Date(NOW), timeZone: 'UTC' };
    const waiting = homeAssistantHostView(
      fakeAssistantHostStatus('running', { pending: { purpose: 'stop', expires: '2026-12-19T10:04:00Z' } }),
      o,
    );
    expect(waiting.pending?.purpose).toBe('stop');
    expect(waiting.pending?.text).toContain(W.steps.stop);
    expect(waiting.pending?.text).toContain('10:04');
    const ended = homeAssistantHostView(
      fakeAssistantHostStatus('running', { pending: { purpose: 'stop', expires: '2026-12-19T09:59:00Z' } }),
      o,
    );
    expect(ended.pending).toBeNull();
  });
});

describe('approving a step', () => {
  it('sends an install with the disclosure shown and the internet use read, and other steps without', () => {
    const available = fakeAssistantHostStatus('available', { internet: false });
    expect(homeAssistantHostAuthorizeInput(available, 'install')).toEqual({
      action: 'authorize',
      purpose: 'install',
      revision: available.revision,
      disclosure: ASSISTANT_HOST_DISCLOSURE,
      internet: false,
    });
    const running = fakeAssistantHostStatus('running');
    expect(homeAssistantHostAuthorizeInput(running, 'stop')).toEqual({
      action: 'authorize',
      purpose: 'stop',
      revision: running.revision,
    });
    expect(homeAssistantHostAuthorizeInput(running, 'start')).toBeNull();
    expect(homeAssistantHostAuthorizeInput(fakeAssistantHostStatus('unknown'), 'install')).toBeNull();
  });

  it('tells what an install means: its own space, Home untouched, internet, downloads, no provider included, USB', () => {
    const approval = homeAssistantHostApproval(fakeAssistantHostStatus('available'), 'install', {
      locale: 'en',
    });
    expect(approval.facts).toEqual([
      W.approve.install.own,
      W.approve.install.home,
      W.internet.yes,
      W.downloads.link,
      W.approve.install.provider,
    ]);
    const file = 'whombat-installer-v0.20.iso';
    expect(
      homeAssistantHostApproval({ ...fakeAssistantHostStatus('available'), installerFile: file }, 'install')
        .usb,
    ).toMatchObject({
      link: file,
      href: `https://downloads.whombat.com/${file}`,
    });
    expect(approval.usb?.href).toBe('https://whombat.com/download');
    expect(homeAssistantHostApproval(fakeAssistantHostStatus('running'), 'disable').usb).toBeNull();
  });

  it('clears an unfinished setup only after saying what it erases, what it never touches and that it can’t be undone', () => {
    const failed = fakeAssistantHostStatus('failed', { failure: 'storage' });
    expect(homeAssistantHostAuthorizeInput(failed, 'discard')).toEqual({
      action: 'authorize',
      purpose: 'discard',
      revision: failed.revision,
    });
    expect(homeAssistantHostAuthorizeInput(failed, 'disable')).toBeNull();
    for (const state of ['available', 'running', 'stopped', 'disabled'] as const)
      expect(homeAssistantHostAuthorizeInput(fakeAssistantHostStatus(state), 'discard')).toBeNull();

    const clear = homeAssistantHostApproval(failed, 'discard', { locale: 'en' });
    expect(clear.title).toBe(W.approve.title.discard);
    expect(clear.facts).toEqual([
      W.approve.discard.what,
      W.approve.discard.never,
      W.approve.discard.console,
      W.approve.discard.after,
      W.approve.discard.usb,
    ]);
    expect(clear.facts[0]).toContain('if one was made');
    expect(clear.final).toBe('This can’t be undone.');
    expect(clear.usb).toBeNull();
    const nl = homeAssistantHostApproval(failed, 'discard', { locale: 'nl' });
    expect(nl.final).toBe(NL.approve.discard.final);
    expect(nl.facts).toContain(NL.approve.discard.console);
    // No other step says it can't be undone.
    for (const purpose of ['install', 'start', 'stop', 'disable'] as const)
      expect(homeAssistantHostApproval(fakeAssistantHostStatus('running'), purpose).final).toBeNull();

    // Trying again says it clears only what the unfinished setup left; a first install says nothing of clearing.
    expect(homeAssistantHostApproval(failed, 'install', { locale: 'en' }).facts).toContain(
      W.approve.install.again,
    );
    expect(
      homeAssistantHostApproval(fakeAssistantHostStatus('available'), 'install', { locale: 'en' }).facts,
    ).not.toContain(W.approve.install.again);

    // At the machine: the console's own step, its Y before the code, and the USB stick out once it is done.
    const keys = homeAssistantHostConsoleSteps({ locale: 'en' }, 'discard');
    expect(keys.type).toContain('“Clear the unfinished installation”');
    expect(keys.type).toContain('press Y');
    expect(keys.after).toContain('USB stick');
    expect(homeAssistantHostConsoleSteps({ locale: 'nl' }, 'discard').type).toContain('op J');
    expect(homeAssistantHostConsoleSteps({ locale: 'en' }, 'install')).toEqual(
      homeAssistantHostConsoleSteps({ locale: 'en' }),
    );
    expect(homeAssistantHostConsoleSteps({ locale: 'en' }).type).toBe(W.code.type);

    const waiting = homeAssistantHostView(
      { ...failed, pending: { purpose: 'discard', expires: '2026-12-19T10:04:00Z' } },
      { locale: 'en', now: new Date(NOW), timeZone: 'UTC' },
    );
    expect(waiting.pending?.text).toContain(W.steps.discard);
    expect(homeAssistantHostMayMoveOff(failed, { backup: true, key: true })).toBe(false);
  });

  it('shows a code only for the approval sent, and never for longer than the contract allows', () => {
    const input: AssistantHostAuthorizeInput = {
      action: 'authorize',
      purpose: 'stop',
      revision: '9a8b7c6d5e4f30211203f4e5d6c7b8a9',
    };
    const ok: AssistantHostOutput = {
      status: 'authorized',
      purpose: 'stop',
      code: '073361',
      // A Home box whose clock runs a day ahead.
      expires: new Date(NOW + 86_400_000).toISOString(),
      attempts: 5,
      revision: input.revision,
    };
    const code = homeAssistantHostCode(input, ok, NOW);
    expect(code?.code).toBe('073361');
    expect(code?.expires).toBe(NOW + ASSISTANT_HOST_CODE_SECONDS * 1000);
    expect(homeAssistantHostCode(input, { ...ok, purpose: 'disable' }, NOW)).toBeNull();
    expect(
      homeAssistantHostCode(input, { ...ok, revision: 'c4d5e6f708192a3b4c5d6e7f8091a2b3' }, NOW),
    ).toBeNull();
    expect(
      homeAssistantHostCode(input, { ...ok, expires: new Date(NOW - 1000).toISOString() }, NOW),
    ).toBeNull();
    expect(
      homeAssistantHostCode(input, { status: 'refused', why: 'stale', revision: input.revision }, NOW),
    ).toBeNull();
  });

  it('shows the code grouped, spells it digit by digit and counts down', () => {
    expect(homeAssistantHostGroups('482915')).toBe('482 915');
    expect(homeAssistantHostSpelled('482915', { locale: 'en' })).toContain('4 8 2 9 1 5');
    expect(homeAssistantHostLeft(NOW + 272_000, NOW)).toBe('4:32');
    expect(homeAssistantHostLeft(NOW - 5, NOW)).toBe('0:00');
  });

  it('reads the status again only after what the owner did made it out of date', () => {
    expect(homeAssistantHostReadsAgain({ kind: 'refused', why: 'stale' })).toBe(true);
    expect(homeAssistantHostReadsAgain({ kind: 'refused', why: 'disclosure' })).toBe(true);
    expect(homeAssistantHostReadsAgain({ kind: 'refused', why: 'too_often' })).toBe(false);
    expect(homeAssistantHostReadsAgain({ kind: 'refused', why: 'route' })).toBe(false);
    expect(homeAssistantHostReadsAgain({ kind: 'lost' })).toBe(false);
    expect(homeAssistantHostReadsAgain({ kind: 'expired' })).toBe(false);
    expect(homeAssistantHostReadsAgain({ kind: 'hidden' })).toBe(true);
    expect(homeAssistantHostSaidText({ kind: 'refused', why: 'route' }, { locale: 'en' })).toEqual({
      alert: true,
      text: W.said.route,
    });
  });
});

describe('once it runs, and moving it later', () => {
  it('links to the account site’s own pages and nothing else', () => {
    expect(homeAssistantHostLinks(null)).toEqual({
      add: 'https://app.whombat.com/add',
      backups: 'https://app.whombat.com/settings?tab=backups',
      download: 'https://whombat.com/download',
      site: 'app.whombat.com',
    });
    for (const invalid of ['ftp://localhost', 'https://any@other.example', 'https://example.org/redirect'])
      expect(homeAssistantHostLinks(invalid).add).toBe('https://app.whombat.com/add');
    expect(homeAssistantHostLinks('http://192.0.2.4:5180').add).toBe('https://app.whombat.com/add');
    expect(homeAssistantHostLinks('http://localhost:5180').backups).toBe(
      'http://localhost:5180/settings?tab=backups',
    );
  });

  it('sets it up as any new Whombat, with no provider included, then picks it for the home', () => {
    const setup = homeAssistantHostSetup(homeAssistantHostLinks(null), { locale: 'en' });
    expect(setup.steps.map((s) => s.key)).toEqual(['screen', 'add', 'provider', 'yours', 'pick']);
    expect(setup.steps[0]?.text).toContain('Ctrl+Alt+F2');
    expect(setup.steps[1]?.text).toContain('app.whombat.com');
    expect(setup.steps[2]?.text).toBe(W.setup.provider);
  });

  it('keeps it off for the move only once the owner has a backup and a way back in', () => {
    const running = fakeAssistantHostStatus('running');
    expect(homeAssistantHostMayMoveOff(running, { backup: true, key: false })).toBe(false);
    expect(homeAssistantHostMayMoveOff(running, { backup: false, key: true })).toBe(false);
    expect(homeAssistantHostMayMoveOff(running, { backup: true, key: true })).toBe(true);
    expect(
      homeAssistantHostMayMoveOff(fakeAssistantHostStatus('disabled'), { backup: true, key: true }),
    ).toBe(false);
    const move = homeAssistantHostMove(homeAssistantHostLinks(null), { locale: 'en' });
    expect(move.backup.link.href).toBe('https://app.whombat.com/settings?tab=backups');
    expect(move.restore.link.href).toBe('https://app.whombat.com/add');
  });

  it('has every line in Dutch too', () => {
    expect(NL.title).not.toBe(W.title);
    expect(NL.code.console).toContain('Ctrl+Alt+F3');
    expect(NL.setup.provider).not.toBe(W.setup.provider);
    expect(NL.act.discard).not.toBe(W.act.discard);
    expect(NL.approve.discard.what).not.toBe(W.approve.discard.what);
    expect(homeAssistantHostSetup(homeAssistantHostLinks(null), { locale: 'nl' }).steps[1]?.text).toContain(
      'app.whombat.com',
    );
  });
});
