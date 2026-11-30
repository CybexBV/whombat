/**
 * The “Use Digger” switch on Settings → AI and model → AI on this Whombat (`docs/decisions/digger.md`):
 * shown while the Whombat follows Beta or while Digger is already on so Production boxes can turn it off.
 * Uses Settings' switch-row card and `<Toggle>`, updates optimistically, and rolls back with a toast on failure.
 */
import { useQuery } from '@tanstack/react-query';
import { diggerSwitch, diggerSwitchText, problemText } from '@whombat/client';
import { readUpdatesChannel } from '@whombat/client/managed';
import { useMyRole, useSetDiggerAllTurns, useSetDiggerNewChats, useTheAgent } from '@whombat/client/react';
import type { Burrow } from '@whombat/core';
import { useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import styles from '../settings/SettingsScreen.module.css';

export function DiggerSection({
  burrow,
  burrowView,
}: {
  burrow: string;
  burrowView: Pick<Burrow, 'diggerNewChats' | 'diggerAllTurns'>;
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
  const setAllTurns = useSetDiggerAllTurns(burrow);
  const setNewChats = useSetDiggerNewChats(burrow);
  const toast = useToast();
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const ids = useId();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const state = diggerSwitch({
    burrow: burrowView,
    channel: channel.data?.channel ?? null,
    canManage,
  });
  if (!state.shown) return null;

  const text = diggerSwitchText(words.name, tag);
  const on = wanted ?? state.on;

  const toggle = async (next: boolean) => {
    if (busy || next === state.on) return;
    setBusy(true);
    setWanted(next);
    try {
      for (const call of state.calls) {
        const result =
          call.endpoint === 'burrows.setDiggerAllTurns'
            ? await setAllTurns.mutateAsync({ params: { burrow }, body: call.body })
            : await setNewChats.mutateAsync({ params: { burrow }, body: call.body });
        if (result.status !== 'ok') {
          toast.show(result.status === 'blocked' ? result.message : problemText(null, undefined, tag));
          return;
        }
      }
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
      id="digger"
      data-digger-switch={on ? 'on' : 'off'}
    >
      <div className={styles.card}>
        <div className={cx(styles.row, styles.lastRow)}>
          <span className={styles.rowMain}>
            <label className={styles.rowTitle} htmlFor={`${ids}-digger`}>
              {text.label}
            </label>
            <span className={styles.rowMeta} id={`${ids}-hint`}>
              {text.hint}
            </span>
          </span>
          <Toggle
            id={`${ids}-digger`}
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
