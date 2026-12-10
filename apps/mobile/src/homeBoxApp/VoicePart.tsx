/**
 * Voice assistants on a Home box (Home API 2.8), on the phone: Settings' card (the owner switches the Home box's Matter
 * bridge on or off and opens pairing, which shows the code and its QR code while it is open; admins see how many
 * assistants are paired and what is shared) and a device screen's own switch (owners and admins).
 */
import { type DeviceKind, formatHomeKind } from '@whombat/client/home-box';
import {
  deviceVoiceOn,
  formatMatterManualCode,
  homeAppErrorText,
  homeDeviceSetupWords,
  homeVoiceSpoken,
  voicePairingOpen,
  voicePairingText,
  voiceSummary,
} from '@whombat/client/home-box-app';
import { useHomeDeviceChanges, useHomeVoice, useHomeVoiceSet } from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { QrCode } from '../ui/QrCode';
import { switchColors } from '../ui/switchColors';
import type { HomeBoxHere } from './here';

/** Whether the voice parts show: a Home box at 2.8, open, to someone who sets the home up. */
export function homeVoiceShown(here: HomeBoxHere | null): here is HomeBoxHere {
  return !!here && here.state.phase === 'open' && homeVoiceSpoken(here.state.api) && here.powers.setUp;
}

/** The time now, a second at a time while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** Settings' Voice assistants card. */
export function HomeVoicePart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeDeviceSetupWords(rawLocale).voice;
  const owner = here.powers.decide;
  const voice = useHomeVoice(here.app);
  const set = useHomeVoiceSet(here.app);
  const [hidden, setHidden] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const state = voice.data;
  const now = useNow(!!state?.pairing);
  const pairing = state && voicePairingOpen(state.pairing, now) && !hidden ? state.pairing : null;
  const kinds = (state?.exposedKinds ?? []).map((k) =>
    formatHomeKind(k as DeviceKind, rawLocale).toLowerCase(),
  );
  const summary = state ? voiceSummary(state, kinds, rawLocale) : null;
  // While the change goes, the switch stands where it was put.
  const on = set.isPending && set.variables ? set.variables.on : (state?.on ?? false);
  const fail = (e: unknown) => setProblem(homeAppErrorText(e, { locale: rawLocale }));
  return (
    <Card label={w.title}>
      <View testID="homebox-voice" style={{ paddingHorizontal: 16, paddingVertical: 13, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
            <Text size={15} weight={500}>
              {w.switch}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {voice.error
                ? homeAppErrorText(voice.error, { locale: rawLocale })
                : state?.on && summary
                  ? `${summary.assistants} · ${summary.devices}`
                  : state
                    ? w.off
                    : w.lead}
            </Text>
            {summary ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {summary.shared}
              </Text>
            ) : null}
            {!owner ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {w.onlyOwner}
              </Text>
            ) : null}
          </View>
          <Switch
            value={on}
            onValueChange={(next) => {
              setProblem(null);
              set.mutate({ on: next }, { onError: fail });
            }}
            disabled={!owner || !state || set.isPending}
            accessibilityLabel={w.switch}
            accessibilityRole="switch"
            testID="homebox-voice-switch"
            {...switchColors(theme, on)}
            style={{ minHeight: 44 }}
          />
        </View>
        <ErrorLine text={problem} />
      </View>
      {owner && state?.on ? (
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 13,
            gap: 12,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          {pairing ? (
            <View testID="homebox-voice-pairing" style={{ gap: 12, alignItems: 'flex-start' }}>
              <Text size={14} weight={600} accessibilityRole="header">
                {w.pairingTitle}
              </Text>
              <View
                style={{
                  padding: 8,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  backgroundColor: theme.colors.sf,
                }}
              >
                <QrCode value={pairing.qrPayload} size={160} label={w.qrLabel} />
              </View>
              <Text size={14} lh={1.45} color={theme.colors.ink2}>
                {voicePairingText(pairing, rawLocale)}
              </Text>
              <Text size={18} weight={600} mono selectable tracking={0.06}>
                {formatMatterManualCode(pairing.manualCode)}
              </Text>
              <Button variant="secondary" size="md" label={w.closePairing} onPress={() => setHidden(true)} />
            </View>
          ) : (
            <Button
              variant="secondary"
              size="md"
              label={w.add}
              busy={set.isPending}
              onPress={() => {
                setHidden(false);
                setProblem(null);
                set.mutate({ on: true, openPairing: true }, { onError: fail });
              }}
            />
          )}
        </View>
      ) : null}
    </Card>
  );
}

/** A device screen's own Voice assistants switch: shared with them or not, as the Home box keeps it. */
export function DeviceVoicePart({
  here,
  device,
}: {
  here: HomeBoxHere;
  device: { id: string; kind: DeviceKind; voice?: boolean | undefined };
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeDeviceSetupWords(rawLocale).voice;
  const voice = useHomeVoice(here.app);
  const update = useHomeDeviceChanges(here.app).update;
  const [problem, setProblem] = useState<string | null>(null);
  const shared = deviceVoiceOn(device);
  const on =
    update.isPending && typeof update.variables?.voice === 'boolean' ? update.variables.voice : shared;
  const bridgeOff = voice.data ? !voice.data.on : false;
  return (
    <Card>
      <View testID="homebox-device-voice" style={{ paddingHorizontal: 16, paddingVertical: 13, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
            <Text size={15} weight={500}>
              {w.device}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {on ? w.deviceOn : w.deviceOff}
            </Text>
            {bridgeOff ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {w.bridgeOff}
              </Text>
            ) : null}
          </View>
          <Switch
            value={on}
            onValueChange={(next) => {
              setProblem(null);
              update.mutate(
                { device: device.id, voice: next },
                { onError: (e) => setProblem(homeAppErrorText(e, { locale: rawLocale })) },
              );
            }}
            disabled={update.isPending}
            accessibilityLabel={w.device}
            accessibilityRole="switch"
            {...switchColors(theme, on)}
            style={{ minHeight: 44 }}
          />
        </View>
        <ErrorLine text={problem} />
      </View>
    </Card>
  );
}
