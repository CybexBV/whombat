/** The owner's backup actions in Settings, shared by the phone and browser. */
import { useQueryClient } from '@tanstack/react-query';
import { formatLocaleOf } from '@whombat/core/i18n';
import type { HomeCallOutput } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatHomeBytes } from '../homeBox/format';
import { homeRecoveryInput, homeRecoveryReady, homeSetupWords } from '../homeBox/setup';
import { PasskeyCancelled, PasskeyError, type PasskeyPlatform } from '../managed/passkeys';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import {
  backupDisplayName,
  HOME_CODE_TTL_MS,
  type HomeBackup,
  type HomeBackupIdentity,
  HomeKitError,
  homeBackupLabel,
  prepareHomeKit,
  readHomeKit,
  reviewHomeRestore,
} from './backupKit';
import { fillWords, homeRecoveryWords } from './words';

type Step =
  | { kind: 'create' }
  | { kind: 'lock'; prepared: Awaited<ReturnType<typeof prepareHomeKit>> }
  | { kind: 'export'; text: string }
  | { kind: 'choose'; list: HomeCallOutput<'backup.list'> }
  | { kind: 'method'; backup: HomeBackup }
  | { kind: 'unlock'; backup: HomeBackup; kit: ReturnType<typeof readHomeKit> }
  | { kind: 'review'; backup: HomeBackup; review: Awaited<ReturnType<typeof reviewHomeRestore>> };

interface Action {
  label: string;
  run(): void;
  disabled?: boolean;
}

interface Dialog {
  title: string;
  lines: string[];
  choices?: (Action & { name: string })[];
  code?: { value: string; change(text: string): void };
  acknowledge?: { label: string; checked: boolean; change(checked: boolean): void };
  openKit?: (pick: () => Promise<string | null>) => void;
  manual?: Action;
  submit?: Action;
}

function forget(step: Step | null) {
  if (step?.kind === 'lock') step.prepared.forget();
  if (step?.kind === 'review') step.review.forget();
}

