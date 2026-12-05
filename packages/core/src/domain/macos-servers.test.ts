/**
 * Macs as servers (Whombat macos-servers.md): the platform and OS family, a Mac's own facts on its
 * page, `hosts.screen`'s body and answer, the four hints that start off, and the Mac words of a failed install.
 */
import { describe, expect, it } from 'vitest';
import { hostCheckStartsOn, hostHintCheck } from './host-watch.js';
import { hostInstallErrorText } from './hosts-enroll.js';
import { HOST_MACOS_MIN_MAJOR, HostMacosDetail } from './hosts-platforms.js';
import {
  HOST_SCREEN_LIMITS,
  HOST_SCREEN_READ_OPS,
  HostScreenBody,
  HostScreenLookQuery,
  hostScreenProblemText,
  screenMessageText,
} from './hosts-screen.js';

const mac = (over: Record<string, unknown> = {}) => ({
  version: '27.2.1',
  build: '26B131',
  model: 'Mac14,14',
  modelName: 'Mac Studio',
  chip: 'Apple M2 Ultra',
  sip: true,
  filevault: false,
  autoLogin: 'john',
  consoleUser: 'john',
  screen: { sharing: true, account: 'john', signIn: 'ok', signInAt: null, locked: false, w: 3840, h: 2160 },
  helper: { installed: true, version: '1.0.0', running: true, ax: true, user: 'john' },
  ...over,
});

describe('a Mac’s page', () => {
  it('parses its facts, and takes unknowns as null: no account, the login window, a helper that isn’t running', () => {
    expect(HostMacosDetail.parse(mac()).helper.ax).toBe(true);
    const d = HostMacosDetail.parse(
      mac({
        consoleUser: null,
        autoLogin: null,
        screen: {
          sharing: false,
          account: null,
          signIn: null,
          signInAt: null,
          locked: null,
          w: null,
          h: null,
        },
        helper: { installed: false, version: null, running: false, ax: null, user: null },
      }),
    );
    expect(d.screen.account).toBeNull();
  });
});

