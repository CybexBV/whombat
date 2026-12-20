import { catalogEntry } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { ApiError, InvalidRequestError } from '../http/errors';
import {
  askToConnect,
  connectableEntry,
  connectButtonText,
  connectionPicker,
  connectionState,
  connectionStateKind,
  connectProblem,
  httpWarning,
  SESSION_CHECK_FAILED,
  sessionSecret,
  signInChoices,
  signsInForSession,
  switchText,
  usedByAgents,
  usedByAutomations,
  usedByGateway,
  visibleFields,
} from './form';

const entry = (id: string) => {
  const e = catalogEntry(id);
  if (!e) throw new Error(id);
  return e;
};

const apiError = (status: number, code: string, details: unknown, message = '', fields = {}) =>
  new ApiError(status, code as never, message, {}, 'connections.create', fields, details);

describe('the connect form (CX-71, AP-756)', () => {
  it('numbers token sign-ins among themselves for `method`', () => {
    const choices = signInChoices(entry('custom_mcp'));
    expect(choices.map((c) => [c.kind, c.tokenIndex])).toEqual([
      ['none', null],
      ['token', 0],
      ['token', 1],
      ['mcp_oauth', null],
    ]);
    expect(connectButtonText(entry('custom_mcp'), choices[3] as never)).toBe('Continue to MCP server');
    expect(connectButtonText(entry('custom_mcp'), choices[0] as never)).toBe('Connect');
    const once = signInChoices(entry('proxmox'))[0];
    expect(connectButtonText(entry('proxmox'), once as never)).toBe('Sign in and connect');
  });

  it('shows the fields of the chosen sign-in: no service-picked field, a username only for basic auth', () => {
    const nextcloud = entry('nextcloud');
    const choices = signInChoices(nextcloud);
    const login = choices.find((c) => c.kind === 'nextcloud_login');
    const token = choices.find((c) => c.kind === 'token');
    expect(visibleFields(nextcloud, login as never).map((f) => f.id)).toEqual(['url', 'fingerprint']);
    expect(visibleFields(nextcloud, token as never).map((f) => f.id)).toEqual([
      'url',
      'username',
      'fingerprint',
    ]);
    const api = entry('custom_api');
    const [bearer, , basic] = signInChoices(api);
    expect(visibleFields(api, bearer as never).map((f) => f.id)).toEqual([
      'url',
      'description',
      'fingerprint',
    ]);
    expect(visibleFields(api, basic as never).map((f) => f.id)).toEqual([
      'url',
      'username',
      'description',
      'fingerprint',
    ]);
    const moneybird = entry('moneybird');
    expect(visibleFields(moneybird, signInChoices(moneybird)[0] as never).map((f) => f.id)).toEqual([]);
  });

  it('asks only the fields that fit what is chosen so far (Website or address)', () => {
    const uptime = entry('uptime');
    const none = signInChoices(uptime)[0] as never;
    const ids = (values: Record<string, string>) => visibleFields(uptime, none, values).map((f) => f.id);
    // The kind's default (a website) counts while nothing is picked; where it runs from is asked when connecting.
    expect(ids({})).toEqual(['kind', 'address', 'keyword', 'every']);
    expect(ids({ kind: 'tcp' })).toEqual(['kind', 'address', 'every']);
    expect(ids({ kind: 'heartbeat' })).toEqual(['kind', 'every', 'late']);
    // Without the values, every field as before.
    expect(visibleFields(uptime, none).map((f) => f.id)).toContain('late');
  });

  it('warns about a plain-http address', () => {
    expect(httpWarning({ url: 'http://192.168.1.5:8123' })).toContain('the token crosses');
    expect(httpWarning({ url: 'http://192.168.1.5:8123' }, 'password')).toContain('your password');
    const pihole = catalogEntry('pihole')?.signIn[0];
    expect(httpWarning({ url: 'http://pi.hole' }, 'token', pihole)).toContain('the app password crosses');
    // Plex's own page is https at plex.tv: only the token it gives crosses this address (AP-3902).
    const plex = catalogEntry('plex')?.signIn[0];
    expect(httpWarning({ url: 'http://plex.lan:32400' }, 'service_login', plex, 'plex')).toContain(
      'the token crosses',
    );
    expect(httpWarning({ url: 'https://home.example' })).toBeNull();
    expect(httpWarning({})).toBeNull();
  });
});

