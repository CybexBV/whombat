import { describe, expect, it } from 'vitest';
import {
  ALERT_PEOPLE,
  ALERT_REFS,
  CALL_EXAMPLES,
  CELLAR_ANSWER_RUN,
  CELLAR_BODY,
  CELLAR_RULE,
  FREEZER_BODY,
  FREEZER_RUNS,
  INCIDENT_ALERT_ANSWERS,
  INES_QUIET,
  MOTION_TEMPLATE,
  OPENED_CELLAR,
  WORKSHOP_EXAMPLES,
} from '../src/v2/examples.js';
import {
  ALERT_ANSWERED_REASON,
  ALERT_REPLY_REFUSALS,
  AlertRef,
  alertAnswerProblems,
  alertReplyInput,
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_INCIDENT_ALERTS_MINOR,
  type HomeCallName,
  type HomeLiveMessage,
  incidentAlertsOffered,
  incidentPartAt,
  liveForMinor,
  NotifyAlertOpenOutput,
  NotifyAlertReplyInput,
  NotifyAlertReplyOutput,
  NotifySettings,
  NotifySettingsSetInput,
  OpenedAlert,
  RUN_NOTIFY_WHY,
  RUN_NOTIFY_WHY_BEFORE_2_30,
  RuleBody,
  RuleDetail,
  RuleDo,
  RuleRuns,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  RuleWhen,
  readCall,
  ruleBodyMinMinor,
  ruleEditableForMinor,
  ruleEditRefusal,
  WorkshopTemplate,
} from '../src/v2/index.js';

const NEW_CALLS = ['notify.alert.open', 'notify.alert.reply', 'presence.inputs', 'presence.inputs.set'];
const OLDER = HOME_INCIDENT_ALERTS_MINOR - 1;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const open = CELLAR_BODY.do[0];

/** The paths of a failed parse, joined as `readCall` names them. */
function issues(
  schema: { safeParse(v: unknown): { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) {
  const read = schema.safeParse(v);
  return read.success ? [] : (read.error?.issues ?? []).map((i) => i.path.map(String).join('.'));
}

describe('Home API 2.30: incident alerts', () => {
  it('is 2.30 and brings exactly the alert and presence input calls', () => {
    expect(HOME_INCIDENT_ALERTS_MINOR).toBe(30);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_INCIDENT_ALERTS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === 30).sort()).toEqual([...NEW_CALLS].sort());
    expect(incidentAlertsOffered(29)).toBe(false);
    expect(incidentAlertsOffered(30)).toBe(true);
    expect(incidentAlertsOffered(Number.NaN)).toBe(false);
  });

  it('keeps every new call to the person’s own session: never a linked screen or assistant', () => {
    for (const name of NEW_CALLS as HomeCallName[]) {
      const spec = HOME_CALLS[name];
      expect(spec.answeredBy, name).toBe('home_box');
      expect(spec.need, name).toBe('member');
      expect(spec.screens || spec.agents, name).toBe(false);
      expect(askerRefusal(name, { who: 'person', role: 'member' }), name).toBeNull();
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens', 'agents'] })?.code, name).toBe(
        'not_allowed',
      );
      expect(
        askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['screens', 'agents'] })?.code,
        name,
      ).toBe('not_allowed');
    }
  });

  it('is unknown to an asker below 2.30, on either side', () => {
    for (const name of NEW_CALLS as HomeCallName[]) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, OLDER, 30)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, 30, OLDER).ok).toBe(false);
      expect(readCall('home_box', name, input, 30, 30).ok).toBe(true);
    }
  });
});

