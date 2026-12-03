/**
 * What Whombat watches for house automations, on a house automation's page: one switch per check (an automation failed,
 * an action was refused, a watering valve or siren didn't switch off), the same for every house automation. Only the
 * owner may read them (`house.automations.watch`), so for anyone else, or on a Whombat without them, the card isn't
 * there. A switch saves at once (`house.automations.setWatch`); a refusal says why in a toast.
 */
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useApiMutation } from '@whombat/client/react';
import { houseAutomationWords } from '@whombat/core';
import {
  api,
  type HouseAutomationsWatchResponse,
  type HouseAutomationWatchCheckId,
} from '@whombat/core/contracts';
import { useId, useState } from 'react';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useLocaleWords } from '../../i18n/words';
import styles from './Automations.module.css';
import house from './HouseAutomation.module.css';
import { useHouseAutomationsWatch } from './hooks';
import { errorWords, refusalText } from './useAutomationActions';

export function HouseWatchCard({ burrow }: { burrow: string }) {
  const words = useLocaleWords(houseAutomationWords);
  const titleId = useId();
  const toast = useToast();
  const qc = useQueryClient();
  const input = { params: { burrow } };
  const watch = useHouseAutomationsWatch(input, { retry: false });
  const set = useApiMutation(api.house['automations.setWatch']);
  const [busy, setBusy] = useState<HouseAutomationWatchCheckId | null>(null);
  // Refused (not the owner), not on this Whombat yet, or still on its way: nothing to show.
  if (!watch.data?.checks.length) return null;

  const change = (checkId: HouseAutomationWatchCheckId, on: boolean) => {
    setBusy(checkId);
    set.mutate(
      { params: { burrow }, body: { checkId, on } },
      {
        onSuccess: (res) => {
          if (res.status !== 'ok') return toast.show(refusalText(res));
          qc.setQueryData(
            queryKeys.endpoint(api.house['automations.watch'], input),
            (old: HouseAutomationsWatchResponse | undefined) =>
              old && {
                checks: old.checks.map((c) => (c.id === res.data.checkId ? { ...c, on: res.data.on } : c)),
              },
          );
        },
        onError: (err) => toast.show(errorWords(err)),
        onSettled: () => setBusy(null),
      },
    );
  };

  return (
    <section className={styles.section} aria-labelledby={titleId} data-house-watch="">
      <SectionLabel as="h2" id={titleId}>
        {words.watchTitle}
      </SectionLabel>
      <div className={styles.card}>
        <p className={house.watchNote}>{words.watchNote}</p>
        {watch.data.checks.map((c) => (
          <div key={c.id} className={house.watchRow} data-check={c.id}>
            <span id={`${titleId}-${c.id}`} className={house.watchName}>
              {c.title}
            </span>
            <Toggle
              size="sm"
              checked={c.on}
              disabled={busy !== null}
              aria-labelledby={`${titleId}-${c.id}`}
              onCheckedChange={(on) => change(c.id, on)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