describe('refusals in a sentence with the fix (CX-41, CT-269)', () => {
  it('turns an unlisted home-network address into the sentence and Add this network', () => {
    const p = connectProblem(
      apiError(403, 'not_allowed', {
        code: 'destination_refused',
        cidr: '192.168.1.0/24',
        port: 8123,
      }),
    );
    expect(p.message).toContain('192.168.1.0/24 port 8123');
    expect(p.network).toEqual({ cidr: '192.168.1.0/24', port: 8123 });
    // A public address refused for another reason belongs under Address.
    expect(
      connectProblem(
        apiError(403, 'not_allowed', { code: 'destination_refused', problem: 'https_only' }, 'Use https.'),
      ).fields,
    ).toEqual({ url: 'Use https.' });
  });

  it('asks which administration when the token reaches several', () => {
    const p = connectProblem(
      apiError(409, 'conflict', {
        code: 'field_choice_needed',
        field: 'administration',
        options: [{ value: '1', label: 'Burrow HQ B.V.' }],
      }),
    );
    expect(p.choice).toEqual({ field: 'administration', options: [{ value: '1', label: 'Burrow HQ B.V.' }] });
    expect(p.message).toBe('Choose one to go on.');
  });

  it('keeps the server’s words when a session’s password is refused, and never names a token (NS-04, AP-3805)', () => {
    const npm = entry('nginx_proxy_manager');
    const method = npm.signIn[0];
    if (!method) throw new Error('no sign-in');
    expect(signsInForSession(method)).toBe(true);
    expect(signsInForSession(entry('homeassistant').signIn[0] ?? method)).toBe(false);
    const words = 'Nginx Proxy Manager refused the password. Check it and try again.';
    const refused = apiError(409, 'conflict', { code: 'check_failed', status: 401 }, words);
    expect(connectProblem(refused, undefined, method).message).toBe(words);
    // The same answer to a token keeps saying the token; without a sentence, the usual one.
    expect(connectProblem(refused).message).toContain('didn’t accept that token');
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'check_failed', status: 200 }), undefined, method)
        .message,
    ).toBe(SESSION_CHECK_FAILED);
  });

  it('says a refused token plainly, puts field problems under their fields, and falls back calmly', () => {
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'check_failed', status: 401 })).message,
    ).toContain('didn’t accept that token');
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'limit_reached', limit: 'shared' })).message,
    ).toContain('Remove one');
    expect(
      connectProblem(
        apiError(400, 'validation_failed', undefined, 'Invalid', { 'fields.url': ['Not a URL.'] }),
      ).fields,
    ).toEqual({ url: 'Not a URL.' });
    // The server keys a Custom header shape's problem `auth` (Whombat CX-D07): it belongs under the header name.
    expect(
      connectProblem(
        apiError(400, 'validation_failed', undefined, 'Invalid', {
          auth: ['That header can’t carry a token.'],
        }),
      ).fields,
    ).toEqual({ authName: 'That header can’t carry a token.' });
    expect(
      connectProblem(new InvalidRequestError('connections.create', 'body', { secret: ['Too long.'] })).fields,
    ).toEqual({ secret: 'Too long.' });
    expect(connectProblem(new Error('boom')).message).toContain('Try again');
  });

  it('asks for a second factor’s code, and says what a refused sign in once means (CT-314)', () => {
    // The server's own words are kept; without them, the usual ask.
    const asks = 'Enter the code UniFi just emailed you.';
    const code = connectProblem(apiError(409, 'conflict', { code: 'second_factor_needed' }, asks));
    expect(code.secondFactor).toBe(asks);
    expect(code.message).toBeNull();
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'second_factor_needed' })).secondFactor,
    ).toContain('authenticator');
    const refused = 'Wrong username, password or realm.';
    const wrong = connectProblem(
      apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'password' }, refused),
    );
    expect([wrong.message, wrong.switchTo]).toEqual([refused, null]);
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'code' })).fields.code,
    ).toContain('newest');
    const nextcloud = connectProblem(
      apiError(409, 'conflict', {
        code: 'sign_in_refused',
        reason: 'second_factor',
        method: 'nextcloud_login',
      }),
    );
    expect(nextcloud.switchTo).toBe('nextcloud_login');
    expect(switchText('nextcloud_login', entry('nextcloud'))).toBe('Sign in with Nextcloud instead');
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'single_sign_on' }))
        .switchTo,
    ).toBe('token');
    expect(switchText('token', entry('proxmox'))).toBe('Make a token by hand instead');
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'locked' })).message,
    ).toContain('Wait a few minutes');
  });

  it('keeps the challenge a code belongs to, from the ask and from a refused code (CT-731, SG-06)', () => {
    const asked = connectProblem(
      apiError(409, 'conflict', { code: 'second_factor_needed', challenge: 'sealed-1' }, 'Enter the code.'),
    );
    expect(asked.challenge).toBe('sealed-1');
    const wrong = connectProblem(
      apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'code', challenge: 'sealed-2' }, 'Wrong.'),
    );
    expect(wrong.challenge).toBe('sealed-2');
    expect(wrong.fields.code).toBe('Wrong.');
    expect(connectProblem(apiError(409, 'conflict', { code: 'second_factor_needed' })).challenge).toBeNull();
    // Another refusal never carries one.
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'sign_in_refused', reason: 'password' })).challenge,
    ).toBeNull();
  });

  it('names the service’s own page on its button and as the way out (SG-05, AP-3901)', () => {
    const plex = entry('plex');
    const [service, token] = signInChoices(plex);
    if (service?.kind !== 'service_login' || !token) throw new Error('plex sign-ins');
    expect(connectButtonText(plex, service)).toBe(service.label);
    expect(service.label).toBe('Sign in with Plex');
    expect(connectButtonText(plex, token)).toBe('Connect');
    expect(switchText('service_login', plex)).toBe('Sign in with Plex instead');
    expect(
      connectProblem(
        apiError(409, 'conflict', {
          code: 'sign_in_refused',
          reason: 'second_factor',
          method: 'service_login',
        }),
      ).switchTo,
    ).toBe('service_login');
  });

  it('offers the fingerprint a self-signed home-network server presents (CT-313)', () => {
    const fingerprint = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, '0').slice(-2))
      .join(':')
      .toUpperCase();
    const words = `Its certificate can’t be verified. It presents ${fingerprint}.`;
    const p = connectProblem(
      apiError(409, 'conflict', { code: 'check_failed', certificateSha256: fingerprint }, words),
    );
    expect(p.certificate).toBe(fingerprint);
    expect(p.message).toBe(words);
    expect(
      connectProblem(apiError(409, 'conflict', { code: 'check_failed', status: 500 })).certificate,
    ).toBeNull();
  });
});

