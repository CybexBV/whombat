import {
  type HomeRole,
  type NotifyAlertOpenOutput,
  type NotifyAlertReplyOutput,
  type NotifyQuietHours,
  type PresenceInputsOutput,
  type PresenceInputsSetInput,
  type PresenceInputsSetOutput,
  presenceInputsSetCheck,
  RuleDetail,
  type RuleDo,
  type RuleRun,
  type RulesWorkshopOutput,
  RunSummary,
  roleMay,
} from '@whombat/home-api/v2';
import { INCIDENT_ALERT_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';

/** A push already accepted for the owner's first device, before Link went offline. */
export const WINDOW_ALERT = {
  ref: 'R3Ar5nL9iNPp8YhRj8fC_2',
  rule: 'hr_windowcheckaaaaa',
  incident: '79S-5kNxEziQ_A6FBDLJmr',
  run: 'hn_windowcheckaaaaa',
};

type Notify = Extract<RuleDo, { do: 'notify' }>;
const step = {
  do: 'notify',
  to: { everyone: true },
  title: 'Bathroom window',
  says: 'The window has been open for 15 minutes.',
  urgent: true,
  incident: {
    key: 'window_check',
    change: 'open',
    quiet: 'break_through',
    roles: ['owner'],
    minRole: 'admin',
    actions: [{ id: 'checking', label: 'I’ll check', minRole: 'admin' }],
    expiresInS: 1800,
  },
} satisfies Notify;
const resolved = {
  ...step,
  title: 'Window check covered',
  says: 'Someone will check the bathroom window.',
  urgent: false,
  incident: { ...step.incident, change: 'resolved', quiet: 'respect', actions: [] },
} satisfies Notify;
const when = {
  on: 'value',
  value: 'bathroom-window.open',
  test: { is: 'open', open: true },
  for: 900,
} as const;
const answer = { on: 'alert_answer', incident: step.incident.key, action: 'checking' } as const;

export function quietNow(quiet: NotifyQuietHours | null | undefined, at: number): boolean {
  if (!quiet) return false;
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: quiet.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return quiet.from < quiet.to
    ? time >= quiet.from && time < quiet.to
    : time >= quiet.from || time < quiet.to;
}

export function windowRule(owner: string, now: number) {
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const runs: RuleRun[] = (
    [
      [WINDOW_ALERT.run, null],
      ['hn_windowheldaaaaaa', 'held'],
      ['hn_windowagainaaaaa', 'duplicate'],
    ] as const
  ).map(([run, why], i) => ({
    run,
    at: iso(-i * 86400000),
    because: { by: 'when', part: 'do', when, reading: { kind: 'open', open: true } },
    outcome: 'done',
    notMet: null,
    sent: [],
    notified: [{ to: step.to, title: step.title, urgent: step.urgent, reached: why ? 0 : 1, why }],
  }));
  const stamp = { by: owner, at: iso(-3 * 86400000) };
  const detail = RuleDetail.parse({
    rule: WINDOW_ALERT.rule,
    name: 'Check the bathroom window',
    says: 'If the bathroom window stays open for 15 minutes, alert the owner until they agree to check.',
    on: true,
    kind: 'steps',
    rooms: ['bathroom'],
    sets: [],
    takesOver: [],
    problem: null,
    made: stamp,
    changed: stamp,
    editable: true,
    body: { kind: 'steps', when: [when], onlyIf: [], do: [step], until: { when: answer, do: [resolved] } },
    settings: [],
    lastRun: RunSummary.parse(runs[0]),
    runs: runs.map((r) => RunSummary.parse(r)),
  });
  return { detail, runs };
}

/** Only this sample has a known recipient and run history. The workshop reports acceptance, never a read receipt. */
export function windowDeliveries(
  run: RuleRun | undefined,
  owner: { person: string; name: string } | undefined,
): RulesWorkshopOutput {
  if (!run || !owner || run.because.by !== 'when') return { status: 'refused', why: 'not_found', usedBy: [] };
  const part = run.because.part;
  return {
    status: 'deliveries',
    rule: WINDOW_ALERT.rule,
    run: run.run,
    at: run.at,
    messages: (run.notified ?? [])
      .filter((n) => n.why !== 'duplicate')
      .map((n) => ({
        part,
        step: 0,
        to: n.to,
        title: n.title,
        urgent: n.urgent,
        recipients: [
          {
            person: owner.person,
            name: owner.name,
            status: n.reached ? 'sent' : 'pending',
            devices: n.reached,
            at: n.reached ? run.at : null,
          },
        ],
      })),
  };
}

type Device = { person: string; way: string };
export function windowAlert(now: () => number, onAnswer: (run: RuleRun) => void) {
  let accepted: Device | undefined;
  let expires = 0;
  let answered: string | undefined;
  let delivered = false;
  function bound(device: Device & { role: HomeRole }, ref: string) {
    return (
      ref === WINDOW_ALERT.ref &&
      accepted?.way === device.way &&
      accepted.person === device.person &&
      step.incident.roles.some((role) => role === device.role) &&
      roleMay(device.role, step.incident.minRole)
    );
  }
  return {
    accept(device: Device) {
      accepted = { person: device.person, way: device.way };
      expires = now() + step.incident.expiresInS * 1000;
    },
    forget(match: Partial<Device>) {
      if (accepted && (accepted.person === match.person || accepted.way === match.way)) accepted = undefined;
    },
    open(device: Device & { role: HomeRole }, ref: string): NotifyAlertOpenOutput {
      if (!bound(device, ref)) return { status: 'unknown' };
      delivered = true;
      const closed = answered === answer.action;
      const late = closed || now() >= expires;
      return {
        status: 'alert',
        alert: {
          incident: WINDOW_ALERT.incident,
          revision: closed ? 2 : 1,
          state: closed ? 'resolved' : 'open',
          title: step.title,
          says: step.says,
          urgency: closed ? 'normal' : 'urgent',
          expires: new Date(expires).toISOString(),
          late,
          answered: !!answered && !closed,
          actions:
            late || answered
              ? []
              : [
                  { id: 'acknowledge', label: 'Acknowledge' },
                  ...step.incident.actions
                    .filter((a) => roleMay(device.role, a.minRole))
                    .map(({ id, label }) => ({ id, label })),
                ],
        },
      };
    },
    delivered: () => delivered,
    reply(
      device: Device & { role: HomeRole },
      ref: string,
      action: string,
      link: boolean,
      quiet: NotifyQuietHours | null | undefined,
    ): NotifyAlertReplyOutput {
      if (!bound(device, ref)) return { status: 'refused', why: 'unknown' };
      const success = { status: 'answered', incident: WINDOW_ALERT.incident, revision: 1, action } as const;
      if (answered)
        return answered === action
          ? { ...success, again: true }
          : { status: 'refused', why: 'already_answered' };
      if (now() >= expires) return { status: 'refused', why: 'expired' };
      const offered = step.incident.actions.find((a) => a.id === action);
      if (!offered && action !== 'acknowledge') return { status: 'refused', why: 'unknown_action' };
      if (offered && !roleMay(device.role, offered.minRole)) return { status: 'refused', why: 'not_allowed' };
      answered = action;
      if (action === answer.action) {
        const why = !link ? 'held' : quietNow(quiet, now()) ? 'quiet_hours' : null;
        onAnswer({
          run: 'hn_windowreplyaaaaa',
          at: new Date(now()).toISOString(),
          because: { by: 'when', part: 'until', when: answer, reading: null },
          outcome: 'done',
          notMet: null,
          sent: [],
          notified: [{ to: resolved.to, title: resolved.title, urgent: false, reached: why ? 0 : 1, why }],
        });
      }
      return { ...success, again: false };
    },
  };
}

/** A router and keypad bound to one person. Giving consent never invents a report. */
export function demoInputs(ref: (source: string) => string, sharing: boolean, now: () => string) {
  const rows = INCIDENT_ALERT_CALL_EXAMPLES['presence.inputs'].output.inputs;
  const state: PresenceInputsOutput = {
    revision: 1,
    sharing,
    inputs: rows.map((r) => ({ ...r, ref: ref(r.kind), consent: 'pending', since: null, counts: false })),
  };
  const read = () => ({ ...state, inputs: state.inputs.map((r) => ({ ...r })) });
  return {
    read,
    share(enabled: boolean) {
      if (state.sharing === enabled) return;
      state.sharing = enabled;
      state.revision++;
      if (!enabled)
        for (const r of state.inputs) {
          r.consent = 'revoked';
          r.since = now();
          r.counts = false;
        }
    },
    set(input: PresenceInputsSetInput, changed: () => void): PresenceInputsSetOutput {
      const check = presenceInputsSetCheck(input, state);
      if (check.do === 'refuse') return { status: 'refused', why: check.why, revision: state.revision };
      if (check.do === 'change') {
        for (const row of state.inputs)
          if (row.ref === input.ref) {
            row.consent = check.to;
            row.since = now();
            row.counts = input.consent;
          }
        state.revision++;
        changed();
      }
      return { status: 'inputs', ...read() };
    },
  };
}
