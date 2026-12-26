/** Backups for the open Home. File pickers and passkeys open from the page itself. */
import { homeBoxSettingsRows, homeBoxWords } from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import { homeAdviceAvailable } from '@whombat/client/home-box-app';
import {
  useHomeBackupRecovery,
  useHomeBackupVerification,
  useHomePlace,
  useHomeRehearsal,
} from '@whombat/client/home-box-app/react';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { ScrollView, Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine, Field } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CircleAlert, History, RefreshCw, ShieldCheck } from '../ui/icons';
import { Button } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

export function BackupsPart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const device = useHomeDevice();
  const settings = useHomeBoxSettings(here.api);
  const timeZone = useHomePlace(here.app, homeAdviceAvailable(here.state)).data?.timeZone;
  const rehearsal = useHomeRehearsal(here, { locale: rawLocale, timeZone });
  const verification = useHomeBackupVerification(here, { locale: rawLocale, timeZone });
  const flow = useHomeBackupRecovery({
    app: here.app,
    home: { box: here.box, name: here.name },
    platform: device?.passkeys?.platform ?? null,
    rpId: HOSTED_APP_RP_ID,
    locale: rawLocale,
    save: async (name, text) => (await import('./recoveryFiles')).saveHomeKit(name, text),
  });
  if (!settings.data) return null;
  const { w, b, busy, dialog } = flow;
  const last = homeBoxSettingsRows(settings.data, { locale: rawLocale }).backupLast;
  return (
    <Card label={homeBoxWords(rawLocale).box.backups}>
      <View testID="homebox-backups" style={{ padding: 16, gap: 10 }} accessibilityLiveRegion="polite">
        {!dialog ? (
          <>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {flow.create ? w.lead : w.noKits}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {last}
            </Text>
            <CheckResult test={verification} />
            <CheckResult test={rehearsal} update />
            {settings.data.backups.recovery === 'on_screen' ? (
              <>
                <Text size={14} lh={1.5} color={theme.colors.ink2}>
                  {w.onScreen}
                </Text>
                <Button
                  label={flow.recovery.wroteIt}
                  variant="secondary"
                  disabled={busy}
                  onPress={flow.written}
                />
              </>
            ) : null}
            {flow.create ? (
              <Button label={w.save} variant="secondary" disabled={busy} onPress={flow.create} />
            ) : null}
            <Button label={b.restore} variant="secondary" disabled={busy} onPress={flow.restore} />
            {busy || flow.notice ? (
              <Text size={14} color={theme.colors.ink2}>
                {busy ? w.working : flow.notice}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <Text size={15} weight={600} accessibilityRole="header">
              {dialog.title}
            </Text>
            {dialog.lines.map((line) => (
              <Text key={line} size={14} lh={1.5} color={theme.colors.ink2}>
                {line}
              </Text>
            ))}
            {dialog.choices?.length ? (
              <ScrollView nestedScrollEnabled style={{ maxHeight: 280 }} contentContainerStyle={{ gap: 8 }}>
                {dialog.choices.map((row) => (
                  <Button
                    key={row.name}
                    label={row.label}
                    wrap
                    variant="secondary"
                    disabled={busy || row.disabled}
                    onPress={row.run}
                  />
                ))}
              </ScrollView>
            ) : null}
            {dialog.openKit ? (
              <Button
                label={w.pick}
                variant="secondary"
                disabled={busy}
                onPress={() => dialog.openKit?.(async () => (await import('./recoveryFiles')).pickHomeKit())}
              />
            ) : null}
            {dialog.code ? (
              <Field
                label={b.recoveryCode}
                hint={b.recoveryHint}
                mono
                secureTextEntry
                autoComplete="off"
                importantForAutofill="no"
                autoCapitalize="characters"
                autoCorrect={false}
                spellCheck={false}
                value={dialog.code.value}
                editable={!busy}
                onChangeText={dialog.code.change}
              />
            ) : null}
            {dialog.manual ? (
              <Button
                label={dialog.manual.label}
                variant="secondary"
                disabled={busy}
                onPress={dialog.manual.run}
              />
            ) : null}
            {dialog.acknowledge ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 12 }}>
                <Text style={{ flex: 1 }} size={14} lh={1.5}>
                  {dialog.acknowledge.label}
                </Text>
                <Switch
                  style={{ minHeight: 44 }}
                  accessibilityLabel={dialog.acknowledge.label}
                  value={dialog.acknowledge.checked}
                  disabled={busy}
                  onValueChange={dialog.acknowledge.change}
                  {...switchColors(theme, dialog.acknowledge.checked)}
                />
              </View>
            ) : null}
            {dialog.submit ? (
              <Button
                label={dialog.submit.label}
                wrap
                busy={busy}
                disabled={dialog.submit.disabled}
                onPress={dialog.submit.run}
              />
            ) : null}
            <Button label={b.cancel} variant="quiet" disabled={busy} onPress={flow.close} />
          </>
        )}
        <ErrorLine text={flow.problem} />
      </View>
    </Card>
  );
}

function CheckResult({
  test,
  update,
}: {
  test: ReturnType<typeof useHomeBackupVerification> | ReturnType<typeof useHomeRehearsal>;
  update?: boolean;
}) {
  const { colors, radii } = useTheme();
  if (!test) return null;
  const { view, warn } = test;
  const passed = view?.state === 'verified';
  const Icon = warn ? CircleAlert : passed ? ShieldCheck : History;
  const color = warn ? colors.warnText : passed ? colors.okText : colors.ink2;
  return (
    <View
      testID={update ? 'home-update-test' : 'home-restore-test'}
      style={{ backgroundColor: colors.sf2, borderRadius: radii.button, padding: 14, gap: 6 }}
    >
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <Text size={15} weight={600} accessibilityRole="header">
          {test.title}
        </Text>
        <Button
          label={test.refreshLabel}
          icon={RefreshCw}
          variant="quiet"
          wrap
          disabled={test.reading}
          style={{ minHeight: 48 }}
          onPress={test.refresh}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
        <Icon size={17} color={color} />
        <Text size={14} weight={600} color={color} style={{ flex: 1 }}>
          {test.label}
        </Text>
      </View>
      {view ? (
        <>
          <Text size={13.5} lh={1.45} color={colors.mut}>
            {view.detail}
          </Text>
          {view.times.map(({ label, when }) => (
            <View key={label} style={{ gap: 2, marginTop: 4 }}>
              <Text size={13} lh={1.4} color={colors.mut}>
                {label}
              </Text>
              <Text size={14} weight={500} color={colors.ink2}>
                {when}
              </Text>
            </View>
          ))}
          {view.noSuccess ? (
            <Text size={13.5} lh={1.45} color={colors.mut}>
              {view.noSuccess}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
