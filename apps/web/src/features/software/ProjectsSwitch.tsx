/**
 * The projects switch, right under Software development's own (Whombat `docs/decisions/projects.md`): shown while
 * software development is on, or while projects are on so they can be turned off. Off, with a short line, where projects
 * can't run (a Whombat that doesn't get Beta updates). Updates optimistically and rolls back with a toast on failure.
 */
import { problemText, projectsSwitch, projectsSwitchText } from '@whombat/client';
import { useSetProjects, useTheAgent } from '@whombat/client/react';
import { useId, useState } from 'react';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import settings from '../settings/SettingsScreen.module.css';

export function ProjectsSwitch({
  burrow,
  software,
  projects,
  projectsAllowed,
}: {
  burrow: string;
  software: boolean;
  projects: boolean;
  projectsAllowed: boolean;
}) {
  const setProjects = useSetProjects(burrow);
  const toast = useToast();
  const { t, tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const ids = useId();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const state = projectsSwitch({ software, projects, projectsAllowed });
  if (!state.shown) return null;

  const text = projectsSwitchText(words.name, tag);
  const on = wanted ?? state.on;

  const toggle = async (next: boolean) => {
    if (busy || next === state.on) return;
    setBusy(true);
    setWanted(next);
    try {
      const result = await setProjects.mutateAsync({ params: { burrow }, body: { projects: next } });
      if (result.status !== 'ok')
        toast.show(result.status === 'blocked' ? result.message : problemText(null, undefined, tag));
    } catch (error) {
      toast.show(problemText(error, undefined, tag));
    } finally {
      setWanted(null);
      setBusy(false);
    }
  };

  return (
    <div className={settings.row} id="projects" data-projects-switch={on ? 'on' : 'off'}>
      <span className={settings.rowMain}>
        <label className={settings.rowTitle} htmlFor={`${ids}-projects`}>
          {text.label}
        </label>
        <span className={settings.rowMeta} id={`${ids}-hint`}>
          {state.allowed ? text.hint : t('sw.projectsNeedBeta')}
        </span>
      </span>
      <Toggle
        id={`${ids}-projects`}
        checked={on}
        disabled={busy || !state.allowed}
        aria-describedby={`${ids}-hint`}
        onCheckedChange={(next) => void toggle(next)}
      />
    </div>
  );
}
