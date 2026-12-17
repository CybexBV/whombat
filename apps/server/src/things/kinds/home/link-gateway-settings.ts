/**
 * The backup internet's two settings on the Link Gateway Pixel: on or off, and a monthly limit. They change only while
 * Whombat holds the Pixel's lease, each change is read back from what the service saved, and each can be put back.
 */
import {
  LINK_GATEWAY_BUDGET_CHOICES,
  LINK_GATEWAY_TOOLS,
  type LinkGatewayFailover,
  type ThingPageTab,
  type ThingSetting,
} from '@whombat/core';
import { assistantCalled } from '../../../home/assistant-name';
import { ApiError, badRequest, conflict } from '../../../lib/errors';
import { LinkGatewayControlFailure } from '../../../link-gateway/control';
import { backupText, budgetText, LINK_GATEWAY_CALL_WORDS, unreadText } from '../../../link-gateway/words';
import { loadAgentRow } from '../../../read/principals';
import { clip } from '../../words';
import type { KindAction, KindActionCtx, KindActionInput, KindActionWords, KindSettings } from '../registry';
import {
  changedWords,
  SERVICE_SETTINGS_TAB_KEY,
  type SettingChange,
  sameValue,
  settingChanges,
  settingsTabStub,
} from '../settings';
import type { KindCtx } from '../types';
import { controlError, gatewayFeedback, linkOf, restoreStatus, statusNow } from './link-gateway-actions';
import { NOT_NOW } from './link-gateway-buttons';
import { mb, sharesWifi } from './link-gateway-notices';
import { LINK_GATEWAY_NAME, pageRead, unreadOf } from './link-gateway-read';
import { button } from './shapes';

type BackupSetting = 'backup' | 'budget';
/** The monthly limits offered, in MiB; “none” is no limit. */
const BUDGETS = LINK_GATEWAY_BUDGET_CHOICES;
const NO_LIMIT = 'none';
type BudgetValue = number | typeof NO_LIMIT;

const NOT_PAIRED_TEXT =
  'Whombat isn’t paired with the Pixel just now, so it can’t change the backup. Look at the phone first.';

export const SETTING_LABELS: Record<BackupSetting, string> = {
  backup: 'Backup internet',
  budget: 'Monthly limit',
};
const SETTING_HELP: Record<BackupSetting, string> = {
  backup:
    'When this Whombat’s own internet is down, it goes online through the Pixel’s mobile data. Only this Whombat, never your whole network.',
  budget: 'The most mobile data the backup may use in a month. At the limit it waits until the next month.',
};
/** While the Pixel shares the home's Wi-Fi, the backup can't take over yet: the settings say so beside the switch. */
export const WIFI_STANDBY_HINT =
  'Sharing Wi-Fi is normal. During an outage, backup can start once Android switches the Pixel to mobile data.';

const budgetOf = (f: Pick<LinkGatewayFailover, 'budget_mb'>): BudgetValue => f.budget_mb ?? NO_LIMIT;
const budgetWords = (v: BudgetValue) => (v === NO_LIMIT ? 'No limit' : budgetText(v));
const settingWords = (target: BackupSetting, v: boolean | BudgetValue) =>
  target === 'backup' ? (v ? 'On' : 'Off') : budgetWords(v as BudgetValue);

/** The limits to choose from, with the Pixel's own when it is none of them. */
function budgetChoices(current: BudgetValue): { value: BudgetValue; label: string }[] {
  const choices: { value: BudgetValue; label: string }[] = [
    { value: NO_LIMIT, label: 'No limit' },
    ...BUDGETS.map((n) => ({ value: n, label: budgetText(n) })),
  ];
  return choices.some((c) => c.value === current)
    ? choices
    : [...choices, { value: current, label: budgetWords(current) }];
}

