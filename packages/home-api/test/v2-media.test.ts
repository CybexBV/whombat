import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  FILM_NIGHT_REVIEW,
  MEDIA_ANSWERS,
  MEDIA_PAGE,
  MEDIA_REFS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_MEDIA_MINOR,
  MaintenanceOutput,
  MEDIA_CALL_NAMES,
  MEDIA_CALL_ROUTES,
  MEDIA_REFUSALS,
  MediaActOutput,
  MediaGrantOutput,
  MediaMay,
  MediaOutput,
  MediaPlayerRow,
  MediaReviewOutput,
  mediaAnswerFor,
  mediaPartAt,
  mediaRefusal,
  mediaView,
  RuleDetail,
  readCall,
  ruleBodyMinMinor,
  ruleEditableForMinor,
  ruleEditRefusal,
} from '../src/v2/index.js';

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const BEFORE = HOME_MEDIA_MINOR - 1;
const AT = HOME_MEDIA_MINOR;
const NEW_CALLS = [
  ...MEDIA_CALL_NAMES,
  'online',
  'online.set',
  'migration.maintenance',
  'migration.maintenance.confirm',
] as const;

/** Every string an answer carries, keys and values. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      strings(v, out);
    }
  return out;
}

describe('Home API 2.35: the calls', () => {
  it('is minor 35, and below it every new call is unknown', () => {
    expect(HOME_MEDIA_MINOR).toBe(35);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_MEDIA_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_MEDIA_MINOR).sort()).toEqual(
      [...NEW_CALLS].sort(),
    );
    for (const name of NEW_CALLS) {
      const { input } = CALL_EXAMPLES[name];
      expect(readCall('home_box', name, input, BEFORE, HOME_API.minor)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_API.minor, BEFORE).ok).toBe(false);
      expect(readCall('home_box', name, input, AT, AT).ok, name).toBe(true);
      expect(readCall('whombat', name, input, AT, AT).ok).toBe(false);
    }
  });

  it('lets no assistant ask any of them, and a screen only list players', () => {
    for (const name of NEW_CALLS) {
      expect(HOME_CALLS[name].agents, name).toBe(false);
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code).toBe('not_allowed');
      const screen = askerRefusal(name, { who: 'screen', jobs: ['screens'] });
      if (name === 'media') expect(screen).toBeNull();
      else expect(screen?.code, name).toBe('not_allowed');
    }
  });

  it('gives players to everyone, reviews and grants to owners and admins', () => {
    const member = { who: 'person', role: 'member' } as const;
    const admin = { who: 'person', role: 'admin' } as const;
    expect(askerRefusal('media', member)).toBeNull();
    expect(askerRefusal('media.act', member)).toBeNull();
    for (const name of ['media.review', 'media.grant', 'media.revoke'] as const) {
      expect(askerRefusal(name, member)).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, admin)).toBeNull();
    }
    expect(HOME_CALLS['media.act'].changes).toBe('devices');
    expect(HOME_CALLS['media.grant'].changes).toBe('rules');
    expect(MEDIA_CALL_ROUTES['media.grant']).toEqual(['home_network', 'own_link']);
    expect(MEDIA_CALL_ROUTES['media.revoke']).toContain('whombat');
    expect(mediaView(BEFORE, { role: 'owner', route: 'home_network' })).toEqual({ view: 'older' });
    expect(mediaView(AT, { role: 'admin', route: 'whombat' })).toEqual({
      view: 'shown',
      review: true,
      grant: false,
    });
    expect(mediaView(AT, { role: 'member', route: 'home_network' })).toEqual({
      view: 'shown',
      review: false,
      grant: false,
    });
  });

  it('never carries an address, a stream, a token or a secret', () => {
    for (const name of NEW_CALLS) {
      const { input, output } = CALL_EXAMPLES[name];
      for (const s of strings([input, output])) {
        expect(s, name).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|:\/\/|token|secret|password/i);
      }
    }
    for (const extra of [
      { host: '10.100.0.41' },
      { port: 4352 },
      { hardwareId: 'AA:BB' },
      { authRef: 'pj' },
    ]) {
      const row = { ...MEDIA_PAGE.players[0], ...extra };
      expect(MediaPlayerRow.safeParse(row).success, Object.keys(extra)[0]).toBe(false);
    }
  });
});

describe('players, screens and actions', () => {
  it('shows a screen only what isn’t private, field by field and without what to ask', () => {
    const page = MediaOutput.parse(MEDIA_PAGE);
    const heard = mediaAnswerFor({ who: 'screen', jobs: ['screens'] }, page);
    expect(heard.players.map((p) => p.player)).toEqual(['den-speaker', 'attic-screen']);
    expect(heard.players.every((p) => p.may === null && !p.private)).toBe(true);
    expect(heard.groups).toHaveLength(1);
    const withPrivateGroup = { ...page, groups: [{ ...page.groups?.[0], private: true }] } as typeof page;
    expect(mediaAnswerFor({ who: 'screen', jobs: ['screens'] }, withPrivateGroup).groups).toEqual([]);
    expect(MediaOutput.parse(heard)).toEqual(heard);
    expect(mediaAnswerFor({ who: 'person', role: 'member' }, page)).toBe(page);
    expect(mediaAnswerFor({ who: 'agent', role: 'owner', jobs: ['agents'] }, page).players).toEqual([]);
  });

  it('offers only what can work: sources, presets and keys with the action that uses them', () => {
    const may = MEDIA_PAGE.players[0].may;
    expect(MediaMay.safeParse(may).success).toBe(true);
    expect(MediaMay.safeParse({ ...may, acts: [...may.acts, 'select_source'] }).success).toBe(false);
    expect(MediaMay.safeParse({ ...may, presets: [] }).success).toBe(false);
    expect(MediaMay.safeParse({ ...may, keys: ['play'] }).success).toBe(false);
  });

  it('never shows an old state as now, and a screen’s position only for a screen', () => {
    const [speaker, screen] = MEDIA_PAGE.players;
    expect(MediaPlayerRow.safeParse({ ...speaker, observed: null }).success).toBe(false);
    expect(MediaPlayerRow.safeParse({ ...speaker, fresh: false, observed: null }).success).toBe(true);
    expect(MediaPlayerRow.safeParse({ ...speaker, screen: { state: 'up', position: 0 } }).success).toBe(
      false,
    );
    expect(MediaPlayerRow.safeParse({ ...screen, screen: null }).success).toBe(false);
  });

  it('says whether an action was sent, confirmed, refused or may have acted, once per request', () => {
    for (const answer of [MEDIA_ANSWERS.actRefused, MEDIA_ANSWERS.actUncertain, MEDIA_ANSWERS.actAgain])
      expect(MediaActOutput.parse(answer)).toEqual(answer);
    // A refusal sent nothing, so it can't be a timeout or someone's hand on the player.
    expect(MediaActOutput.safeParse({ ...MEDIA_ANSWERS.actRefused, why: 'timeout' }).success).toBe(false);
    expect(MediaActOutput.safeParse({ ...MEDIA_ANSWERS.actRefused, uncertain: true }).success).toBe(false);
  });

  it('hears each code of the Home box’s media runtime as one of the contract’s words', () => {
    const runtime = [
      'paused',
      'restore_locked',
      'unconfigured_target',
      'endpoint_expired',
      'endpoint_revoked',
      'wrong_room',
      'room_changed',
      'privilege_denied',
      'permission_off',
      'permission_ask_required',
      'grant_expired',
      'grant_revoked',
      'stale_grant',
      'device_offline',
      'device_busy',
      'cooling_lockout',
      'unsupported_action',
      'unsupported_source',
      'unsupported_preset',
      'out_of_range',
      'invalid_arguments',
      'rate_limited',
      'identity_mismatch',
      'timeout',
      'protocol_error',
      'snapshot_expired',
      'manual_override',
      'unconfirmed_state',
      'restore_inappropriate',
      'already_restored',
      'cancelled',
    ];
    for (const code of runtime) expect(MEDIA_REFUSALS).toContain(mediaRefusal(code));
    expect(mediaRefusal('permission_ask_required')).toBe('needs_confirm');
    expect(mediaRefusal('stale_grant')).toBe('no_grant');
    expect(mediaRefusal('protocol_error')).toBe('failed');
    expect(mediaRefusal('toString')).toBe('failed');
    expect(mediaRefusal('pjlink ERR3 at 10.100.0.41')).toBe('failed');
  });
});

describe('media grants for routines', () => {
  it('blocks a review exactly when a step has a problem or the steps reach too many players', () => {
    expect(MediaReviewOutput.parse(FILM_NIGHT_REVIEW)).toEqual(FILM_NIGHT_REVIEW);
    expect(MediaReviewOutput.safeParse({ ...FILM_NIGHT_REVIEW, blocks: true }).success).toBe(false);
    const offline = {
      ...FILM_NIGHT_REVIEW,
      steps: [{ ...FILM_NIGHT_REVIEW.steps[0], problem: 'offline', reaches: [] }],
      blocks: true,
    };
    expect(MediaReviewOutput.safeParse(offline).success).toBe(true);
    expect(MediaReviewOutput.safeParse({ ...offline, blocks: false }).success).toBe(false);
    expect(MediaReviewOutput.safeParse({ ...FILM_NIGHT_REVIEW, fanOut: 17 }).success).toBe(false);
    expect(MediaReviewOutput.safeParse({ ...FILM_NIGHT_REVIEW, fanOut: 17, blocks: true }).success).toBe(
      true,
    );
  });

  it('grants only the review seen, and says so when it changed', () => {
    const grant = CALL_EXAMPLES['media.grant'];
    expect(MediaGrantOutput.parse(MEDIA_ANSWERS.grantStale)).toEqual(MEDIA_ANSWERS.grantStale);
    const { reviewed: _reviewed, ...unnamed } = grant.input;
    expect(readCall('home_box', 'media.grant', unnamed, AT, AT).ok).toBe(false);
    // A grant given covers what was reviewed; one that doesn't isn't a grant given.
    expect(
      MediaGrantOutput.safeParse({ ...grant.output, grant: { ...grant.output.grant, covers: false } })
        .success,
    ).toBe(false);
    expect(
      MediaGrantOutput.safeParse({ ...grant.output, grant: { ...grant.output.grant, state: 'stale' } })
        .success,
    ).toBe(false);
    expect(
      MediaReviewOutput.safeParse({
        ...FILM_NIGHT_REVIEW,
        grant: { ...grant.output.grant, state: 'revoked', covers: true },
      }).success,
    ).toBe(false);
    expect(
      MediaReviewOutput.safeParse({ ...FILM_NIGHT_REVIEW, grant: { state: 'unreadable', by: 'owner' } })
        .success,
    ).toBe(false);
  });
});

describe('a rule’s media steps', () => {
  const STEP = {
    do: 'media',
    player: 'attic-projector',
    act: { kind: 'display_power', on: true },
    room: 'attic',
  } as const;
  const WAIT = { do: 'wait', seconds: 5 } as const;
  const body = {
    kind: 'steps',
    when: [{ on: 'start' }],
    onlyIf: [],
    do: [WAIT, STEP],
    until: null,
  } as const;
  const draft = { name: 'Film night', body, takesOver: [] };
  const row = CALL_EXAMPLES.rule.output;
  const detail = RuleDetail.parse(
    json({ ...row, kind: 'steps', body, settings: [], runs: [], lastRun: null, editable: true }),
  );

  it('takes a media step from 2.35 only', () => {
    expect(readCall('home_box', 'rules.draft', draft, AT, AT).ok).toBe(true);
    expect(readCall('home_box', 'rules.draft', draft, BEFORE, AT)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['body.do.1'] },
    });
    expect(mediaPartAt({ body })).toBe('body.do.1');
    expect(mediaPartAt({ body: { ...body, do: [WAIT] } })).toBeNull();
  });

  it('needs 2.35 to edit such a rule', () => {
    const homeBox = { major: 2, minor: AT };
    expect(ruleBodyMinMinor(detail.body)).toBe(HOME_MEDIA_MINOR);
    expect(ruleEditableForMinor(detail.body, BEFORE)).toBe(false);
    expect(ruleEditableForMinor(detail.body, AT)).toBe(true);
    expect(ruleEditRefusal(detail.body, BEFORE, homeBox)).toEqual({
      code: 'unsupported_version',
      homeBox,
      whoMustUpdate: 'whombat',
    });
  });

  it('reads the rule to 2.34 without its media steps, read only', () => {
    const heard = answerForMinor('rule', detail, BEFORE);
    expect(heard.body).toEqual({ ...body, do: [WAIT] });
    expect(heard.editable).toBe(false);
    expect(RuleDetail.safeParse(json(heard)).success).toBe(true);
    expect(JSON.stringify(heard)).not.toMatch(/"media"|attic-projector/);
    expect(answerForMinor('rule', detail, AT)).toBe(detail);
  });

  it('keeps a body whole for 2.34 when every step or the whole until was media', () => {
    const allMedia = RuleDetail.parse(
      json({
        ...detail,
        body: { ...body, do: [STEP], until: { when: { on: 'start' }, do: [STEP] } },
      }),
    );
    const heard = answerForMinor('rule', allMedia, BEFORE);
    expect(heard.body).toEqual({ ...body, do: [{ do: 'wait', seconds: 1 }], until: null });
    expect(RuleDetail.safeParse(json(heard)).success).toBe(true);
    const mixedUntil = RuleDetail.parse(
      json({ ...detail, body: { ...body, until: { when: { on: 'start' }, do: [STEP, WAIT] } } }),
    );
    const heardUntil = answerForMinor('rule', mixedUntil, BEFORE);
    expect(heardUntil.body.kind === 'steps' && heardUntil.body.until?.do).toEqual([WAIT]);
  });

  it('leaves an answer with no media step untouched', () => {
    const plain = RuleDetail.parse(json({ ...detail, body: { ...body, do: [WAIT] } }));
    expect(answerForMinor('rule', plain, BEFORE)).toBe(plain);
    const review = MaintenanceOutput.parse(CALL_EXAMPLES['migration.maintenance'].output);
    expect(answerForMinor('migration.maintenance', review, BEFORE)).toBe(review);
  });

  it('refuses a step that isn’t whole or names an address', () => {
    for (const step of [
      { ...STEP, act: { kind: 'display_power' } },
      { ...STEP, host: '10.100.0.41' },
      { ...STEP, player: 'Attic Projector' },
      { ...STEP, act: { kind: 'tune_radio', preset: 'http://203.0.113.9/radio' } },
    ]) {
      expect(
        readCall('home_box', 'rules.draft', { ...draft, body: { ...body, do: [step] } }, AT, AT).ok,
      ).toBe(false);
    }
    expect(MEDIA_REFS.filmNight).toMatch(/^hr_/);
  });
});
