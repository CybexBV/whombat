/** Personal alerts, this phone and registered devices have separate pages. An older box omits preview controls. */
import { StackActions } from '@react-navigation/native';
import {
  fillWords,
  HOME_QUIET_START,
  type HomeNotifyDevice,
  type HomeNotifyStopAsk,
  homeAlertsWords,
  homeDeviceTimeZone,
  homeNotifyDeviceView,
  homeNotifyHereView,
  homeNotifyKinds,
  homeNotifyLinkLine,
  homeNotifyOffAsk,
  homeNotifyStopAsk,
  homeNotifyTestLine,
  homeNotifyTestSpoken,
  homeNotifyTwiceLine,
  homeNotifyWords,
  homePushArrived,
  homeQuietFailedText,
  homeQuietInput,
  homeQuietLine,
  homeQuietProblem,
  homeQuietShown,
  type NotifyQuietHours,
} from '@whombat/client/home-box-app';
import {
  useHomeNotifyDevices,
  useHomeNotifyRemove,
  useHomeNotifySettings,
  useHomeNotifySettingsSet,
  useHomeNotifyTest,
  useHomePreviewChange,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { Platform, Switch, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ClockField } from '../ui/ClockField';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

export function HomeNotifyPart({ here, part }: { here: HomeBoxHere; part: 'alerts' | 'phone' | 'devices' }) {
  const { t } = useMobileT();
  const navigation = useAppNavigation();
  const preview = useHomePreviewChange(here.app);
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeNotifyWords(rawLocale);
  const devices = useHomeNotifyDevices(here.app, part !== 'alerts');
  const settings = useHomeNotifySettings(here.app);
  const setSettings = useHomeNotifySettingsSet(here.app);
  const remove = useHomeNotifyRemove(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const link = settings.data?.link ?? devices.data?.link ?? true;
  const linkLine = homeNotifyLinkLine(link, { home: here.name, owner: here.role === 'owner' }, words);
  const phone = here.notify ?? null;
  const view = phone
    ? homeNotifyHereView(phone.state, { device: 'phone', home: here.name }, words)
    : homeNotifyHereView({ status: 'unavailable' }, { device: 'phone', home: here.name }, words);
  const rows: readonly HomeNotifyDevice[] = devices.data?.devices ?? [];
  const current = rows.find((device) => device.thisOne);
  const changePreview = (way: string, enabled: boolean) => {
    setProblem(null);
    preview.mutate({ way, enabled }, { onError: () => setProblem(words.setFailed) });
  };
  const busy = phone?.state.status === 'registering';
  const twice = homeNotifyTwiceLine(rows, words);
  // Another of the person's own listed rows, asked about before it stops; gone from the list, the question goes too and
  // never comes back by itself.
  const [asking, setAsking] = useState<string | null>(null);
  const [askProblem, setAskProblem] = useState<string | null>(null);
  /** A switch asked about before it goes off. */
  const [turnOff, setTurnOff] = useState<ReturnType<typeof homeNotifyKinds>[number]['key'] | null>(null);
  const asked = rows.find((d) => d.way === asking && !d.thisOne) ?? null;
  useEffect(() => {
    if (asking && devices.data && !asked) setAsking(null);
  }, [asking, asked, devices.data]);
  const closeAsk = () => {
    setAsking(null);
    setAskProblem(null);
  };

  return (
    <Card>
      {part === 'alerts' || linkLine ? (
        <View style={{ padding: 16, gap: 8 }}>
          {part === 'alerts' ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {t('homeSettings.alertsHint')}
            </Text>
          ) : null}
          {linkLine ? (
            <Text size={14} lh={1.45} color={theme.colors.ink2} testID="homebox-notify-link-off">
              {here.role === 'owner' ? t('homeSettings.linkOff') : linkLine}
            </Text>
          ) : null}
          {linkLine && here.role === 'owner' ? (
            <Button
              variant="secondary"
              label={t('homeSettings.linked')}
              onPress={() =>
                navigation.dispatch(
                  StackActions.push('HomeBoxSettings', {
                    box: here.box,
                    section: 'connections',
                    back: t(`homeSettings.${part}`),
                  }),
                )
              }
            />
          ) : null}
        </View>
      ) : null}
      {part === 'phone' ? (
        <>
          <SwitchLine
            title={t('homeSettings.alerts')}
            line={view.line}
            on={view.on}
            disabled={
              !phone || busy || phone.state.status === 'denied' || phone.state.status === 'unavailable'
            }
            onChange={(next) => {
              setProblem(null);
              if (!phone) return;
              if (next) phone.enable();
              else void phone.disable().catch(() => setProblem(words.setFailed));
            }}
            testID="homebox-notify-here"
          />
          {current?.previews !== undefined ? (
            <SwitchLine
              title={t('homeSettings.preview')}
              line={t('homeSettings.previewHint')}
              on={current.previews}
              disabled={busy || preview.isPending}
              onChange={(on) => changePreview(current.way, on)}
              testID="homebox-notify-preview-here"
            />
          ) : null}
          {homeNotifyTestSpoken(here.version) ? <TestPart here={here} words={words} /> : null}
          {phone ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {t(Platform.OS === 'ios' ? 'homeSettings.iosNote' : 'homeSettings.androidNote')}
              </Text>
              <Button
                label={
                  view.openSettings
                    ? words.openSettings
                    : t(Platform.OS === 'ios' ? 'homeSettings.iosSystem' : 'homeSettings.androidSystem')
                }
                variant="secondary"
                onPress={phone.openSettings}
              />
            </View>
          ) : null}
        </>
      ) : null}
      {part === 'devices' ? (
        <View
          style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 10 }}
          testID="homebox-notify-devices"
        >
          <Text size={14} weight={600} accessibilityRole="header">
            {words.devices}
          </Text>
          {rows.length === 0 ? (
            <Text size={14} color={theme.colors.mut}>
              {devices.isError ? words.line.failed : devices.data ? words.devicesNone : null}
            </Text>
          ) : (
            rows.map((d) => (
              <View key={d.way} style={{ gap: 6 }}>
                <DeviceLine
                  device={d}
                  home={here.name}
                  locale={rawLocale}
                  busy={remove.isPending || preview.isPending}
                  onRemove={() => {
                    setProblem(null);
                    if (!d.thisOne) {
                      setAskProblem(null);
                      setAsking(d.way);
                      return;
                    }
                    remove.mutate(
                      {},
                      {
                        onSuccess: () => void phone?.disable().catch(() => {}),
                        onError: () => setProblem(words.removeFailed),
                      },
                    );
                  }}
                />
                {d.previews !== undefined ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Text size={14} style={{ flex: 1 }}>
                      {t('homeSettings.preview')}
                    </Text>
                    <Switch
                      value={d.previews}
                      accessibilityLabel={t('homeSettings.devicePreview', {
                        device: d.app ? `${d.name}, ${words.apps[d.app]}` : d.name,
                      })}
                      accessibilityRole="switch"
                      disabled={remove.isPending || preview.isPending}
                      onValueChange={(on) => changePreview(d.way, on)}
                      testID={`homebox-notify-preview-${d.way}`}
                      {...switchColors(theme, d.previews)}
                      style={{ minHeight: 44 }}
                    />
                  </View>
                ) : null}
              </View>
            ))
          )}
          {rows.some((d) => d.previews !== undefined) ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {t('homeSettings.previewHint')}
            </Text>
          ) : null}
          {twice ? (
            <Text size={13} lh={1.4} color={theme.colors.mut} testID="homebox-notify-twice">
              {twice}
            </Text>
          ) : null}
        </View>
      ) : null}
      {part === 'alerts' && settings.isError ? <ErrorLine text={words.line.failed} /> : null}
      {part === 'alerts' && settings.data
        ? homeNotifyKinds(here.name, words, settings.data).map((kind) => (
            <SwitchLine
              key={kind.key}
              title={kind.title}
              line={kind.line}
              on={settings.data?.[kind.key] ?? false}
              onChange={(next) => {
                setProblem(null);
                if (homeNotifyOffAsk(kind.key, next, words)) setTurnOff(kind.key);
                else setSettings.mutate({ [kind.key]: next }, { onError: () => setProblem(words.setFailed) });
              }}
              testID={`homebox-notify-${kind.key}`}
            />
          ))
        : null}
      {/* Quiet hours, from 2.30: the person's own window, in their own time zone. */}
      {part === 'alerts' &&
      settings.data &&
      homeQuietShown(here.state.phase === 'open' ? here.state.api : here.version, settings.data) ? (
        <QuietHoursLines here={here} quiet={settings.data.quiet ?? null} onProblem={setProblem} />
      ) : null}
      {problem ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <ErrorLine text={problem} />
        </View>
      ) : null}
      <StopSheet
        ask={turnOff ? homeNotifyOffAsk(turnOff, false, words) : null}
        busy={setSettings.isPending}
        error={null}
        onClose={() => setTurnOff(null)}
        onConfirm={() => {
          if (!turnOff) return;
          setSettings.mutate(
            { [turnOff]: false },
            { onSettled: () => setTurnOff(null), onError: () => setProblem(words.setFailed) },
          );
        }}
      />
      <StopSheet
        ask={asked ? homeNotifyStopAsk(asked, here.name, words) : null}
        busy={remove.isPending || preview.isPending}
        error={askProblem}
        onClose={closeAsk}
        onConfirm={() => {
          if (!asked) return;
          setAskProblem(null);
          remove.mutate(
            { way: asked.way },
            { onSuccess: closeAsk, onError: () => setAskProblem(words.removeFailed) },
          );
        }}
      />
    </Card>
  );
}

