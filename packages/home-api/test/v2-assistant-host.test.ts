import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_HOST_EXAMPLES,
  ASSISTANT_HOST_REFS,
  ASSISTANT_HOST_REFUSED,
  CALL_EXAMPLES,
} from '../src/v2/examples.js';
import {
  ASSISTANT_HOST_AUTHORIZE_PER_HOUR,
  ASSISTANT_HOST_CALL_NAMES,
  ASSISTANT_HOST_CODE_ATTEMPTS,
  ASSISTANT_HOST_CODE_DIGITS,
  ASSISTANT_HOST_CODE_SECONDS,
  ASSISTANT_HOST_OFFERS,
  ASSISTANT_HOST_PURPOSES,
  ASSISTANT_HOST_REFUSALS,
  ASSISTANT_HOST_STATES,
  type AssistantHostAuthorizeInput,
  AssistantHostInput,
  AssistantHostOutput,
  AssistantHostStatus,
  askerRefusal,
  assistantHostAnswers,
  assistantHostAuthorizeCheck,
  assistantHostForSupport,
  assistantHostView,
  HOME_API,
  HOME_ASSISTANT_HOST_MINOR,
  HOME_CALL_NAMES,
  HOME_CALLS,
  homeAnswerOutput,
  readCall,
} from '../src/v2/index.js';

const CALL = 'assistant.host';
const AT = HOME_ASSISTANT_HOST_MINOR;
const BEFORE = AT - 1;
const examples = Object.values(ASSISTANT_HOST_EXAMPLES);
const AVAILABLE = ASSISTANT_HOST_EXAMPLES.available.output;
const INSTALL: Extract<AssistantHostAuthorizeInput, { purpose: 'install' }> =
  ASSISTANT_HOST_EXAMPLES.install.input;
const BOX = {
  route: 'home_network',
  view: { revision: AVAILABLE.revision, state: 'available', internet: true },
  authorizedLastHour: 0,
} as const;

