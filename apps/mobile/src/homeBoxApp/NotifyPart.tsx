/**
 * Phone messages in a Home box's Settings on the phone (Home API 2.8; docs/decisions/home.md), the person's own: this
 * phone on or off (Turn on asks the phone's question; Open settings when the phone said no), their phones and browsers
 * on the Home box with Remove, and what they want to hear about. While the Home box's own Link is off the card says
 * plainly that messages need it; the owner finds its switch on the same page. From 2.30 the person keeps their own
 * quiet hours here too.
 */
import {
  fillWords,
  HOME_QUIET_START,
  homeAlertsWords,
  homeDeviceTimeZone,
  homeNotifyHereView,
  homeNotifyKinds,
  homeNotifyLinkLine,
  homeNotifyWords,
  homeQuietFailedText,
  homeQuietInput,
  homeQuietLine,
  homeQuietProblem,
  homeQuietShown,
  type NotifyDeviceRow,
  type NotifyQuietHours,
} from '@whombat/client/home-box-app';
import {
  useHomeNotifyDevices,
  useHomeNotifyRemove,
  useHomeNotifySettings,
  useHomeNotifySettingsSet,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ClockField } from '../ui/ClockField';
import { Button } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import type { HomeBoxHere } from './here';

export function HomeNotifyPart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeNotifyWords(rawLocale);
  const devices = useHomeNotifyDevices(here.app);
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
  const rows = devices.data?.devices ?? [];
  const busy = phone?.state.status === 'registering';

  return (
    <Card label={words.title}>
      <View style={{ padding: 16, gap: 4 }}>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {fillWords(words.lead, { home: here.name })}
        </Text>
        {linkLine ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2} testID="homebox-notify-link-off">
            {linkLine}
          </Text>
        ) : null}
      </View>
      <SwitchLine
        title={view.label}
        line={view.line}
        on={view.on}
        disabled={!phone || busy || phone.state.status === 'denied' || phone.state.status === 'unavailable'}
        onChange={(next) => {
          setProblem(null);
          if (!phone) return;
          if (next) phone.enable();
          else void phone.disable().catch(() => setProblem(words.setFailed));
        }}
        testID="homebox-notify-here"
      />
      {view.openSettings && phone ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <Button label={words.openSettings} variant="secondary" onPress={phone.openSettings} />
        </View>
      ) : null}
      <View
        style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 10 }}
        testID="homebox-notify-devices"
      >
        <Text size={14} weight={600} accessibilityRole="header">
          {words.devices}
        </Text>
        {rows.length === 0 ? (
          <Text size={14} color={theme.colors.mut}>
            {words.devicesNone}
          </Text>
        ) : (
          rows.map((d) => (
            <DeviceLine
              key={d.way}
              device={d}
              locale={rawLocale}
              busy={remove.isPending}
              onRemove={() => {
                setProblem(null);
                remove.mutate(d.thisOne ? {} : { way: d.way }, {
                  onSuccess: () => {
                    if (d.thisOne) void phone?.disable().catch(() => {});
                  },
                  onError: () => setProblem(words.removeFailed),
                });
              }}
            />
          ))
        )}
      </View>
      {settings.data
        ? homeNotifyKinds(here.name, words).map((kind) => (
            <SwitchLine
              key={kind.key}
              title={kind.title}
              line={kind.line}
              on={settings.data?.[kind.key] ?? false}
              onChange={(next) => {
                setProblem(null);
                setSettings.mutate({ [kind.key]: next }, { onError: () => setProblem(words.setFailed) });
              }}
              testID={`homebox-notify-${kind.key}`}
            />
          ))
        : null}
      {/* Quiet hours, from 2.30: the person's own window, in their own time zone. */}
      {settings.data &&
      homeQuietShown(here.state.phase === 'open' ? here.state.api : here.version, settings.data) ? (
        <QuietHoursLines here={here} quiet={settings.data.quiet ?? null} onProblem={setProblem} />
      ) : null}
      {problem ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <ErrorLine text={problem} />
        </View>
      ) : null}
    </Card>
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
  locale,
  busy,
  onRemove,
}: {
  device: NotifyDeviceRow;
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
  const meta = [fillWords(words.added, { date }), device.registered ? null : words.waits]
    .filter(Boolean)
    .join(' · ');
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
          {device.thisOne ? (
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
                {words.thisOne}
              </Text>
            </View>
          ) : null}
        </View>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {meta}
        </Text>
      </View>
      <Button
        label={words.remove}
        variant="secondary"
        disabled={busy}
        accessibilityLabel={fillWords(words.removeLabel, { name: device.name })}
        onPress={onRemove}
      />
    </View>
  );
}