describe('a connection’s state', () => {
  const base = { catalogId: 'homeassistant', status: 'active', signIn: 'token', reauthReason: null } as const;

  it('decides from the status, whatever the language, and says it', () => {
    expect(connectionStateKind(base)).toBe('active');
    expect(connectionStateKind({ ...base, status: 'needs_reauth' })).toBe('needs_reauth');
    expect(connectionStateKind({ ...base, status: 'error' })).toBe('error');
    // A refused token of a connection only automations use, or a refused session password, wants a new one.
    expect(connectionStateKind({ ...base, catalogId: 'tracker', status: 'needs_reauth' })).toBe('new_token');
    expect(connectionStateKind({ ...base, catalogId: 'pihole', status: 'needs_reauth' })).toBe('new_secret');
    expect(
      connectionStateKind({ ...base, catalogId: 'pihole', status: 'needs_reauth', reauthReason: 'expired' }),
    ).toBe('needs_reauth');
    const pihole = { ...base, catalogId: 'pihole', status: 'needs_reauth' } as const;
    expect(connectionState(pihole)).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('app password'),
    });
  });
});

describe('whose a connection is, and what may connect', () => {
  it('marks Fusebox and the AI gateway as the gateway’s, a tracker as automations’, the rest as agents’', () => {
    for (const id of ['fusebox', 'ai_gateway']) {
      expect(usedByGateway(id)).toBe(true);
      expect(usedByAutomations(id)).toBe(false);
      expect(usedByAgents(id)).toBe(false);
    }
    expect(usedByGateway('homeassistant')).toBe(false);
    expect(usedByAgents('homeassistant')).toBe(true);
    expect(usedByAutomations('tracker')).toBe(true);
    expect(usedByAutomations(entry('homeassistant'))).toBe(false);
    // An id this app doesn't know is the agent's entry.
    expect(usedByAutomations('newer_service')).toBe(false);
  });

  it('says what a gateway’s refusals mean: one per Whombat, and a Fusebox too old', () => {
    const served = 'This Whombat already sends its AI through Fusebox. Remove that connection first.';
    expect(connectProblem(apiError(409, 'conflict', { code: 'gateway_exists' }, served)).message).toBe(
      served,
    );
    expect(connectProblem(apiError(409, 'conflict', { code: 'gateway_too_old' })).message).toBe(
      'This Fusebox is too old to add a client key for Whombat. Update Fusebox and connect again.',
    );
  });

  it('opens connect pages only for connectable entries, and names a session sign-in’s secret', () => {
    expect(connectableEntry('homeassistant')?.name).toBe('Home Assistant');
    expect(connectableEntry('github')).toBeNull();
    expect(connectableEntry('nope')).toBeNull();
    expect(connectableEntry(undefined)).toBeNull();
    expect([sessionSecret(entry('pihole')), sessionSecret(entry('nginx_proxy_manager'))]).toEqual([
      'app password',
      'password',
    ]);
    expect(sessionSecret(entry('homeassistant'))).toBeNull();
  });
});

