/**
 * The projects switch on Settings → AI and model → AI on this Whombat (`docs/decisions/projects.md`): shown to the
 * owner while the Whombat follows Beta, or while projects are already on so a Production box can turn them off.
 * Uses Settings' switch-row card and `<Toggle>`, updates optimistically, and rolls back with a toast on failure.
 */
import { useQuery } from '@tanstack/react-query';
import { problemText, projectsSwitch, projectsSwitchText } from '@whombat/client';
import { readUpdatesChannel } from '@whombat/client/managed';
import { useMyRole, useSetProjects, useTheAgent } from '@whombat/client/react';
import type { Burrow } from '@whombat/core';
import { useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import styles from '../settings/SettingsScreen.module.css';

export function ProjectsSection({
  burrow,
  burrowView,
}: {
  burrow: string;
  burrowView: Pick<Burrow, 'projects'>;
}) {
  const { managed, session } = useAppServices();
  const role = useMyRole(burrow);
  const canManage = role.known && role.role === 'owner';
  const channel = useQuery({
    queryKey: ['whombat', 'updates.channel'],
    queryFn: () => readUpdatesChannel(session),
    enabled: Boolean(managed) && canManage,
    refetchOnMount: 'always',
    retry: false,
  });
  const setProjects = useSetProjects(burrow);
  const toast = useToast();
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const ids = useId();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const state = projectsSwitch({ burrow: burrowView, channel: channel.data?.channel ?? null, canManage });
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
    <section
      className={styles.section}
      aria-label={text.label}
      id="projects"
      data-projects-switch={on ? 'on' : 'off'}
    >
      <div className={styles.card}>
        <div className={cx(styles.row, styles.lastRow)}>
          <span className={styles.rowMain}>
            <label className={styles.rowTitle} htmlFor={`${ids}-projects`}>
              {text.label}
            </label>
            <span className={styles.rowMeta} id={`${ids}-hint`}>
              {text.hint}
            </span>
          </span>
          <Toggle
            id={`${ids}-projects`}
            checked={on}
            disabled={busy}
            aria-describedby={`${ids}-hint`}
            onCheckedChange={(next) => void toggle(next)}
          />
        </div>
      </div>
    </section>
  );
}
