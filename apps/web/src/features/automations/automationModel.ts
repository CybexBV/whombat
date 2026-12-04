/**
 * Pure view model of the automations screens (Whombat docs/decisions/automation-chat.md; app automation-chat.md): labels
 * and tones for statuses and step states, and the overview's words. The list's rows and an automation's page are the
 * phone's too (`@whombat/client` automationView). Automations are made and changed by talking to the agent, so nothing
 * here edits a definition.
 */
import type { AutomationListRow } from '@whombat/client';
import {
  type AgentScheduleView,
  type Automation,
  type AutomationRunStatus,
  type AutomationStepState,
  daysAgo,
  formatClock,
  formatDate,
  formatShortWeekday,
  houseAutomationWhere,
  scheduleActions,
} from '@whombat/core';
import type { DotTone } from '../../components/StatusDot';
import { liveT } from '../../i18n/live';
import { currentLocale, type WebMessageKey, webTranslator } from '../../i18n/provider';

/**
 * A run's status and its colour. Red says something doesn't work now, so a failed run, or one that needs a look, is
 * `warn`: it happened, and the automation isn't broken for it. A finished run's page says how it went
 * (`automationRunLabel`: “Finished · worked”).
 */
/** A label read in the page's language when it is shown, beside its fixed colour. */
function liveLabel(key: WebMessageKey, tone: DotTone): { readonly label: string; tone: DotTone } {
  return {
    get label() {
      return liveT(key);
    },
    tone,
  };
}

export const RUN_STATUS: Record<AutomationRunStatus, { readonly label: string; tone: DotTone }> = {
  queued: liveLabel('automations.status.queued', 'mut'),
  running: liveLabel('automations.status.running', 'brand'),
  waiting: liveLabel('automations.status.waiting', 'warn'),
  paused: liveLabel('automations.status.paused', 'warn'),
  succeeded: liveLabel('automations.status.done', 'ok'),
  failed: liveLabel('automations.status.failed', 'warn'),
  cancelled: liveLabel('automations.status.stopped', 'mut'),
  skipped: liveLabel('automations.status.skipped', 'mut'),
  needs_review: liveLabel('automations.status.needsYou', 'warn'),
};

export const STEP_STATE: Record<AutomationStepState, { readonly label: string; tone: DotTone }> = {
  pending: liveLabel('automations.status.notYet', 'mut'),
  running: liveLabel('automations.status.running', 'brand'),
  waiting: liveLabel('automations.status.waiting', 'warn'),
  succeeded: liveLabel('automations.status.done', 'ok'),
  failed: liveLabel('automations.status.failed', 'bad'),
  skipped: liveLabel('automations.status.skipped', 'mut'),
  cancelled: liveLabel('automations.status.stopped', 'mut'),
  blocked: liveLabel('automations.status.blocked', 'bad'),
  uncertain: liveLabel('automations.status.uncertain', 'bad'),
};

export function runActive(status: AutomationRunStatus): boolean {
  return ['queued', 'running', 'waiting', 'paused', 'needs_review'].includes(status);
}

/* The list (docs/app/decisions/automation-page.md) ----------------------------------------------------------------- */

/** “Next run 09:00” today, “Next run Mon 09:00” this week, “Next run 3 Nov” later (AP-1084). */
export function nextRunWords(nextRunAt: string, now: Date, timeZone: string): string {
  const { t } = webTranslator(currentLocale());
  const days = -daysAgo(nextRunAt, now, timeZone);
  const clock = formatClock(nextRunAt, timeZone);
  if (days <= 0) return t('automations.nextRun', { when: clock });
  if (days < 7) {
    return t('automations.nextRun', {
      when: `${formatShortWeekday(nextRunAt, timeZone, currentLocale())} ${clock}`,
    });
  }
  return t('automations.nextRun', { when: formatDate(nextRunAt, timeZone, { now }, currentLocale()) });
}

/**
 * The list's rows with where each house automation runs (core `houseAutomationWhere`): its place and what is under way,
 * shown after On or Off; nothing for one that is off or a draft, nor for any other automation.
 */
export function houseRows<R extends AutomationListRow>(
  rows: readonly R[],
  automations: readonly Automation[],
  locale: string | undefined,
  agent: string,
): (R & { house?: readonly string[] })[] {
  const byId = new Map(automations.map((a) => [a.id, a]));
  return rows.map((row) => {
    const house = byId.get(row.id)?.house;
    return house ? { ...row, house: houseAutomationWhere(house, locale, agent).row } : row;
  });
}

/* The overview (docs/app/decisions/automation-chat.md) --------------------------------------------------------------- */

/** The page's words, with the agent's name. */
export function overviewWords(agentName: string) {
  const { t } = webTranslator(currentLocale());
  const agent = { agent: agentName };
  return {
    title: t('automations.page.title'),
    subtitle: t('automations.page.subtitle', agent),
    /** Over the field. */
    intro: t('automations.page.intro', agent),
    placeholder: t('automations.page.placeholder', agent),
    /** The field's words on a phone, where the whole sentence doesn't fit beside its buttons. */
    placeholderShort: t('automations.page.placeholderShort', agent),
    automations: t('automations.page.title'),
    onlyTellsYou: t('automations.page.onlyTellsYou'),
    loading: t('automations.page.loading'),
    emptyTitle: t('automations.page.emptyTitle'),
    empty: t('automations.page.empty', agent),
    emptyButton: t('automations.page.placeholderShort', agent),
    readFailed: t('automations.page.readFailed'),
    readFailedText: t('automations.page.readFailedText'),
    refreshFailed: t('automations.page.refreshFailed'),
    savedAt: (when: string) => t('automations.page.savedAt', { when }),
    tryAgain: t('common.tryAgain'),
    ask: t('automations.page.ask', agent),
    /** What “Ask Neo” puts in the field, unsent. */
    askText: t('automations.page.askText'),
    moreDetail: t('common.moreDetail'),
  };
}

/** The agent's schedules the overview lists: running, paused, or ended after 90 days (Resume renews it). */
export function listedSchedules(schedules: readonly AgentScheduleView[] | undefined): AgentScheduleView[] {
  return (schedules ?? []).filter((s) => s.status !== 'ended' || scheduleActions(s).resume);
}
