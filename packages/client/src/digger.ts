/**
 * The Digger switch in Settings → AI and model → AI on this Whombat (`docs/decisions/digger.md`):
 * Digger is now the default engine for everyone, so the Beta opt-in switch stays hidden on both
 * the web and phone apps (`shown: false`, `on: true`). Legacy types and helpers remain exported
 * for backward compatibility. Pure.
 */
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { SETTINGS_AREA_WORDS } from './i18n/messages/chatWork/settings';

export type DiggerSwitchCall =
  | { endpoint: 'burrows.setDiggerAllTurns'; body: { diggerAllTurns: boolean } }
  | { endpoint: 'burrows.setDiggerNewChats'; body: { diggerNewChats: boolean } };

export interface DiggerSwitchInput {
  /** The burrow's Digger settings (from bootstrap or `burrows.get`). */
  burrow: { diggerNewChats?: boolean | null; diggerAllTurns?: boolean | null } | null | undefined;
  /** The box's update channel (`development` is Beta, `production` is Production); null/undefined while unknown. */
  channel: 'production' | 'development' | null | undefined;
  /** Whether the viewer may manage this Whombat (holds the manage key). Defaults to true. */
  canManage?: boolean;
}

export interface DiggerSwitchState {
  /** Whether the switch row shows on AI on this Whombat. */
  shown: boolean;
  /** Whether Digger is active (always true now that Digger is the default for everyone). */
  on: boolean;
  /** The burrow calls to make in order when the person toggles the switch from its current state. */
  calls: readonly DiggerSwitchCall[];
}

/**
 * Visibility, current state and endpoint calls for the retired Beta “Use Digger” switch.
 */
export function diggerSwitch(_input: DiggerSwitchInput): DiggerSwitchState {
  return { shown: false, on: true, calls: [] };
}

/** Copy for the Digger switch, with the assistant's name interpolated, in the requested locale. */
export function diggerSwitchText(assistant: string, locale?: string | null): { label: string; hint: string } {
  const w = clientTree(locale, SETTINGS_AREA_WORDS).digger;
  return {
    label: w.label,
    hint: interpolate(w.hint, { assistant }),
  };
}
