/** The car charger's answers in a Home box's query cache (Home API 2.51). */
import type { QueryClient } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import type { HomeCallOutput } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';

export type ChargerAnswer = HomeCallOutput<'charger'>;

export const CHARGER_READS = [QUERY_ROOT, 'homeBox', { call: 'charger' }] as const;

/** Whether a live value says a charger on the screen now does something else than its last answer. */
export function chargerStateChanged(
  qc: QueryClient,
  changes: readonly { value: string; reading: Reading | null }[],
): boolean {
  const shown = qc
    .getQueriesData<ChargerAnswer>({ queryKey: CHARGER_READS })
    .flatMap(([, answer]) => (answer?.charger ? [answer.charger] : []));
  return changes.some(
    ({ value, reading }) =>
      reading?.kind === 'state' &&
      shown.some((c) => value.startsWith(`${c.device}.`) && c.state !== reading.state),
  );
}

/** Puts the answer to a choice in every read of that charger, so the card and its modal move together. */
export function putCharger(qc: QueryClient, answer: ChargerAnswer): void {
  const device = answer.charger?.device;
  qc.setQueriesData<ChargerAnswer>({ queryKey: CHARGER_READS }, (old) =>
    old?.charger && old.charger.device === device ? { ...old, charger: answer.charger } : old,
  );
}
