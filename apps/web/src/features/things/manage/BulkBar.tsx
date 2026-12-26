/**
 * The selection bar of the guest tables (ported from Rackoon's `BulkBar`): “3 selected: Start · Shut down · Restart ·
 * Stop… · Clear”. Everything but Start is asked first with the guests' names; the actions run three at a time and end
 * in one toast (`@whombat/client/hosts`' `bulkPlan`, `bulkDoneText`).
 */
import {
  BULK_KINDS,
  type BulkGuest,
  type BulkKind,
  type BulkPlan,
  bulkConfirms,
  bulkDoneText,
  bulkPlan,
  bulkQuestion,
  bulkWords,
  commitOutcomeText,
  hostErrorInfo,
  isDestructiveAction,
  runLimited,
} from '@whombat/client/hosts';
import { useHostsChange } from '@whombat/client/hosts/react';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../../components/cx';
import { useToast } from '../../../components/Toast';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import wc from '../HostFleet.module.css';
import { MaintenanceDialog } from './MaintenanceDialog';

/** Names listed in the question; the rest are counted. */
const SHOWN = 12;

export function BulkBar({
  burrow,
  items,
  withServer = false,
  onClear,
}: {
  burrow: string;
  items: readonly BulkGuest[];
  /** Name the server beside each guest (the fleet's list). */
  withServer?: boolean;
  onClear: () => void;
}) {
  const { t } = useWebI18n();
  const change = useHostsChange(api.hosts.guestAction);
  const toast = useToast();
  const [ask, setAsk] = useState<{ kind: BulkKind; plan: BulkPlan } | null>(null);
  const label = (x: BulkGuest) => (withServer ? `${x.guest.name} on ${x.server}` : x.guest.name);

  const run = async (kind: BulkKind, plan: BulkPlan) => {
    setAsk(null);
    onClear();
    const failed: { name: string; message: string }[] = [];
    await runLimited(plan.run, 3, async ({ item, action }) => {
      try {
        const r = await change.mutateAsync({
          params: { burrow, serverId: item.server, guestId: item.guest.id },
          body: { action, ...(isDestructiveAction(action) ? { confirm: true } : {}) },
        });
        if (r.status !== 'ok')
          failed.push({ name: label(item), message: commitOutcomeText(r, currentLocale()) ?? '' });
      } catch (err) {
        failed.push({ name: label(item), message: hostErrorInfo(err, currentLocale()).message });
      }
    });
    toast.show(
      bulkDoneText(kind, plan.run.length, failed, currentLocale()),
      failed.length ? { duration: 12_000 } : undefined,
    );
  };

  const choose = (kind: BulkKind) => {
    const plan = bulkPlan(kind, items);
    if (!plan.run.length) return;
    if (bulkConfirms(kind)) setAsk({ kind, plan });
    else void run(kind, plan);
  };

  const q = ask ? bulkQuestion(ask.kind, ask.plan.run.length, currentLocale()) : null;
  return (
    <>
      {items.length ? (
        <fieldset className={wc.wcBulk} aria-label={t('bulk.selectedGuests')}>
          <b aria-live="polite">{t('bulk.selected', { n: items.length })}</b>
          {BULK_KINDS.map((k) => {
            const n = bulkPlan(k, items).run.length;
            return (
              <button
                key={k}
                type="button"
                className={cx(wc.wcBulkBtn, k === 'stop' && n > 0 && wc.wcBulkSerious)}
                aria-disabled={n === 0 || undefined}
                title={
                  n === 0
                    ? bulkWords(currentLocale())[k].none
                    : n < items.length
                      ? liveT('srv.forNOfThem', { n })
                      : undefined
                }
                onClick={() => choose(k)}
              >
                {bulkWords(currentLocale())[k].label}
              </button>
            );
          })}
          <button type="button" className={cx(wc.wcBulkBtn, wc.wcBulkClear)} onClick={onClear}>
            {liveT('srv.clear')}
          </button>
        </fieldset>
      ) : null}
      <MaintenanceDialog
        burrow={burrow}
        targets={ask?.plan.run.map(({ item }) => ({ serverId: item.server, guestId: item.guest.id })) ?? []}
        open={ask !== null}
        title={q?.title ?? ''}
        body={q?.body}
        confirm={q?.action ?? ''}
        serious={ask?.kind === 'stop'}
        onConfirm={() => ask && void run(ask.kind, ask.plan)}
        onClose={() => setAsk(null)}
      >
        {ask ? (
          <>
            <ul className={wc.wcNames} aria-label={liveT('srv.guests')}>
              {ask.plan.run.slice(0, SHOWN).map(({ item }) => (
                <li key={`${item.server}/${item.guest.id}`}>{label(item)}</li>
              ))}
              {ask.plan.run.length > SHOWN ? (
                <li>{liveT('srv.andNMore', { n: ask.plan.run.length - SHOWN })}</li>
              ) : null}
            </ul>
            {ask.plan.skipped.length ? (
              <p className={wc.wcNote}>
                {ask.plan.skipped.length === 1
                  ? liveT('srv.1SelectedGuestIsLeftOut')
                  : liveT('srv.nSelectedGuestsAreLeftOut', { n: ask.plan.skipped.length })}
              </p>
            ) : null}
          </>
        ) : null}
      </MaintenanceDialog>
    </>
  );
}