describe('an incident step in a rule', () => {
  it('reads the examples, which need 2.30 and can’t be edited by an older app', () => {
    for (const body of [CELLAR_BODY, FREEZER_BODY]) {
      const read = RuleBody.parse(body);
      expect(ruleBodyMinMinor(read)).toBe(30);
      expect(ruleEditRefusal(read, OLDER, HOME_API)).toEqual({
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: 'whombat',
      });
      expect(ruleEditRefusal(read, 30, HOME_API)).toBeNull();
      expect(ruleEditableForMinor(read, OLDER)).toBe(false);
      expect(ruleEditableForMinor(read, 30)).toBe(true);
    }
    // A plain 2.8 message stays 2.8.
    const { incident: _incident, ...plain } = open;
    expect(ruleBodyMinMinor(RuleBody.parse({ ...CELLAR_BODY, do: [plain], until: null }))).toBe(8);
  });

  it('breaks through quiet hours only when urgent, and narrows only everyone by role', () => {
    expect(issues(RuleDo, { ...open, urgent: false })).toEqual(['incident.quiet']);
    expect(
      issues(RuleDo, { ...open, urgent: false, incident: { ...open.incident, quiet: 'respect' } }),
    ).toEqual([]);
    expect(issues(RuleDo, { ...open, incident: { ...open.incident, roles: ['admin'] } })).toEqual([
      'incident.roles',
    ]);
    expect(
      issues(RuleDo, {
        ...open,
        to: { everyone: true },
        incident: { ...open.incident, roles: ['admin', 'owner'] },
      }),
    ).toEqual([]);
    expect(
      issues(RuleDo, { ...open, to: { everyone: true }, incident: { ...open.incident, roles: [] } }),
    ).not.toEqual([]);
    expect(
      issues(RuleDo, {
        ...open,
        to: { everyone: true },
        incident: { ...open.incident, roles: ['admin', 'admin'] },
      }),
    ).not.toEqual([]);
  });

  it('keeps answers exact: at most three of its own, never acknowledge, each once, none on a resolution', () => {
    const withActions = (actions: unknown) => ({ ...open, incident: { ...open.incident, actions } });
    const a = (id: string) => ({ id, label: `Do ${id}` });
    expect(RuleDo.safeParse(withActions([a('one'), a('two'), a('three')])).success).toBe(true);
    expect(RuleDo.safeParse(withActions([a('one'), a('two'), a('three'), a('four')])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([a('acknowledge')])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([a('one'), a('one')])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([{ id: 'one', label: 'Two\nlines' }])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([{ id: 'one', label: 'x'.repeat(33) }])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([{ id: 'One', label: 'Capital' }])).success).toBe(false);
    expect(RuleDo.safeParse(withActions([{ ...a('one'), minRole: 'guest' }])).success).toBe(false);
    const resolved = { ...open, incident: { ...open.incident, change: 'resolved' } };
    expect(RuleDo.safeParse(resolved).success).toBe(false);
    expect(RuleDo.safeParse({ ...resolved, incident: { ...resolved.incident, actions: [] } }).success).toBe(
      true,
    );
  });

  it('keeps the expiry within a minute and a day, in whole seconds, and every field explicit', () => {
    const expiring = (expiresInS: unknown) => ({ ...open, incident: { ...open.incident, expiresInS } });
    expect(RuleDo.safeParse(expiring(60)).success).toBe(true);
    expect(RuleDo.safeParse(expiring(86_400)).success).toBe(true);
    for (const bad of [59, 86_401, 90.5, '600', null])
      expect(RuleDo.safeParse(expiring(bad)).success, String(bad)).toBe(false);
    for (const field of ['key', 'change', 'quiet', 'minRole', 'actions', 'expiresInS']) {
      const { [field]: _gone, ...rest } = open.incident as Record<string, unknown>;
      expect(RuleDo.safeParse({ ...open, incident: rest }).success, field).toBe(false);
    }
    expect(RuleDo.safeParse({ ...open, incident: { ...open.incident, key: 'Cellar Leak' } }).success).toBe(
      false,
    );
  });

  it('never carries a push handle, a token, a device or anything else beside the fields', () => {
    for (const extra of [
      { handle: 'h'.repeat(30) },
      { token: 'abc' },
      { way: 'hw_inespixelaaaaaaa' },
      { template: '{{x}}' },
    ]) {
      expect(RuleDo.safeParse({ ...open, incident: { ...open.incident, ...extra } }).success).toBe(false);
    }
  });
});

