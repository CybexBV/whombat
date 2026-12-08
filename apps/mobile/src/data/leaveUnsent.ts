/**
 * Switching Whombats drops the open one's outbox with the rest of what the phone kept of it (`managed/leaving.ts`).
 * Messages that couldn't be sent yet (offline, or the Whombat out of reach) would go with it unseen, so before any
 * switch away the person is asked first: stay, or switch anyway and lose them. The open Whombat's outbox says how many
 * wait (`watchUnsent`, from `OutboxProvider`); without one nothing is asked.
 */
import { Alert } from 'react-native';
import { mobileTranslator } from '../i18n/translate';

export interface UnsentSource {
  /** Messages in the open Whombat's outbox, failed ones included: none of them reached it. */
  count(): number;
  locale(): string | null;
}

let source: UnsentSource | null = null;

/** The open Whombat's outbox, while it is open. */
export function watchUnsent(next: UnsentSource): () => void {
  source = next;
  return () => {
    if (source === next) source = null;
  };
}

/** How many messages the open Whombat still has to send. */
export function unsentCount(): number {
  return source?.count() ?? 0;
}

/** Asks whether to switch anyway; `go` runs only on yes. */
export type AskLeave = (count: number, locale: string | null, go: () => void) => void;

export const askLeaveAlert: AskLeave = (count, locale, go) => {
  const { t, tp } = mobileTranslator(locale);
  Alert.alert(t('data.leaveUnsent.title'), tp('data.leaveUnsent.body', count), [
    { text: t('data.leaveUnsent.stay'), style: 'cancel' },
    { text: t('data.leaveUnsent.switch'), style: 'destructive', onPress: go },
  ]);
};

/** Runs `go` (a switch to another Whombat) at once when nothing waits to be sent, else after the person said yes. */
export function leaveChecked(go: () => void, ask: AskLeave = askLeaveAlert): void {
  const count = unsentCount();
  if (count === 0) {
    go();
    return;
  }
  ask(count, source?.locale() ?? null, go);
}
