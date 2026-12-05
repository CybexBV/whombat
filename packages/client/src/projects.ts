/**
 * The projects switch in Settings → AI and model → AI on this Whombat (Whombat `docs/decisions/projects.md`): shown to
 * the owner while the Whombat follows Beta (`development`), or while projects are already on so a box that moved to
 * Production can still turn them off. Web only for now. Pure.
 */
import { projectsOn } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { SETTINGS_AREA_WORDS } from './i18n/messages/chatWork/settings';

export interface ProjectsSwitchState {
  shown: boolean;
  on: boolean;
}

export function projectsSwitch(input: {
  burrow: { projects?: boolean | null } | null | undefined;
  channel: 'production' | 'development' | null | undefined;
  canManage?: boolean;
}): ProjectsSwitchState {
  const on = projectsOn(input.burrow);
  const shown = (input.canManage ?? true) && (input.channel === 'development' || on);
  return { shown, on };
}

/** Copy for the projects switch, with the assistant's name, in the requested locale. */
export function projectsSwitchText(
  assistant: string,
  locale?: string | null,
): { label: string; hint: string } {
  const w = clientTree(locale, SETTINGS_AREA_WORDS).projects;
  return { label: interpolate(w.label, { assistant }), hint: interpolate(w.hint, { assistant }) };
}