describe('the answer trigger', () => {
  it('hears only an answer one of the rule’s own incident steps offers', () => {
    expect(alertAnswerProblems(CELLAR_BODY)).toEqual([]);
    const until = (when: unknown) => ({ ...CELLAR_BODY, until: { ...CELLAR_BODY.until, when } });
    expect(
      RuleBody.safeParse(until({ on: 'alert_answer', incident: 'cellar_leak', action: 'acknowledge' }))
        .success,
    ).toBe(true);
    // Not offered, another rule's key, or a key the rule only resolves.
    for (const when of [
      { on: 'alert_answer', incident: 'cellar_leak', action: 'open_valve' },
      { on: 'alert_answer', incident: 'garage_freezer', action: 'acknowledge' },
    ]) {
      expect(issues(RuleBody, until(when)), JSON.stringify(when)).toEqual(['until.when']);
    }
    const resolvedOnly = {
      ...FREEZER_BODY,
      do: [{ do: 'wait', seconds: 5 }],
      when: [FREEZER_BODY.when[0], { on: 'alert_answer', incident: 'garage_freezer', action: 'acknowledge' }],
    };
    expect(issues(RuleBody, resolvedOnly)).toEqual(['when.1']);
  });

  it('may start a rule that raises the incident too, and is a fixed word, never free text', () => {
    const body = {
      ...CELLAR_BODY,
      when: [...CELLAR_BODY.when, { on: 'alert_answer', incident: 'cellar_leak', action: 'close_valve' }],
    };
    expect(RuleBody.safeParse(body).success).toBe(true);
    for (const bad of [
      { on: 'alert_answer', incident: 'cellar_leak', action: 'Close valve' },
      { on: 'alert_answer', incident: 'cellar_leak', action: 'close_valve', person: ALERT_PEOPLE.ines },
      { on: 'alert_answer', incident: 'cellar_leak' },
    ])
      expect(RuleWhen.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('opening and answering an alert', () => {
  it('offers answers only while the revision may be answered, acknowledge first', () => {
    expect(OpenedAlert.safeParse(OPENED_CELLAR).success).toBe(true);
    for (const late of [{ late: true }, { answered: true }, { state: 'resolved' }])
      expect(OpenedAlert.safeParse({ ...OPENED_CELLAR, ...late }).success, JSON.stringify(late)).toBe(false);
    expect(OpenedAlert.safeParse({ ...OPENED_CELLAR, late: true, actions: [] }).success).toBe(true);
    expect(
      OpenedAlert.safeParse({ ...OPENED_CELLAR, actions: [...OPENED_CELLAR.actions].reverse() }).success,
    ).toBe(false);
    expect(NotifyAlertOpenOutput.safeParse(INCIDENT_ALERT_ANSWERS.late).success).toBe(true);
  });

  it('shows the recipient nothing but what the alert said: no rule, key, handle, device or person', () => {
    for (const extra of [
      { rule: 'hr_cellarleakaaaaaa' },
      { key: 'cellar_leak' },
      { handle: 'h'.repeat(30) },
      { device: 'Ines’s Pixel' },
      { person: ALERT_PEOPLE.joris },
      { recipients: [] },
    ])
      expect(OpenedAlert.safeParse({ ...OPENED_CELLAR, ...extra }).success, JSON.stringify(extra)).toBe(
        false,
      );
    // `unknown` says nothing more, whether or not the alert exists.
    expect(NotifyAlertOpenOutput.safeParse({ status: 'unknown' }).success).toBe(true);
    expect(NotifyAlertOpenOutput.safeParse({ status: 'unknown', exists: true }).success).toBe(false);
    expect(NotifyAlertReplyOutput.safeParse({ status: 'refused', why: 'unknown', revision: 1 }).success).toBe(
      false,
    );
    expect(
      NotifyAlertReplyOutput.safeParse({ ...INCIDENT_ALERT_ANSWERS.again, person: ALERT_PEOPLE.ines })
        .success,
    ).toBe(false);
  });

  it('refuses forged refs and answers for someone else', () => {
    for (const ref of [
      'short',
      `${ALERT_REFS.cellarOpen}x`,
      'Y2VsbGFyLWxlYWstcmV2M=',
      'Y2VsbGFyLWxlYWstcmV2/Q',
      '',
    ])
      expect(AlertRef.safeParse(ref).success, ref).toBe(false);
    expect(
      NotifyAlertReplyInput.safeParse({ ref: ALERT_REFS.cellarOpen, action: 'close_valve' }).success,
    ).toBe(true);
    for (const extra of [
      { way: 'hw_inestabletaaaaaa' },
      { person: ALERT_PEOPLE.joris },
      { incident: ALERT_REFS.incident },
    ])
      expect(
        NotifyAlertReplyInput.safeParse({ ref: ALERT_REFS.cellarOpen, action: 'close_valve', ...extra })
          .success,
      ).toBe(false);
  });

  it('keeps every refusal and a repeated answer apart', () => {
    expect([...ALERT_REPLY_REFUSALS].sort()).toEqual(
      [
        'already_answered',
        'expired',
        'not_allowed',
        'resolved',
        'superseded',
        'unknown',
        'unknown_action',
      ].sort(),
    );
    for (const why of ALERT_REPLY_REFUSALS)
      expect(NotifyAlertReplyOutput.safeParse({ status: 'refused', why }).success, why).toBe(true);
    expect(NotifyAlertReplyOutput.parse(INCIDENT_ALERT_ANSWERS.again)).toMatchObject({ again: true });
    expect(NotifyAlertReplyOutput.parse(INCIDENT_ALERT_ANSWERS.alreadyAnswered)).toEqual({
      status: 'refused',
      why: 'already_answered',
    });
  });

  it('lets an app send only an answer it was shown, for that ref, before it expires', () => {
    const opened = { ref: ALERT_REFS.cellarOpen, alert: OpenedAlert.parse(OPENED_CELLAR) };
    const before = Date.parse(OPENED_CELLAR.expires) - 1;
    expect(alertReplyInput(opened, ALERT_REFS.cellarOpen, 'close_valve', before)).toEqual({
      ref: ALERT_REFS.cellarOpen,
      action: 'close_valve',
    });
    expect(alertReplyInput(opened, ALERT_REFS.cellarOpen, 'acknowledge', before)).not.toBeNull();
    expect(alertReplyInput(opened, ALERT_REFS.cellarOpen, 'open_valve', before)).toBeNull();
    expect(alertReplyInput(opened, ALERT_REFS.freezerOpen, 'close_valve', before)).toBeNull();
    expect(alertReplyInput(opened, ALERT_REFS.cellarOpen, 'close_valve', before + 1)).toBeNull();
    expect(alertReplyInput(opened, ALERT_REFS.cellarOpen, 'close_valve', Number.NaN)).toBeNull();
    expect(alertReplyInput(null, ALERT_REFS.cellarOpen, 'close_valve', before)).toBeNull();
    const late = { ref: ALERT_REFS.cellarOpen, alert: OpenedAlert.parse(INCIDENT_ALERT_ANSWERS.late.alert) };
    expect(alertReplyInput(late, ALERT_REFS.cellarOpen, 'acknowledge', before)).toBeNull();
  });
});

describe('quiet hours', () => {
  it('are a window with a length, in a named zone, and nothing else', () => {
    expect(NotifySettingsSetInput.safeParse({ quiet: INES_QUIET }).success).toBe(true);
    expect(NotifySettingsSetInput.safeParse({ quiet: null }).success).toBe(true);
    for (const quiet of [
      { ...INES_QUIET, to: INES_QUIET.from },
      { ...INES_QUIET, from: '24:00' },
      { ...INES_QUIET, to: '7:00' },
      { ...INES_QUIET, timeZone: '+01:00' },
      { from: '22:30', to: '07:00' },
      { ...INES_QUIET, person: ALERT_PEOPLE.joris },
    ])
      expect(NotifySettingsSetInput.safeParse({ quiet }).success, JSON.stringify(quiet)).toBe(false);
    expect(
      NotifySettings.safeParse({ ...CALL_EXAMPLES['notify.settings'].output, quiet: INES_QUIET }).success,
    ).toBe(true);
  });
});

describe('an asker below 2.30', () => {
  it('can’t send an incident part, an answer trigger or quiet hours', () => {
    const draft = { name: 'Wet cellar', body: CELLAR_BODY, takesOver: [] };
    expect(readCall('home_box', 'rules.draft', draft, OLDER, 30)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['body.do.0.incident'] },
    });
    expect(readCall('home_box', 'rules.draft', draft, 30, 30).ok).toBe(true);
    expect(readCall('home_box', 'notify.settings.set', { quiet: INES_QUIET }, OLDER, 30)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['quiet'] },
    });
    expect(readCall('home_box', 'notify.settings.set', { urgent: false }, OLDER, 30).ok).toBe(true);
    expect(incidentPartAt({ body: { when: [{ on: 'start' }, { on: 'alert_answer' }] } })).toBe('body.when.1');
    expect(incidentPartAt({ body: CELLAR_BODY.until.do })).toBeNull();
  });

  it('reads an incident rule as its plain message, without its trigger, and can’t edit it', () => {
    const given = clone(CELLAR_RULE);
    const heard = answerForMinor('rule', RuleDetail.parse(given), OLDER);
    expect(JSON.stringify(heard)).not.toMatch(/"incident"|"alert_answer"/);
    expect(RuleDetail.safeParse(heard).success).toBe(true);
    expect(heard.editable).toBe(false);
    expect(heard.body).toMatchObject({
      until: null,
      do: [{ do: 'notify', title: open.title, urgent: true }],
    });
    expect(heard.lastRun?.because).toEqual({ by: 'program', reason: ALERT_ANSWERED_REASON, figures: [] });
    // The Home box's own copy is untouched, and a 2.30 asker hears it whole, as the same object.
    expect(given).toEqual(CELLAR_RULE);
    const whole = RuleDetail.parse(given);
    expect(answerForMinor('rule', whole, 30)).toBe(whole);
  });

  it('reads a template’s incident steps as plain messages, and can’t save over it', () => {
    const template = WorkshopTemplate.parse({
      ...MOTION_TEMPLATE,
      origin: 'household',
      body: FREEZER_BODY,
      params: [],
    });
    const given = RulesWorkshopOutput.parse({ status: 'template', template });
    const heard = answerForMinor('rules.workshop', given, OLDER);
    expect(JSON.stringify(heard)).not.toMatch(/"incident"/);
    expect(RulesWorkshopOutput.safeParse(heard).success).toBe(true);
    expect(answerForMinor('rules.workshop', given, 30)).toBe(given);
    // The Home box answers an older asker's `template.save` over it as it answers a draft over such a rule.
    expect(ruleEditRefusal(template.body, OLDER, HOME_API)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: 'whombat',
    });
    expect(ruleEditRefusal(template.body, 30, HOME_API)).toBeNull();
  });

  it('finds no answer trigger in a template, so its parameters keep their places', () => {
    const save = (body: unknown) =>
      RulesWorkshopInput.safeParse({ ...WORKSHOP_EXAMPLES['template.save'].input, body, params: [] });
    expect(save(FREEZER_BODY).success).toBe(true);
    const until = save(CELLAR_BODY);
    expect(until.error?.issues.map((i) => i.path.join('.'))).toEqual(['body.until.when']);
    const answer = { on: 'alert_answer', incident: 'garage_freezer', action: 'acknowledge' };
    const when = save({ ...FREEZER_BODY, when: [...FREEZER_BODY.when, answer] });
    expect(when.error?.issues.map((i) => i.path.join('.'))).toEqual(['body.when.1']);
    expect(WorkshopTemplate.safeParse({ ...MOTION_TEMPLATE, body: CELLAR_BODY, params: [] }).success).toBe(
      false,
    );
  });

  it('hears a rule started only by an answer as starting with the Home box', () => {
    const body = {
      ...CELLAR_BODY,
      when: [{ on: 'alert_answer', incident: 'cellar_leak', action: 'acknowledge' }],
    };
    const draft = HOME_CALLS['rules.draft'].output.parse({ ...CALL_EXAMPLES['rules.draft'].output, body });
    const heard = answerForMinor('rules.draft', draft, OLDER);
    expect(heard.body).toMatchObject({ when: [{ on: 'start' }], until: null });
  });

  it('hears a run’s 2.30 reasons as the nearest older ones, and no duplicate', () => {
    const runs = RuleRuns.parse(FREEZER_RUNS);
    const heard = answerForMinor('rules.runs', runs, OLDER);
    const whys = heard.runs.map((r) => (r.notified ?? []).map((n) => n.why));
    expect(whys).toEqual([['muted'], ['link_off'], ['no_devices']]);
    for (const list of whys) for (const why of list) expect(RUN_NOTIFY_WHY_BEFORE_2_30).toContain(why);
    expect(answerForMinor('rules.runs', runs, 30)).toBe(runs);
    expect(RUN_NOTIFY_WHY).toEqual([
      ...RUN_NOTIFY_WHY_BEFORE_2_30,
      'held',
      'quiet_hours',
      'not_in_role',
      'duplicate',
    ]);
  });

  it('hears no quiet hours, and the rest of an unrelated answer as the same object', () => {
    const settings = NotifySettings.parse({ ...CALL_EXAMPLES['notify.settings'].output, quiet: INES_QUIET });
    expect(answerForMinor('notify.settings', settings, OLDER)).not.toHaveProperty('quiet');
    expect(answerForMinor('notify.settings.set', settings, OLDER)).not.toHaveProperty('quiet');
    expect(answerForMinor('notify.settings', settings, 30)).toHaveProperty('quiet', INES_QUIET);
    const overview = CALL_EXAMPLES.overview.output as never;
    expect(answerForMinor('overview', overview, OLDER)).toBe(overview);
  });

  it('hears a run an answer started as a program’s, live too', () => {
    const message = {
      kind: 'rule_ran',
      rule: CELLAR_RULE.rule,
      run: CELLAR_ANSWER_RUN,
    } as unknown as HomeLiveMessage;
    expect(liveForMinor(message, 30)).toBe(message);
    expect(liveForMinor(message, OLDER)).toMatchObject({
      run: { because: { by: 'program', reason: ALERT_ANSWERED_REASON, figures: [] } },
    });
  });
});
