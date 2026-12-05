/**
 * The projects switch on Settings → Software development (Whombat `docs/decisions/projects.md`, `software.md`): shown to
 * the owner while software development is on, or while projects are on so they can still be turned off. It can be
 * turned on only where projects may run (a Whombat that gets Beta updates). Web only for now. Pure.
 */
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { SETTINGS_AREA_WORDS } from './i18n/messages/chatWork/settings';

export interface ProjectsSwitchState {
  shown: boolean;
  on: boolean;
  /** It can be switched now: projects may run here, or they are on and can be turned off. */
  allowed: boolean;
}

export function projectsSwitch(input: {
  /** Software development is on. */
  software: boolean;
  /** Projects are on. */
  projects: boolean;
  /** Projects may be turned on here (`software.get`'s `projectsAllowed`). */
  projectsAllowed: boolean;
  canManage?: boolean;
}): ProjectsSwitchState {
  const on = input.projects;
  const shown = (input.canManage ?? true) && (input.software || on);
  return { shown, on, allowed: input.projectsAllowed || on };
}

/** Copy for the projects switch, with the assistant's name, in the requested locale. */
export function projectsSwitchText(
  assistant: string,
  locale?: string | null,
): { label: string; hint: string } {
  const w = clientTree(locale, SETTINGS_AREA_WORDS).projects;
  return { label: interpolate(w.label, { assistant }), hint: interpolate(w.hint, { assistant }) };
}
