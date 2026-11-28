/**
 * How it's doing on the phone (docs/decisions/settings-pages.md; this-whombat-sections-android.md AP-1241…AP-1245): what
 * the shared Overview's lists are made from (`overviewInput`, from what the screens read), and where each NEEDS YOU step
 * and each AT A GLANCE row goes now that This Whombat's parts are pages of Settings — Backups, Sign-in and security
 * (your devices and passkeys), Updates and Help and about (the version and the licence, which Help and about shows). The
 * lists and every word are the shared model's (`whombatOverview`, `THIS_WHOMBAT_TEXT`). Pure.
 */

import { agentFallbackName, settingsPageWords } from '@whombat/client';
import {
  type PasskeySetupView,
  thisWhombatText,
  type WhombatAction,
  type WhombatItem,
  type WhombatOverview,
  type WhombatOverviewInput,
} from '@whombat/client/managed';
import type { ApplianceStatus, EndpointSummary } from '@whombat/client/session';

type Dot = 'ok' | 'warn' | 'bad' | 'mut';

/** Where on Sign-in and security a step lands (AP-1247). */
export type DevicesAt = 'passkeys';

/**
 * Where a NEEDS YOU button or an AT A GLANCE row goes: the recovery kit's flow, the passkey's touch for the backups
 * (run where it is tapped), or a page of Settings.
 */
export type WhombatStep =
  | { to: 'kit'; params?: undefined }
  | { to: 'passkey'; params?: undefined }
  | { to: 'WhombatBackups'; params?: { setUp: true } }
  | { to: 'SettingsSecurity'; params?: { at: DevicesAt } }
  | { to: 'SettingsUpdates'; params?: undefined }
  | { to: 'SettingsHelp'; params?: undefined };

/** The page an AT A GLANCE row opens: its part's, the update's Updates and the version's Help and about. */
export function glanceStep(item: Pick<WhombatItem, 'key' | 'part'>): WhombatStep | null {
  if (item.key === 'update') return { to: 'SettingsUpdates' };
  if (item.key === 'version') return { to: 'SettingsHelp' };
  switch (item.part) {
    case 'backups':
      return { to: 'WhombatBackups' };
    case 'devices':
      return { to: 'SettingsSecurity' };
    default:
      // The licence is Help and about's to show; the agent's access is the web's.
      return null;
  }
}

/**
 * What a NEEDS YOU button does (AP-1243): Set up backups opens Backups with the destination form open, Save a
 * recovery kit the kit's flow at once; the devices' steps open Devices, at PASSKEYS for setup.
 */
export function actionStep(action: WhombatAction): WhombatStep {
  switch (action) {
    case 'setUpBackups':
      return { to: 'WhombatBackups', params: { setUp: true } };
    case 'openBackups':
      return { to: 'WhombatBackups' };
    case 'saveKit':
      return { to: 'kit' };
    case 'openDevices':
      return { to: 'SettingsSecurity' };
    case 'setUpPasskey':
      return { to: 'passkey' };
  }
}

/** What the Overview read (AP-1241); each list is null until it answers, or when it can't be read. */
export interface OverviewFacts {
  status: ApplianceStatus;
  /** `endpoints.list`: your devices. */
  endpoints: readonly Pick<EndpointSummary, 'revocation'>[] | null;
  /** `passkeys.list`, read only where passkeys are offered (the Whombat has them and this phone can make them). */
  passkeys: PasskeySetupView | null;
  /** This app's version, for a Whombat without an update row. */
  app: string | null;
  timeZone?: string;
  locale?: string;
  /** The agent's name, for AT A GLANCE's lines (AP-4905, AP-4998); “your agent” where it isn't known. */
  agent?: string;
}

/** The shared Overview's input from what the phone read (AP-1241). */
export function overviewInput(f: OverviewFacts): WhombatOverviewInput {
  return {
    status: f.status,
    devices: f.endpoints ? f.endpoints.filter((e) => e.revocation === 'none').length : null,
    passkeys: f.passkeys,
    access: null,
    versions: f.app ? { app: f.app, runtime: f.status.appliance.runtimeVersion ?? null } : null,
    ...(f.timeZone ? { timeZone: f.timeZone } : {}),
    ...(f.locale ? { locale: f.locale } : {}),
    agent: f.agent ?? agentFallbackName(f.locale),
  };
}

/** A NEEDS YOU row on the phone: its dot, words, the button's label and where it goes. */
export interface NeedsRow {
  key: string;
  dot: Dot;
  title: string;
  meta: string | null;
  button: string;
  step: WhombatStep;
}

export function needsRows(overview: WhombatOverview, locale?: string | null): NeedsRow[] {
  const { actions } = thisWhombatText(locale);
  return overview.needsYou.flatMap((item) =>
    item.action
      ? [
          {
            key: item.key,
            dot: item.dot,
            title: item.title,
            meta: item.meta ?? null,
            button: item.actionLabel ?? actions[item.action],
            step: actionStep(item.action),
          },
        ]
      : [],
  );
}

/** An AT A GLANCE row on the phone: a link to the page it is about, read as its title and line. */
export interface GlanceRow {
  key: string;
  dot: Dot | null;
  title: string;
  meta: string | null;
  label: string;
  step: WhombatStep;
}

/**
 * The AT A GLANCE rows (AP-1244): the shared ones the phone has a page for, each opening it. The update's row is named
 * after Updates and the version's after Help and about, where they are now (the shared row says “About”).
 */
export function glanceRows(overview: WhombatOverview, locale?: string | null): GlanceRow[] {
  const pages = settingsPageWords('', locale);
  return overview.glance.flatMap((item) => {
    const step = glanceStep(item);
    if (!step) return [];
    const title =
      step.to === 'SettingsUpdates'
        ? pages.updates.title
        : step.to === 'SettingsHelp'
          ? pages.help.title
          : item.title;
    const meta = item.meta ?? null;
    return [{ key: item.key, dot: item.dot, title, meta, label: glanceLabel(title, meta), step }];
  });
}

/** A glance row's TalkBack name: its title and line (“Backed up, Last backup 3 hours ago”). */
export function glanceLabel(title: string, meta: string | null | undefined): string {
  return meta ? `${title}, ${meta}` : title;
}

/** What a diagnostics scope holds, in the app's plain words (AP-1249); the contract's list only for a newer scope. */
export function diagnosticScopeLine(scope: string, contract: string, locale?: string | null): string {
  return thisWhombatText(locale).diagnostics.scopes[scope] ?? contract;
}