describe('Home API 2.47: the assistant on the Home box', () => {
  it('only accepts a versioned USB installer from the fixed download site', () => {
    const valid = 'whombat-installer-v0.20.iso';
    expect(AssistantHostStatus.safeParse({ ...AVAILABLE, installerFile: valid }).success).toBe(true);
    for (const installerFile of [`https://example.org/${valid}`, `../${valid}`, `${valid}?v=1`, 'latest.iso'])
      expect(AssistantHostStatus.safeParse({ ...AVAILABLE, installerFile }).success).toBe(false);
  });

  it('is 2.47 and brings one call for it, the owner’s alone, never a screen’s or an assistant’s', () => {
    expect(HOME_ASSISTANT_HOST_MINOR).toBe(47);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(AT);
    // 2.47 also brings each owner's and admin's own assistant choice (`v2-assistant-choice.test.ts`).
    expect(
      HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === AT && n.startsWith('assistant.host')),
    ).toEqual([...ASSISTANT_HOST_CALL_NAMES]);
    expect(CALL_EXAMPLES[CALL]).toBe(ASSISTANT_HOST_EXAMPLES.available);
    expect(HOME_CALLS[CALL]).toMatchObject({
      answeredBy: 'home_box',
      need: 'owner',
      screens: false,
      agents: false,
      whombatOwner: false,
    });
    for (const role of ['admin', 'member'] as const)
      expect(askerRefusal(CALL, { who: 'person', role }, INSTALL)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    expect(askerRefusal(CALL, { who: 'person', role: 'owner' }, INSTALL)).toBeNull();
    expect(
      askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, { action: 'status' }),
    ).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, { action: 'status' })).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
  });

  it('is unknown to an older app, an older Home box and a Whombat', () => {
    for (const { input } of examples) {
      expect(readCall('home_box', CALL, input, BEFORE, AT)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, AT, BEFORE).ok).toBe(false);
      expect(readCall('whombat', CALL, input, AT, AT).ok).toBe(false);
      expect(readCall('home_box', CALL, input, AT, AT).ok).toBe(true);
    }
  });

  it('answers every example as the contract says, each to its own input', () => {
    for (const { input, output } of examples) {
      const parsedIn = AssistantHostInput.parse(input);
      const parsedOut = homeAnswerOutput(CALL, output);
      expect(parsedOut).toEqual(output);
      expect(assistantHostAnswers(parsedIn, parsedOut)).toBe(true);
    }
    // A code for another step, or another revision, is no answer to an approval; a code is never a status's answer.
    const install = ASSISTANT_HOST_EXAMPLES.install;
    const stop = ASSISTANT_HOST_EXAMPLES.stop;
    expect(
      assistantHostAnswers(AssistantHostInput.parse(install.input), AssistantHostOutput.parse(stop.output)),
    ).toBe(false);
    expect(assistantHostAnswers({ action: 'status' }, AssistantHostOutput.parse(install.output))).toBe(false);
    expect(
      assistantHostAnswers(
        { ...INSTALL, revision: ASSISTANT_HOST_REFS.changed },
        AssistantHostOutput.parse(install.output),
      ),
    ).toBe(false);
    expect(
      assistantHostAnswers(
        { action: 'status' },
        AssistantHostOutput.parse(ASSISTANT_HOST_EXAMPLES.route.output),
      ),
    ).toBe(false);
  });

  it('refuses every input the examples refuse, and takes no code', () => {
    for (const { input, why } of ASSISTANT_HOST_REFUSED) {
      const read = readCall('home_box', CALL, input, AT, AT);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
  });

  it('keeps a status to its fixed words: no code, no claim secret, nothing the host added', () => {
    const keys = Object.keys(AVAILABLE).sort();
    expect(keys).toEqual(
      [
        'downloads',
        'failure',
        'internet',
        'offers',
        'pending',
        'reasons',
        'reported',
        'revision',
        'state',
        'status',
      ].sort(),
    );
    for (const extra of ['code', 'claim', 'key', 'address', 'model', 'token'])
      expect(AssistantHostStatus.safeParse({ ...AVAILABLE, [extra]: 'x' }).success, extra).toBe(false);
    expect(
      AssistantHostStatus.safeParse({
        ...ASSISTANT_HOST_EXAMPLES.running.output,
        pending: { purpose: 'stop', expires: '2026-12-19T10:07:00+01:00', code: ASSISTANT_HOST_REFS.code },
      }).success,
    ).toBe(false);
    expect(
      AssistantHostStatus.safeParse({ ...AVAILABLE, downloads: { ownLink: true, direct: false, via: 'x' } })
        .success,
    ).toBe(false);
  });

  it('holds a status together: reasons when unsupported, a failure when failed, the steps its state offers', () => {
    expect(ASSISTANT_HOST_STATES.every((s) => Object.hasOwn(ASSISTANT_HOST_OFFERS, s))).toBe(true);
    expect(ASSISTANT_HOST_OFFERS.unknown).toEqual([]);
    expect(ASSISTANT_HOST_OFFERS.unsupported).toEqual([]);
    for (const offers of Object.values(ASSISTANT_HOST_OFFERS))
      for (const p of offers) expect(ASSISTANT_HOST_PURPOSES).toContain(p);
    const bad = [
      { ...AVAILABLE, reasons: ['memory'] },
      { ...AVAILABLE, state: 'unsupported', offers: [] },
      { ...AVAILABLE, failure: 'download' },
      { ...AVAILABLE, state: 'failed', offers: ['install', 'discard'] },
      { ...AVAILABLE, offers: ['install', 'start'] },
      { ...AVAILABLE, offers: [] },
      { ...AVAILABLE, state: 'unknown', offers: [] },
      { ...ASSISTANT_HOST_EXAMPLES.unknown.output, revision: ASSISTANT_HOST_REFS.available },
      { ...ASSISTANT_HOST_EXAMPLES.unknown.output, internet: true },
      { ...ASSISTANT_HOST_EXAMPLES.unsupported.output, reasons: ['memory', 'memory'] },
    ];
    for (const status of bad)
      expect(AssistantHostStatus.safeParse(status).success, JSON.stringify(status)).toBe(false);
  });

  it('offers no approval while the console is busy installing', () => {
    const installing = { ...BOX, view: { ...BOX.view, state: 'installing' } } as const;
    expect(ASSISTANT_HOST_OFFERS.installing).toEqual([]);
    expect(
      assistantHostAuthorizeCheck(
        { action: 'authorize', purpose: 'disable', revision: INSTALL.revision },
        installing,
      ),
    ).toMatchObject({ do: 'refuse', why: 'not_offered' });
  });

  it('offers no codes when Home cannot confirm that a disk is safe to recover', () => {
    const view = { ...BOX.view, state: 'attention' } as const;
    expect(AssistantHostStatus.safeParse({ ...AVAILABLE, state: view.state, offers: [] }).success).toBe(true);
    expect(AssistantHostStatus.safeParse({ ...AVAILABLE, state: view.state }).success).toBe(false);
    expect(assistantHostAuthorizeCheck(INSTALL, { ...BOX, view })).toMatchObject({
      do: 'refuse',
      why: 'not_offered',
    });
  });

  it('only offers discard on failed first setup and never accepts disable in its place', () => {
    const discard = { action: 'authorize', purpose: 'discard', revision: INSTALL.revision } as const;
    expect(ASSISTANT_HOST_OFFERS.failed).toEqual(['install', 'discard']);
    for (const state of ASSISTANT_HOST_STATES) {
      const current = { ...BOX, view: { ...BOX.view, state } };
      expect(assistantHostAuthorizeCheck(discard, current).do).toBe(
        state === 'failed' ? 'authorize' : 'refuse',
      );
      if (state === 'failed')
        expect(assistantHostAuthorizeCheck({ ...discard, purpose: 'disable' }, current)).toMatchObject({
          do: 'refuse',
          why: 'not_offered',
        });
    }
  });

  it('resumes a disabled guest and never authorizes installing over it', () => {
    const disabled = { ...BOX, view: { ...BOX.view, state: 'disabled' } } as const;
    expect(ASSISTANT_HOST_OFFERS.disabled).toEqual(['start']);
    expect(assistantHostAuthorizeCheck(INSTALL, disabled)).toMatchObject({
      do: 'refuse',
      why: 'not_offered',
    });
    expect(
      assistantHostAuthorizeCheck(
        { action: 'authorize', purpose: 'start', revision: INSTALL.revision },
        disabled,
      ),
    ).toEqual({ do: 'authorize' });
  });

  it('makes a code of digits, for a few tries, and refusals carry the revision only when the report was read', () => {
    expect(ASSISTANT_HOST_CODE_DIGITS).toBeGreaterThanOrEqual(6);
    expect(ASSISTANT_HOST_CODE_SECONDS).toBeLessThanOrEqual(600);
    expect(ASSISTANT_HOST_CODE_ATTEMPTS).toBeLessThanOrEqual(5);
    const authorized = ASSISTANT_HOST_EXAMPLES.install.output;
    for (const code of ['48291', '4829150', '48291a', ' 482915'])
      expect(AssistantHostOutput.safeParse({ ...authorized, code }).success, code).toBe(false);
    expect(
      AssistantHostOutput.safeParse({ ...authorized, attempts: ASSISTANT_HOST_CODE_ATTEMPTS + 1 }).success,
    ).toBe(false);
    for (const why of ASSISTANT_HOST_REFUSALS) {
      const withRevision = AssistantHostOutput.safeParse({
        status: 'refused',
        why,
        revision: AVAILABLE.revision,
      }).success;
      const without = AssistantHostOutput.safeParse({ status: 'refused', why, revision: null }).success;
      const read = why !== 'route' && why !== 'unknown';
      expect([withRevision, without], why).toEqual([read, !read]);
    }
  });

  it('checks an approval in order: route, a readable report, the revision, the step, the disclosure, how often', () => {
    expect(assistantHostAuthorizeCheck(INSTALL, BOX)).toEqual({ do: 'authorize' });
    for (const route of ['whombat', 'own_link'] as const)
      expect(assistantHostAuthorizeCheck(INSTALL, { ...BOX, route, authorizedLastHour: 99 })).toEqual({
        do: 'refuse',
        why: 'route',
        revision: null,
      });
    expect(
      assistantHostAuthorizeCheck(INSTALL, {
        ...BOX,
        view: { revision: null, state: 'unknown', internet: false },
      }),
    ).toEqual({ do: 'refuse', why: 'unknown', revision: null });
    const changed = { ...BOX.view, revision: ASSISTANT_HOST_REFS.changed };
    expect(assistantHostAuthorizeCheck(INSTALL, { ...BOX, view: changed })).toEqual({
      do: 'refuse',
      why: 'stale',
      revision: ASSISTANT_HOST_REFS.changed,
    });
    for (const purpose of ['start', 'stop', 'disable', 'discard'] as const)
      expect(
        assistantHostAuthorizeCheck({ action: 'authorize', purpose, revision: AVAILABLE.revision }, BOX),
      ).toEqual({
        do: 'refuse',
        why: 'not_offered',
        revision: AVAILABLE.revision,
      });
    expect(
      assistantHostAuthorizeCheck(INSTALL, { ...BOX, view: { ...BOX.view, state: 'unsupported' } }),
    ).toMatchObject({ why: 'not_offered' });
    expect(assistantHostAuthorizeCheck({ ...INSTALL, internet: false }, BOX)).toEqual({
      do: 'refuse',
      why: 'disclosure',
      revision: AVAILABLE.revision,
    });
    expect(
      assistantHostAuthorizeCheck(INSTALL, { ...BOX, authorizedLastHour: ASSISTANT_HOST_AUTHORIZE_PER_HOUR }),
    ).toMatchObject({ why: 'too_often' });
    expect(assistantHostAuthorizeCheck(INSTALL, { ...BOX, authorizedLastHour: Number.NaN })).toMatchObject({
      why: 'too_often',
    });
    // Each offered step passes in its own state.
    for (const state of ASSISTANT_HOST_STATES)
      for (const purpose of ASSISTANT_HOST_OFFERS[state]) {
        const input: AssistantHostAuthorizeInput =
          purpose === 'install'
            ? { ...INSTALL, internet: false }
            : { action: 'authorize', purpose, revision: AVAILABLE.revision };
        expect(
          assistantHostAuthorizeCheck(input, {
            ...BOX,
            view: { revision: AVAILABLE.revision, state, internet: false },
          }),
          `${state} ${purpose}`,
        ).toEqual({ do: 'authorize' });
      }
  });

  it('lets support read the status at the root socket, never ask for a code', () => {
    expect(assistantHostForSupport({ action: 'status' })).toBe(true);
    for (const { input } of examples.filter((e) => e.input.action === 'authorize'))
      expect(assistantHostForSupport(input)).toBe(false);
    for (const input of [null, [], 'status', {}]) expect(assistantHostForSupport(input)).toBe(false);
  });

  it('shows an app the status for the owner, and the steps on the home network only', () => {
    const owner = (route: 'home_network' | 'whombat' | 'own_link') => ({ role: 'owner', route }) as const;
    expect(assistantHostView(BEFORE, owner('home_network'))).toBe('older');
    expect(assistantHostView(AT, { role: 'admin', route: 'home_network' })).toBe('unavailable');
    expect(assistantHostView(AT, owner('home_network'))).toBe('approve');
    expect(assistantHostView(AT, owner('own_link'))).toBe('status');
    expect(assistantHostView(AT, owner('whombat'))).toBe('status');
  });
});