/** The value a press asks for; Put it back's (`expect` set) any value the contract takes. */
function wantedSetting(
  target: BackupSetting,
  input: KindActionInput,
  current: BudgetValue,
): boolean | BudgetValue {
  const raw = input.value;
  if (raw === undefined) throw badRequest(`What should ${SETTING_LABELS[target].toLowerCase()} be?`);
  if (target === 'backup') {
    if (typeof raw !== 'boolean') throw badRequest('The backup internet is on or off.');
    return raw;
  }
  if (raw === NO_LIMIT) return NO_LIMIT;
  const n = typeof raw === 'number' ? raw : Number.NaN;
  const offered = budgetChoices(current).some((c) => c.value === n);
  if (Number.isInteger(n) && n >= 1 && n <= 1_000_000 && (offered || input.expect !== undefined)) return n;
  throw badRequest('Link Gateway can’t set that monthly limit from here.');
}

function settingTarget(input: KindActionInput): BackupSetting {
  if (input.target === 'backup' || input.target === 'budget') return input.target;
  throw badRequest('Link Gateway has no such setting here.');
}

/** Changes one of the backup's settings while Whombat holds the lease, and reads back what the service saved. */
const backupSetting: KindAction = async (ctx, input) => {
  const target = settingTarget(input);
  const link = linkOf(ctx);
  const before =
    input.pixelPairing === undefined
      ? await statusNow(link)
      : await restoreStatus(ctx, link, 'setting', input);
  if (before.lease.state !== 'active') throw conflict(NOT_PAIRED_TEXT);
  const f = before.failover;
  const old = target === 'backup' ? f.enabled : budgetOf(f);
  const value = wantedSetting(target, input, budgetOf(f));
  const label = SETTING_LABELS[target];
  if (input.expect !== undefined && !sameValue(old, input.expect))
    throw conflict(`${label} was changed again since, so Whombat won’t put it back.`);
  if (sameValue(old, value))
    return {
      message: `${label} is already set to “${settingWords(target, old)}”.`,
      title: `${label} on the Pixel`,
      unchanged: true,
    };
  const failover =
    target === 'backup'
      ? { enabled: value as boolean, budget_mb: f.budget_mb }
      : { enabled: f.enabled, budget_mb: value === NO_LIMIT ? null : (value as number) };
  let saved: LinkGatewayFailover;
  try {
    saved = (await link.control('settings', { failover })).failover;
  } catch (err) {
    if (err instanceof LinkGatewayControlFailure && err.mayHaveActed)
      return {
        message: `Whombat couldn’t check whether the ${label.toLowerCase()} changed to “${settingWords(target, value)}”.`,
        title: `Asked to set ${label.toLowerCase()} to ${settingWords(target, value)} (not checked)`,
        changeKind: 'link_gateway_setting_unconfirmed',
        uncertain: true,
      };
    throw controlError(err);
  }
  const now = target === 'backup' ? saved.enabled : budgetOf(saved);
  if (!sameValue(now, value))
    throw new ApiError(
      'unavailable',
      `The change didn’t take. ${label} is still set to “${settingWords(target, now)}”.`,
    );
  return {
    message: backupText(saved.enabled, saved.budget_mb),
    title: clip(
      `Changed ${label.toLowerCase()} from ${settingWords(target, old)} to ${settingWords(target, value)}`,
      200,
    ),
    changeKind: `setting.${target}`,
    detail: settingWords(target, old),
    undo: { target, value: old, expect: value },
  };
};

async function describeBackup(ctx: KindActionCtx, input: KindActionInput): Promise<KindActionWords | null> {
  let target: BackupSetting;
  try {
    target = settingTarget(input);
  } catch {
    return null;
  }
  if (input.value === undefined) return null;
  const f = await linkOf(ctx)
    .control('status', {})
    .then((s) => s.failover)
    .catch(() => null);
  let value: boolean | BudgetValue;
  try {
    value = wantedSetting(target, input, f ? budgetOf(f) : NO_LIMIT);
  } catch (err) {
    return {
      title: 'Change the backup internet',
      lines: [],
      refused: err instanceof Error ? err.message : NOT_NOW,
    };
  }
  const old = f ? (target === 'backup' ? f.enabled : budgetOf(f)) : undefined;
  const note =
    target === 'backup'
      ? LINK_GATEWAY_CALL_WORDS.note?.(LINK_GATEWAY_TOOLS.backup, { enabled: value })
      : null;
  return {
    title: 'Change the backup internet',
    lines: [
      clip(
        `${SETTING_LABELS[target]}: ${old !== undefined ? `${settingWords(target, old)} → ` : ''}${settingWords(target, value)}`,
        120,
      ),
      ...(note ? [note] : []),
    ],
  };
}