describe('setting up unlisted services in Chat', () => {
  const url = 'https://mcp.example.com/mcp';
  it('counts only listed services and offers one chat when either custom route is available', () => {
    const listed = [entry('homeassistant')];
    expect(connectionPicker(listed)).toEqual({ listed, showAsk: false });
    for (const id of ['custom_api', 'custom_mcp']) {
      expect(connectionPicker([...listed, entry(id)])).toEqual({ listed, showAsk: true });
    }
  });

  it('routes new custom links to the assistant and leaves listed services alone', () => {
    expect(askToConnect(entry('custom_api'), undefined, undefined)).toBe(true);
    expect(askToConnect(entry('custom_mcp'), url, '/chat?thread=msg_root')).toBe(true);
    expect(askToConnect(entry('homeassistant'), undefined, undefined)).toBe(false);
  });

  it('preserves sign-in from a card or an existing connection at the same address', () => {
    const mcp = entry('custom_mcp');
    const saved = [{ catalogId: mcp.id, fields: { url } }];
    expect(askToConnect(mcp, url, '/burrow-hq/chat?thread=msg_root&guide=msg_card')).toBe(false);
    expect(askToConnect(mcp, url, undefined, saved)).toBe(false);
    expect(askToConnect(mcp, url + '/other', undefined, saved)).toBe(true);
    expect(askToConnect(entry('custom_api'), url, undefined, saved)).toBe(true);
  });
});