/** Asked before another of the person's phones or browsers stops getting the Home box's messages. */
function StopSheet({
  ask,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  ask: HomeNotifyStopAsk | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  return (
    <Sheet
      visible={ask !== null}
      onClose={onClose}
      dismissible={!busy}
      label={ask?.title ?? ''}
      title={ask?.title}
    >
      {ask ? (
        <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }} testID="homebox-notify-stop">
          <Text size={15} lh={1.5} color={theme.colors.ink2}>
            {ask.line}
          </Text>
          <ErrorLine text={error} />
          <Button label={ask.go} size="lg" busy={busy} onPress={onConfirm} />
          <Button label={ask.cancel} variant="quiet" disabled={busy} onPress={onClose} />
        </View>
      ) : null}
    </Sheet>
  );
}

/**
 * Quiet hours (2.30): on with ten at night until seven in this phone's time zone, two times saved when they rest once
 * they make a window, and a time zone the Home box doesn't know named plainly.
 */
function QuietHoursLines({
  here,
  quiet,
  onProblem,
}: {
  here: HomeBoxHere;
  quiet: NotifyQuietHours | null;
  onProblem: (text: string | null) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeAlertsWords(rawLocale).quiet;
  const set = useHomeNotifySettingsSet(here.app);
  const deviceZone = useMemo(() => homeDeviceTimeZone(), []);
  const connected = here.state.phase === 'open';
  const save = (next: NotifyQuietHours | null) => {
    onProblem(null);
    set.mutate(
      { quiet: next },
      {
        onError: (error) =>
          onProblem(
            homeQuietFailedText(
              error,
              { home: here.name, timeZone: next?.timeZone ?? null },
              { locale: rawLocale },
            ),
          ),
      },
    );
  };
  const saveTimes = (times: { from: string; to: string }) => {
    if (!quiet) return;
    const problem = homeQuietProblem(times);
    if (problem) return onProblem(problem === 'same' ? w.same : w.badTime);
    const next = homeQuietInput({ ...times, timeZone: quiet.timeZone });
    if (next) save(next);
  };
  return (
    <>
      <SwitchLine
        title={w.title}
        line={`${w.line} ${homeQuietLine(quiet, { locale: rawLocale })}`}
        on={quiet !== null}
        disabled={!connected || set.isPending}
        onChange={(on) => save(on ? { ...HOME_QUIET_START, timeZone: deviceZone } : null)}
        testID="homebox-notify-quiet"
      />
      {quiet ? (
        <View
          style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}
          testID="homebox-notify-quiet-window"
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
            <ClockField
              label={w.from}
              spoken={`${w.title} · ${w.from}`}
              value={quiet.from}
              disabled={!connected}
              onChange={(from) => saveTimes({ from, to: quiet.to })}
            />
            <ClockField
              label={w.to}
              spoken={`${w.title} · ${w.to}`}
              value={quiet.to}
              disabled={!connected}
              onChange={(to) => saveTimes({ from: quiet.from, to })}
            />
          </View>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {fillWords(w.zone, { zone: quiet.timeZone })}
          </Text>
          {deviceZone !== quiet.timeZone ? (
            <Button
              label={w.useHere}
              variant="secondary"
              disabled={!connected || set.isPending}
              onPress={() => save({ ...quiet, timeZone: deviceZone })}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

function SwitchLine({
  title,
  line,
  on,
  disabled = false,
  onChange,
  testID,
}: {
  title: string;
  line: string;
  on: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 3 }} accessibilityLiveRegion="polite">
        <Text size={15} weight={500} lh={1.35}>
          {title}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
      <Switch
        value={on}
        onValueChange={onChange}
        disabled={disabled}
        accessibilityLabel={title}
        accessibilityRole="switch"
        testID={testID}
        {...switchColors(theme, on)}
        style={{ minHeight: 44 }}
      />
    </View>
  );
}

function DeviceLine({
  device,
  home,
  locale,
  busy,
  onRemove,
}: {
  device: HomeNotifyDevice;
  home: string;
  locale: string | null | undefined;
  busy: boolean;
  onRemove: () => void;
}) {
  const theme = useTheme();
  const words = homeNotifyWords(locale);
  const date = new Date(device.since).toLocaleDateString(locale ?? undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const view = homeNotifyDeviceView(device, { home, date }, words);
  return (
    <View
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
      testID={`homebox-notify-device-${device.way}`}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text size={15} weight={500} numberOfLines={1} style={{ flexShrink: 1 }}>
            {device.name}
          </Text>
          {view.here ? (
            <View
              style={{
                paddingHorizontal: 8,
                height: 22,
                borderRadius: 11,
                justifyContent: 'center',
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text size={12} weight={600} color={theme.colors.ink2}>
                {view.here}
              </Text>
            </View>
          ) : null}
        </View>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {view.meta}
        </Text>
      </View>
      <Button
        label={words.remove}
        variant="secondary"
        disabled={busy}
        accessibilityLabel={view.removeLabel}
        onPress={onRemove}
      />
    </View>
  );
}

/** One message to this phone alone, to hear whether it rings; it arrived only once this phone got or opened it. */
function TestPart({ here, words }: { here: HomeBoxHere; words: ReturnType<typeof homeNotifyWords> }) {
  const theme = useTheme();
  const { test, send } = useHomeNotifyTest(here.app, here.box);
  const line = homeNotifyTestLine(test, 'phone', words);
  const phone = here.notify ?? null;
  const push = useHomeDevice()?.push;
  useEffect(() => push?.onArrived?.(homePushArrived), [push]);
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 8 }}
      testID="homebox-notify-test"
    >
      <Text size={15} weight={600} accessibilityRole="header">
        {words.test.title.phone}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {words.test.line}
      </Text>
      {line ? (
        <View accessible accessibilityLiveRegion={line.bad ? 'assertive' : 'polite'}>
          <Text size={14} lh={1.45} color={line.bad ? theme.colors.bad : theme.colors.ink2}>
            {line.text}
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button
          label={test.status === 'idle' ? words.test.go : words.test.again}
          variant="secondary"
          disabled={test.status === 'sending' || here.state.phase !== 'open'}
          onPress={() => void send()}
        />
        {line?.turnOn && phone ? (
          <Button
            label={words.test.turnOn}
            disabled={phone.state.status === 'registering'}
            onPress={phone.enable}
          />
        ) : null}
      </View>
    </View>
  );
}