/** The settings tab: the backup's switch and limit, which change only while Whombat holds the lease. */
async function backupTab(ctx: KindCtx): Promise<ThingPageTab> {
  const { services, row, now } = ctx;
  const [read, changed, agent] = await Promise.all([
    pageRead(services, row),
    settingChanges(services, ctx.burrowId, row.id, now).catch(() => new Map<string, SettingChange>()),
    loadAgentRow(services.db, ctx.burrowId).catch(() => undefined),
  ]);
  const tab = { key: SERVICE_SETTINGS_TAB_KEY, label: settingsTabStub(LINK_GATEWAY_NAME).label };
  if (!read.ok)
    return {
      ...tab,
      panels: [
        {
          kind: 'text',
          id: 'settings-unread',
          title: 'Backup internet',
          body: clip(unreadText(unreadOf(read.error)), 280),
        },
      ],
    };
  const s = read.value;
  const paired = s.lease.state === 'active';
  const assistant = assistantCalled(agent?.name);
  const who = { row };
  const changedOf = (id: BackupSetting) => {
    const c = changed.get(id);
    return c ? { changed: changedWords(c, assistant, now, ctx.timeZone) } : {};
  };
  const f = s.failover;
  const budget = budgetOf(f);
  const offRisk = f.state === 'active';
  const onWifi =
    f.enabled && f.state === 'standby' && f.readiness === 'checking' && sharesWifi(s.phone.report ?? null);
  const rows: ThingSetting[] = [
    {
      id: 'backup',
      label: SETTING_LABELS.backup,
      help: clip(SETTING_HELP.backup, 200),
      value: f.enabled ? 'On' : 'Off',
      ...changedOf('backup'),
      ...(paired
        ? {
            on: f.enabled,
            toggle: button(who, {
              action: 'setting',
              target: 'backup',
              label: SETTING_LABELS.backup,
              ...(offRisk
                ? {
                    confirm: {
                      title: 'Turn off the backup internet?',
                      body: 'This Whombat is online through the Pixel now. It goes offline until its own internet is back.',
                      button: 'Turn off',
                    },
                  }
                : {}),
            }),
          }
        : {}),
    },
    {
      id: 'budget',
      label: SETTING_LABELS.budget,
      help: clip(SETTING_HELP.budget, 200),
      value: budgetWords(budget),
      ...changedOf('budget'),
      ...(paired
        ? {
            choose: {
              button: button(who, { action: 'setting', target: 'budget', label: 'Change' }),
              current: budget,
              help: clip(SETTING_HELP.budget, 200),
              hint: clip(`It used ${mb(f.used_mb)} this month.`, 200),
              choices: budgetChoices(budget),
            },
          }
        : {}),
    },
  ];
  const hint = !paired
    ? 'Paired with the Pixel, Whombat can change these.'
    : onWifi
      ? WIFI_STANDBY_HINT
      : null;
  return {
    ...tab,
    panels: [
      {
        kind: 'text',
        id: 'settings-intro',
        place: 'top',
        body: paired
          ? `Whombat switches to the Pixel by itself when its own internet goes down, and back when it returns. Change it here, or ask ${assistant} to do it for you.`
          : 'Whombat can change these only while it’s paired with the Pixel. Look at the phone on the Summary first.',
      },
      {
        kind: 'settings',
        id: 'settings-backup',
        place: 'main',
        title: 'Backup internet',
        rows,
        ...(hint ? { hint } : {}),
        ask: { questions: ['Is the backup internet ready?', 'How much mobile data did the backup use?'] },
      },
    ],
  };
}

export const BACKUP_SETTINGS: KindSettings = {
  name: LINK_GATEWAY_NAME,
  tab: backupTab,
  action: gatewayFeedback(backupSetting),
  describe: describeBackup,
};
