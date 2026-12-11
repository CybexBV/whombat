/**
 * Phone messages in a Home box's Settings on the phone (Home API 2.8; docs/decisions/home.md), the person's own: this
 * phone on or off (Turn on asks the phone's question; Open settings when the phone said no), their phones and browsers
 * on the Home box with Remove, and what they want to hear about. While the Home box's own Link is off the card says
 * plainly that messages need it; the owner finds its switch on the same page.
 */
import {
  fillWords,
  homeNotifyHereView,
  homeNotifyKinds,
  homeNotifyLinkLine,
  homeNotifyWords,
  type NotifyDeviceRow,
} from '@whombat/client/home-box-app';
import {
  useHomeNotifyDevices,
  useHomeNotifyRemove,
  useHomeNotifySettings,
  useHomeNotifySettingsSet,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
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
      {problem ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <ErrorLine text={problem} />
        </View>
      ) : null}
    </Card>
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