describe('hosts.screen', () => {
  it('reads only the status: a look and the UI lists show the whole desktop', () => {
    expect(HOST_SCREEN_READ_OPS).toEqual(['status']);
  });

  it('keeps to the hosts service’s limits', () => {
    const ok = (b: Record<string, unknown>) => HostScreenBody.safeParse(b).success;
    // The hosts service refuses past these too, so they must stay the same on both sides.
    expect(HOST_SCREEN_LIMITS).toMatchObject({ text: 10_000, keys: 500, path: 8, scroll: 50, width: 8192 });
    const long = (n: number) => 'a'.repeat(n);
    expect(ok({ op: 'type', text: long(2000) })).toBe(true);
    expect(ok({ op: 'type', text: long(2001) })).toBe(false);
    expect(ok({ op: 'keys', keys: long(HOST_SCREEN_LIMITS.keys + 1) })).toBe(false);
    expect(ok({ op: 'ui.menu', path: Array(HOST_SCREEN_LIMITS.path + 1).fill('File') })).toBe(false);
    expect(ok({ op: 'click', x: -1, y: 0 })).toBe(false);
    expect(ok({ op: 'scroll', dy: HOST_SCREEN_LIMITS.scroll + 1 })).toBe(false);
    expect(ok({ op: 'look', maxW: HOST_SCREEN_LIMITS.width + 1 })).toBe(false);
    // A look's size comes as a query string.
    expect(HostScreenLookQuery.parse({ maxW: '1280', format: 'jpeg' })).toEqual({
      maxW: 1280,
      format: 'jpeg',
    });
    expect(HostScreenLookQuery.safeParse({ maxW: '8193' }).success).toBe(false);
  });

  it('takes the Mac’s user and password up to 63 bytes each, as Apple’s sign-in does', () => {
    const set = (user: string, password: string) =>
      HostScreenBody.safeParse({ op: 'account.set', account: { user, password } }).success;
    expect(set('a'.repeat(63), 'p'.repeat(63))).toBe(true);
    expect(set('a'.repeat(64), 'p')).toBe(false);
    expect(set('john', 'p'.repeat(64))).toBe(false);
    // Bytes, not characters: 32 × “é” is 64 bytes.
    expect(set('john', 'é'.repeat(31))).toBe(true);
    expect(set('john', 'é'.repeat(32))).toBe(false);
  });

  it('asks each op for what it needs', () => {
    expect(HostScreenBody.safeParse({ op: 'click', x: 10, y: 20 }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'click', x: 10 }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'drag', x: 1, y: 2, toX: 3, toY: 4 }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'scroll', dx: 3 }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'scroll' }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'keys', keys: 'cmd+q' }).success).toBe(true);
    // The Mac types its own password into a macOS prompt: the body never carries one.
    expect(HostScreenBody.safeParse({ op: 'password' }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'password', text: 'x' }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'ui.press', name: 'Allow', role: 'button' }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'ui.press' }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'ui.menu', path: ['File', 'Save…'] }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'ui.open', target: 'accessibility' }).success).toBe(true);
  });

  it('takes the account only with account.set, and nothing it doesn’t know', () => {
    const account = { user: 'john', password: 'p' };
    expect(HostScreenBody.safeParse({ op: 'account.set', account }).success).toBe(true);
    expect(HostScreenBody.safeParse({ op: 'account.set' }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'unlock', account }).success).toBe(false);
    expect(HostScreenBody.safeParse({ op: 'status', password: 'p' }).success).toBe(false);
  });

  it('words every reason with the Mac’s name, the close names of not_found too', () => {
    expect(hostScreenProblemText('no_screen', 'Studio')).toContain('Studio');
    expect(hostScreenProblemText('not_found', 'Studio', 'Close: Allow, Always Allow.')).toContain(
      'Always Allow',
    );
    // An account that isn't an administrator: the person switches Whombat Helper on themselves.
    const notAdmin = hostScreenProblemText('not_admin', 'Studio');
    expect(notAdmin).toContain('administrator');
    expect(notAdmin).toContain('Accessibility');
  });

  it('passes the Mac’s own reason for a step that failed, plain and bounded', () => {
    expect(hostScreenProblemText('failed', 'Studio')).toContain('Studio');
    const said = hostScreenProblemText(
      'failed',
      'Studio',
      "  The Mac's screen is still locked\nafter typing the password twice.  ",
    );
    expect(said).toContain('still locked');
    expect(said).not.toMatch(/\n|^\s|\s$/);
    expect(said).toContain('Mac’s');
    expect(hostScreenProblemText('failed', 'Studio', '   ')).toContain('Studio');
    const long = screenMessageText(`The field isn't a password field. ${'And more words. '.repeat(40)}`);
    expect(long?.length).toBeLessThanOrEqual(300);
    expect(long?.endsWith('…')).toBe(true);
    expect(screenMessageText('\u0007')).toBeNull();
  });
});

describe('what Whombat watches on a Mac', () => {
  it('starts the Mac’s screen hints off and the agent-folder hint on', () => {
    expect(hostHintCheck('macos.agent_folder').startsOn).toBe(true);
    for (const kind of [
      'macos.helper_off',
      'macos.helper_no_access',
      'macos.screen_sign_in',
      'macos.screen_sharing_off',
    ]) {
      expect(hostHintCheck(kind).startsOn, kind).toBe(false);
      expect(hostCheckStartsOn(`host.hint.${kind}`), kind).toBe(false);
    }
  });
});

describe('Sign in once on a Mac', () => {
  it('says which macOS it needs and which the Mac has', () => {
    const old = hostInstallErrorText('unsupported', { address: '10.100.0.9', mac: { version: '12.7.6' } });
    expect(old).toContain(`macOS ${HOST_MACOS_MIN_MAJOR}`);
    expect(old).toContain('12.7.6');
    expect(hostInstallErrorText('unsupported', { address: '10.100.0.9' })).toContain('Linux');
    expect(hostInstallErrorText('sudo_refused', { address: '10.100.0.9', mac: { version: null } })).toContain(
      'administrator',
    );
  });
});