export function useHomeBackupRecovery(options: {
  app: HomeAppApi;
  home: HomeBackupIdentity;
  platform: Pick<PasskeyPlatform, 'prf'> | null;
  rpId: string;
  /** WebAuthn on the web is limited to this page’s passkey domain. Phones can use either. */
  browser?: boolean;
  locale?: string | null;
  /** False when the person backed out of the system file picker. */
  save(name: string, text: string): Promise<boolean>;
}) {
  const { app, home, platform, rpId, locale, save } = options;
  const w = homeRecoveryWords(locale);
  const t = homeSetupWords(locale);
  const b = t.backups;
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(formatLocaleOf(locale), {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    [locale],
  );
  const qc = useQueryClient();
  const [step, setStep] = useState<Step | null>(null);
  const [code, setCode] = useState('');
  const [checked, setChecked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const active = useRef(true);

  function show(next: Step | null) {
    if (!active.current) {
      forget(next);
      return;
    }
    forget(step);
    setCode('');
    setChecked(false);
    setProblem(null);
    setNotice(null);
    setStep(next);
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  // A checked or unlocked code is good for one action. Drop it on dismissal or leaving this Home.
  useEffect(() => () => forget(step), [step]);

  // Also clear a partially typed field after inactivity. An ongoing restore already consumed its code.
  useEffect(() => {
    if (busy || (!code && step?.kind !== 'lock' && step?.kind !== 'review')) return;
    const timeout = setTimeout(() => {
      if (running.current) return;
      forget(step);
      setCode('');
      setStep(null);
      setProblem(w.expired);
    }, HOME_CODE_TTL_MS);
    return () => clearTimeout(timeout);
  }, [busy, code, step, w.expired]);

  function failure(error: unknown, fallback?: string) {
    if (error instanceof HomeKitError) return w[error.problem];
    if (error instanceof PasskeyCancelled) return w.cancelled;
    if (error instanceof PasskeyError) return w.unsupported;
    const refusal = homeAppError(error);
    if (refusal?.code === 'wrong_recovery_code') return w.wrongBackup;
    if (fallback && (!refusal || refusal.code === 'unreachable')) return fallback;
    return homeAppErrorText(error, { locale });
  }

  // A mutation cache would retain the recovery code. Use the open Home session directly, once per tap.
  async function run(action: () => Promise<void>, fallback?: string) {
    if (running.current || !active.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      if (step?.kind === 'review' || (error instanceof HomeKitError && error.problem === 'expired'))
        show(null);
      setProblem(failure(error, fallback));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const field = {
    value: code,
    change(text: string) {
      setProblem(null);
      setCode(homeRecoveryInput(text));
    },
  };
  const ready = homeRecoveryReady(code);
  const label = (item: HomeBackup) =>
    [
      item.from && fillWords(w.backupFrom, { home: backupDisplayName(item.from) }),
      item.where === 'link' && w.link,
      date.format(new Date(item.at)),
      formatHomeBytes(item.bytes, locale),
    ]
      .filter(Boolean)
      .join(' · ');

  function dialogFor(s: Step): Dialog {
    switch (s.kind) {
      case 'create':
        return {
          title: w.save,
          lines: [fillWords(w.create, { home: homeBackupLabel(home) })],
          code: field,
          submit: {
            label: w.check,
            disabled: !ready,
            run: () =>
              run(async () => {
                if (ready) show({ kind: 'lock', prepared: await prepareHomeKit(app, home, ready, rpId) });
              }),
          },
        };
      case 'lock':
        return {
          title: w.save,
          lines: [w.lockHelp],
          submit: {
            label: w.lock,
            run: () => run(async () => show({ kind: 'export', text: await s.prepared.lock(platform) })),
          },
        };
      case 'export':
        return {
          title: w.save,
          lines: [w.exportHelp],
          submit: {
            label: w.export,
            run: () =>
              run(async () => {
                if (await save(`whombat-home-kit-${home.box.slice(-8)}.json`, s.text)) {
                  show(null);
                  setNotice(w.saved);
                }
              }, w.fileError),
          },
        };
      case 'choose': {
        const { backups, placeOffline, truncated } = s.list;
        // Restore takes a name only. Don't pretend we can distinguish two different archives of that name.
        const archives = new Map<string, HomeBackup>();
        const duplicates = new Set<string>();
        for (const backup of backups) {
          const { name } = backup;
          const first = archives.get(name);
          if (!first) archives.set(name, backup);
          else if (first.bytes !== backup.bytes || first.from !== backup.from) duplicates.add(name);
        }
        const lines: string[] = [];
        if (placeOffline) lines.push(w.offline);
        if (truncated) lines.push(w.limited);
        if (duplicates.size) lines.push(w.ambiguous);
        if (!backups.length) lines.push(w.noBackups);
        return {
          title: b.restorePick,
          lines,
          choices: [...archives.values()]
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .map((backup) => ({
              name: backup.name,
              label: label(backup),
              disabled: duplicates.has(backup.name),
              run: () => show({ kind: 'method', backup }),
            })),
        };
      }
      case 'method':
        return {
          title: b.restoreTitle,
          lines: [label(s.backup), platform?.prf ? w.method : w.noKits],
          code: field,
          openKit: platform?.prf
            ? (pick) =>
                run(async () => {
                  const text = await pick();
                  if (text === null) return;
                  const kit = readHomeKit(text);
                  if (options.browser && kit.rpId !== rpId) {
                    setProblem(fillWords(w.site, { site: kit.rpId }));
                    return;
                  }
                  show({ kind: 'unlock', backup: s.backup, kit });
                }, w.fileError)
            : undefined,
          submit: {
            label: w.review,
            disabled: !ready,
            run: () =>
              run(async () => {
                if (ready)
                  show({
                    kind: 'review',
                    backup: s.backup,
                    review: await reviewHomeRestore(app, home, s.backup, { recoveryCode: ready }),
                  });
              }),
          },
        };
      case 'unlock':
        return {
          title: w.pick,
          lines: [label(s.backup), w.unlockHelp],
          manual: { label: w.manual, run: () => show({ kind: 'method', backup: s.backup }) },
          submit: {
            label: w.unlock,
            run: () =>
              run(async () => {
                const review = await reviewHomeRestore(app, home, s.backup, { kit: s.kit, platform });
                show({ kind: 'review', backup: s.backup, review });
              }),
          },
        };
      case 'review': {
        const { source, destination } = s.review;
        // Link also names backups from another box, even for an owner restoring by code.
        const moving = s.review.moving || !!s.backup.from;
        const lines = [label(s.backup)];
        if (source) lines.push(fillWords(w.source, { home: source }));
        lines.push(fillWords(w.destination, { home: destination }), w.replace);
        if (!source) lines.push(w.previous);
        lines.push(w.paused);
        return {
          title: w.review,
          lines,
          acknowledge: moving ? { label: w.confirmMove, checked, change: setChecked } : undefined,
          submit: {
            label: b.restoreSubmit,
            disabled: moving && !checked,
            run: () =>
              run(async () => {
                if (moving && !checked) return;
                const restored = await s.review.confirm();
                show(null);
                setNotice(
                  [fillWords(b.restored, { when: date.format(new Date(restored.from)) }), w.paused].join(' '),
                );
                void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
              }, w.unknown),
          },
        };
      }
    }
  }

  return {
    w,
    b,
    recovery: t.recovery,
    problem,
    notice,
    busy,
    dialog: step && dialogFor(step),
    close: () => {
      if (!running.current) show(null);
    },
    create: platform?.prf ? () => show({ kind: 'create' }) : null,
    restore: () =>
      run(async () => {
        show({ kind: 'choose', list: await app.call('backup.list', {}) });
      }),
    written: () =>
      run(async () => {
        await app.call('recovery.written', {});
        setNotice(t.recovery.done);
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'settings' }] });
      }),
  };
}
