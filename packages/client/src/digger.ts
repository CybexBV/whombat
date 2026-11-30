/**
 * The Digger switch in Settings → AI and model → AI on this Whombat (`docs/decisions/digger.md`):
 * shown to people who may manage this Whombat while it follows Beta (`development`), or while
 * Digger is already on so Production boxes can still turn it off. Switching on turns on every
 * supported turn (`burrows.setDiggerAllTurns`); switching off turns off `diggerAllTurns` and, when
 * the pilot switch is also on, `diggerNewChats`. Shared by the web and phone apps. Pure.
 */
import { diggerAllTurnsOn, diggerNewChatsOn } from '@whombat/core/domain';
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
  /** Whether the switch reads on (either Digger setting is on). */
  on: boolean;
  /** The burrow calls to make in order when the person toggles the switch from its current state. */
  calls: readonly DiggerSwitchCall[];
}

/**
 * Visibility, current state and endpoint calls for the “Use Digger” switch.
 */
export function diggerSwitch(input: DiggerSwitchInput): DiggerSwitchState {
  const newChats = diggerNewChatsOn(input.burrow);
  const allTurns = diggerAllTurnsOn(input.burrow);
  const on = newChats || allTurns;
  const canManage = input.canManage ?? true;
  const shown = canManage && (input.channel === 'development' || on);
  if (!shown) return { shown: false, on, calls: [] };
  if (!on) {
    return {
      shown: true,
      on: false,
      calls: [{ endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: true } }],
    };
  }
  const calls: DiggerSwitchCall[] = [
    { endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } },
  ];
  if (newChats) {
    calls.push({ endpoint: 'burrows.setDiggerNewChats', body: { diggerNewChats: false } });
  }
  return { shown: true, on: true, calls };
}

/** Copy for the Digger switch, with the assistant's name interpolated, in the requested locale. */
export function diggerSwitchText(assistant: string, locale?: string | null): { label: string; hint: string } {
  const w = clientTree(locale, SETTINGS_AREA_WORDS).digger;
  return {
    label: w.label,
    hint: interpolate(w.hint, { assistant }),
  };
}
