/**
 * Help and about → DIAGNOSTICS: files for support — the files made, the checklist behind “Make a file
 * for support…”, each part in plain words — and this phone's sync log to share.
 */

import {
  accountsText,
  ago,
  type CheckedPreview,
  type DiagnosticScope,
  DiagnosticsIntegrityError,
  diagnosticScopeList,
  downloadDiagnostics,
  previewDiagnostics,
  thisWhombatText,
} from '@whombat/client/managed';
import { type DiagnosticBundleSummary, OperationError, sessionOps } from '@whombat/client/session';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { syncLog, syncLogFile } from '../data/syncLog';
import { mobileTranslator, useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { APP_BUILD } from './config';
import { useManagedOrThrow } from './context';
import { managedCopy } from './copy';
import { phoneClient } from './env';
import { diagnosticScopeLine } from './thisWhombat';
import { Card, Note, Row } from './ui';

/**
 * Diagnostic files for support: the files made — read exactly what one contains (checked
 * against the recorded sha256), share it (checked again; the temporary copy goes afterwards) or delete it — and “Make
 * a file for support…”, which opens the checklist in place: each part by its name and what it holds in plain words,
 * then Make the file (the checklist folds again once it is made).
 */
export function DiagnosticsCard() {
  const { rawLocale } = useI18n();
  const diagnosticScopeListHere = diagnosticScopeList(rawLocale);
  const managedCopyHere = managedCopy(rawLocale);

  const { session, applianceName } = useManagedOrThrow();
  const theme = useTheme();
  const t = managedCopyHere.diagnostics;
  const [list, setList] = useState<DiagnosticBundleSummary[] | null>(null);
  const [making, setMaking] = useState(false);
  const [chosen, setChosen] = useState<Set<DiagnosticScope>>(() => new Set(['versions', 'health']));
  const [open, setOpen] = useState<CheckedPreview | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    sessionOps.diagnosticsList(session).then(
      (r) => setList(r.bundles),
      () => setList([]),
    );
  }, [session]);
  useEffect(load, [load]);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (error) {
      setNote(
        error instanceof DiagnosticsIntegrityError
          ? t.integrity
          : error instanceof OperationError && error.code === 'diagnostics_limit'
            ? t.limit
            : t.failed,
      );
    } finally {
      setBusy(false);
      load();
    }
  };
  // This phone's sync log as a text file, shared where the person chooses (the temporary copy goes afterwards).
  const shareSyncLog = async () => {
    const at = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '');
    const file = new File(Paths.cache, `whombat-sync-log-${at}.txt`);
    try {
      if (file.exists) file.delete();
      file.create();
      file.write(
        syncLogFile({
          entries: syncLog.entries(),
          app: phoneClient(APP_BUILD).build,
          whombat: applianceName ?? mobileTranslator(rawLocale).t('managed2.about.yourWhombat'),
        }),
      );
      await Sharing.shareAsync(file.uri, {
        mimeType: 'text/plain',
        dialogTitle: mobileTranslator(rawLocale).t('managed2.syncLog.dialogTitle'),
      });
    } finally {
      try {
        file.delete();
      } catch {
        // already gone
      }
    }
  };
  const share = (d: DiagnosticBundleSummary) =>
    act(async () => {
      const got = await downloadDiagnostics(session, d);
      const file = new File(Paths.cache, got.name);
      try {
        if (file.exists) file.delete();
        file.create();
        file.write(got.bytes);
        await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: t.label });
      } finally {
        try {
          file.delete();
        } catch {
          // already gone
        }
      }
    });
  return (
    <Card label={t.label}>
      <View style={{ padding: 16, gap: 10 }}>
        <Note text={t.intro} />
        {making ? (
          <>
            <Text size={13} weight={600}>
              {t.choose}
            </Text>
            {diagnosticScopeListHere.map(({ scope, description }) => (
              <Pressable
                key={scope}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: chosen.has(scope) }}
                onPress={() =>
                  setChosen((prev) => {
                    const next = new Set(prev);
                    if (next.has(scope)) next.delete(scope);
                    else next.add(scope);
                    return next;
                  })
                }
                style={{
                  minHeight: 44,
                  flexDirection: 'row',
                  gap: 10,
                  alignItems: 'flex-start',
                  paddingVertical: 4,
                }}
              >
                <Text size={16}>{chosen.has(scope) ? '☑' : '☐'}</Text>
                <Text size={13} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
                  <Text size={13} weight={600}>
                    {t.scopeNames[scope] ?? scope}
                  </Text>
                  {` · ${diagnosticScopeLine(scope, description, rawLocale)}`}
                </Text>
              </Pressable>
            ))}
            <Button
              label={busy ? t.creating : t.create}
              busy={busy}
              disabled={chosen.size === 0}
              onPress={() =>
                void act(async () => {
                  const order = diagnosticScopeListHere.map((x) => x.scope).filter((x) => chosen.has(x));
                  await sessionOps.diagnosticsCreate(session, { scopes: order });
                  setMaking(false);
                })
              }
            />
            <Button
              label={accountsText(rawLocale).cancel}
              variant="quiet"
              disabled={busy}
              onPress={() => setMaking(false)}
            />
          </>
        ) : (
          <Button
            label={thisWhombatText(rawLocale).diagnostics.make}
            variant="secondary"
            onPress={() => {
              setNote(null);
              setMaking(true);
            }}
          />
        )}
        <Note text={note} />
        <Note text={mobileTranslator(rawLocale).t('managed2.syncLog.intro')} />
        <Button
          label={mobileTranslator(rawLocale).t('managed2.syncLog.share')}
          variant="secondary"
          disabled={busy}
          onPress={() => void act(shareSyncLog)}
        />
      </View>
      {list && list.length === 0 ? <Row title={t.none} /> : null}
      {list?.map((d) => (
        <View key={d.bundleId}>
          <Row
            dot="mut"
            title={d.scopes.map((x) => t.scopeNames[x] ?? x).join(' · ')}
            meta={[
              ago(d.createdAt, rawLocale),
              `${Math.max(1, Math.round(d.size / 1024))} KB`,
              t.downloads(d.downloads),
            ].join(' · ')}
          />
          <View
            style={{
              flexDirection: 'row',
              gap: 8,
              paddingHorizontal: 16,
              paddingBottom: 12,
              flexWrap: 'wrap',
            }}
          >
            <Button
              label={open?.summary.bundleId === d.bundleId ? t.hide : t.show}
              variant="secondary"
              disabled={busy}
              onPress={() =>
                open?.summary.bundleId === d.bundleId
                  ? setOpen(null)
                  : void act(async () => setOpen(await previewDiagnostics(session, d.bundleId)))
              }
            />
            <Button label={t.share} variant="secondary" disabled={busy} onPress={() => void share(d)} />
            <Button
              label={t.remove}
              variant="quiet"
              disabled={busy}
              onPress={() =>
                void act(async () => {
                  if (open?.summary.bundleId === d.bundleId) setOpen(null);
                  await sessionOps.diagnosticsDelete(session, d.bundleId);
                })
              }
            />
          </View>
          {open?.summary.bundleId === d.bundleId ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 6 }}>
              <Note text={t.checked} />
              <Text size={11} mono lh={1.45} color={theme.colors.ink2} selectable>
                {open.pretty}
              </Text>
            </View>
          ) : null}
        </View>
      ))}
    </Card>
  );
}
