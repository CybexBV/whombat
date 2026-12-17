/** Incident choices shared by both automation editors. */
import { INCIDENT_ACKNOWLEDGE, type IncidentChange } from '@whombat/home-api/v2';
import type { HomeDoForm, HomeIncidentForm, HomeRuleForm } from './ruleForm';

type NotifyForm = Extract<HomeDoForm, { do: 'notify' }>;

/** The messages of a form that are incident alerts, Do's first, then Undo later's. */
function alertSteps(
  form: Pick<HomeRuleForm, 'do' | 'until'>,
): (NotifyForm & { incident: HomeIncidentForm })[] {
  return [...form.do, ...(form.until?.do ?? [])].filter(
    (s): s is NotifyForm & { incident: HomeIncidentForm } => s.do === 'notify' && !!s.incident,
  );
}

/** One alert of a rule, as the editors offer it to pick: for another message of it, or for a start on its answers. */
export interface HomeRuleAlert {
  key: string;
  /** The title of its first message, which people read as its name; empty while they type one. */
  title: string;
  /** Whether a start may wait for an answer to it: one of its messages opens or updates it. */
  answerable: boolean;
  /**
   * The answers its opening and updating messages offer, each once: `acknowledge` first (`label` null, the editors
   * say it), then the rule's own with the first label they have.
   */
  answers: { id: string; label: string | null }[];
}

/** The alerts of a form, each once, in the order their first message comes. */
export function homeRuleAlerts(form: Pick<HomeRuleForm, 'do' | 'until'>): HomeRuleAlert[] {
  const out = new Map<string, HomeRuleAlert>();
  for (const step of alertSteps(form)) {
    const i = step.incident;
    let alert = out.get(i.key);
    if (!alert) {
      alert = { key: i.key, title: step.title.trim(), answerable: false, answers: [] };
      out.set(i.key, alert);
    }
    if (!alert.title) alert.title = step.title.trim();
    // A resolution offers no answers, so a start can't wait for one.
    if (i.change === 'resolved') continue;
    alert.answerable = true;
    if (!alert.answers.some((a) => a.id === INCIDENT_ACKNOWLEDGE))
      alert.answers.unshift({ id: INCIDENT_ACKNOWLEDGE, label: null });
    for (const a of i.actions)
      if (!alert.answers.some((x) => x.id === a.id)) alert.answers.push({ id: a.id, label: a.label.trim() });
  }
  return [...out.values()];
}

/** Words of a title as a key: plain letters and digits joined by `_`, never empty. */
function keyWords(title: string): string {
  return (
    title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 56)
      .replace(/_+$/, '') || 'alert'
  );
}

/** A key for a new alert of the form: from its message's title, once in the rule. */
export function homeNewIncidentKey(form: Pick<HomeRuleForm, 'do' | 'until'>, title: string): string {
  const taken = new Set(alertSteps(form).map((s) => s.incident.key));
  const base = keyWords(title);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/**
 * An id for a new answer: once in the whole rule, so a start waiting for it hears only that answer, and kept when the
 * person changes its label, so the start keeps hearing it.
 */
export function homeNewAlertAnswerId(form: Pick<HomeRuleForm, 'do' | 'until'>): string {
  const taken = new Set(alertSteps(form).flatMap((s) => s.incident.actions.map((a) => a.id)));
  let n = 1;
  while (taken.has(`answer_${n}`)) n++;
  return `answer_${n}`;
}

/**
 * A message made an alert: a new alert of the rule that opens, waits for quiet hours, reaches everyone it names who is
 * at least a member, offers only an acknowledgement and whose answers work for an hour. The editors show each of these,
 * so the person sees what is kept.
 */
export function homeBlankIncident(form: Pick<HomeRuleForm, 'do' | 'until'>, title: string): HomeIncidentForm {
  return {
    key: homeNewIncidentKey(form, title),
    change: 'open',
    quiet: 'respect',
    roles: null,
    minRole: 'member',
    actions: [],
    expiresInS: 3600,
  };
}

/** An alert part with another change: a resolution offers no answers. */
export function homeIncidentWithChange(incident: HomeIncidentForm, change: IncidentChange): HomeIncidentForm {
  return { ...incident, change, actions: change === 'resolved' ? [] : incident.actions };
}
