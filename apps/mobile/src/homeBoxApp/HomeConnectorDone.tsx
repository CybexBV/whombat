/**
 * Something is connected: what came in, then what to do with it. Each suggestion of the connector's story is a button
 * into a place this phone has for this person and this Home box; one that isn't there isn't shown.
 */
import { StackActions } from '@react-navigation/native';
import { homeRulesSpoken } from '@whombat/client/home-box';
import {
  type ConnectorPage,
  connectionsWords,
  connectorPageWords,
  homeCamerasSpoken,
  homeSafetySpoken,
  type StoryAfter,
  type StoryDoor,
} from '@whombat/client/home-box-app';
import { type ReactNode, useEffect, useRef } from 'react';
import { AccessibilityInfo, findNodeHandle, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, ChevronRight } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { useTextRoom } from '../ui/textRoom';
import { homeVersionOf } from './appSensorsHere';
import { EndRow, IN_CARD, LogoTile, StoryTile } from './connectorLook';
import { useStage } from './connectorStage';
import type { HomeBoxHere } from './here';

type Doors = (door: StoryDoor) => (() => void) | null;

/** Where each suggestion leads on the phone, or null where this person or this box doesn't have it. */
export function useConnectorDoors(
  here: HomeBoxHere,
  back: string,
  /** The camera to fill in, and the way to a broker's or an ESPHome device's own devices. */
  own: { camera?: string | null; devices?: (() => void) | null } = {},
): Doors {
  const navigation = useAppNavigation();
  const { box, powers } = here;
  const version = homeVersionOf(here);
  const push = (name: string, params: object) => navigation.dispatch(StackActions.push(name, params));
  const tab = (tab?: string) =>
    navigation.navigate({ name: 'HomeBox', params: { box, ...(tab && { tab }) }, merge: true } as never);
  return (door) => {
    switch (door) {
      case 'routine':
        return powers.setUp && homeRulesSpoken(version)
          ? () => push('HomeRuleEdit', { homeBox: box, back })
          : null;
      case 'scene':
        return powers.setUp && homeRulesSpoken(version)
          ? () => push('HomeSceneEdit', { room: null, homeBox: box, back })
          : null;
      case 'pictures':
        return powers.decide && homeCamerasSpoken(version)
          ? () =>
              push('HomeBoxSettings', {
                box,
                section: 'security',
                back,
                ...(own.camera && { cameraAccess: own.camera }),
              })
          : null;
      case 'warnings':
        return powers.setUp && homeSafetySpoken(version)
          ? () => push('HomeBoxSettings', { box, section: 'security', back })
          : null;
      case 'control':
        return powers.decide ? () => tab('energy') : null;
      case 'energy':
        return () => tab('energy');
      case 'devices':
        return own.devices ?? null;
      case 'dashboard':
        return () => tab();
    }
  };
}

/** These only show something; there is nothing to set up. */
const SHOWS: ReadonlySet<StoryDoor> = new Set(['energy', 'dashboard']);

/** “Start with one of these”, with only what leads somewhere. */
export function ConnectorAfter({ after, doors }: { after: readonly StoryAfter[]; doors: Doors }) {
  const theme = useTheme();
  const room = useTextRoom();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const open = after.flatMap((one) => {
    const run = doors(one.door);
    return run ? [{ ...one, run }] : [];
  });
  if (!open.length) return null;
  return (
    <View style={{ gap: 12 }} testID="connector-after">
      <Text size={18} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
        {connectorPageWords(rawLocale).title.after}
      </Text>
      {open.map((one) => {
        const label = t(SHOWS.has(one.door) ? 'homeConnect.look' : 'homeConnect.setUp');
        return (
          <View
            key={one.key}
            style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}
          >
            <EndRow
              inset={IN_CARD}
              lead={<StoryTile icon={one.icon} />}
              leadWidth={36}
              indent={48}
              words={[
                { text: one.title, size: 15 },
                { text: one.text, size: 14 },
              ]}
              endWidth={room.button(label)}
              end={
                <Button
                  variant="secondary"
                  label={label}
                  accessibilityLabel={`${label}: ${one.title}`}
                  onPress={one.run}
                  style={{ paddingHorizontal: 16 }}
                />
              }
            >
              <View style={{ gap: 2 }}>
                <Text size={15} weight={600} lh={1.35}>
                  {one.title}
                </Text>
                <Text size={14} lh={1.45} color={theme.colors.mut}>
                  {one.text}
                </Text>
              </View>
            </EndRow>
          </View>
        );
      })}
      {open.some((one) => one.door === 'routine' || one.door === 'scene') ? (
        <Text size={14} lh={1.45} color={theme.colors.mut}>
          {t('homeConnect.checkEach')}
        </Text>
      ) : null}
    </View>
  );
}

/** What came in, each leading to its own page. */
export function CameIn({
  devices,
  open,
  children,
}: {
  devices: readonly { id: string; name: string }[];
  open: (device: string) => void;
  children?: ReactNode;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <View style={{ gap: 12 }}>
      <View style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}>
        {devices.map((device, i) => (
          <Touchable
            key={device.id}
            accessibilityRole="button"
            accessibilityLabel={`${t('homeConnect.look')}: ${device.name}`}
            feedback="wash"
            onPress={() => open(device.id)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 52,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderTopWidth: i ? 1 : 0,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={15} weight={600} lh={1.35} style={{ flex: 1 }}>
              {device.name}
            </Text>
            <ChevronRight size={17} color={theme.colors.mut} />
          </Touchable>
        ))}
      </View>
      {children}
    </View>
  );
}

const NAMED = 3;

export function ConnectorDone({
  page,
  title,
  came = [],
  line = null,
  doors,
  children,
  close,
  testID,
}: {
  page: Pick<ConnectorPage, 'logo' | 'name' | 'after'> | null;
  /** “UniFi Protect is connected”, or what was put back. */
  title: string;
  /** What came in, by name. */
  came?: readonly string[];
  /** What to know about it now: that nobody sees pictures yet. */
  line?: string | null;
  doors: Doors | null;
  /** Between what came and the suggestions: Undo, the devices to open. */
  children?: ReactNode;
  close: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const stage = useStage();
  const head = useRef<View>(null);
  // Once, as it appears: a later read of the home leaves the person where they are.
  useEffect(() => {
    stage?.at('done', null, undefined);
    stage?.toTop();
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      const node = on && head.current ? findNodeHandle(head.current) : null;
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
  }, [stage]);
  const more = came.length - NAMED;
  const names = came.slice(0, NAMED).join(', ');
  const cameText = !came.length
    ? null
    : more > 0
      ? t('homeConnect.cameInMore', { names, count: String(more) })
      : t('homeConnect.cameIn', { names });
  return (
    <View testID={testID ?? 'connector-done'}>
      <HomeCard>
        <View style={{ padding: 18, gap: 18 }}>
          <View
            ref={head}
            accessible
            accessibilityRole="header"
            accessibilityLabel={[title, cameText, line].filter(Boolean).join(' ')}
            style={{ alignItems: 'center', gap: 8, paddingTop: 10 }}
          >
            {page ? (
              <View style={{ marginBottom: 8 }}>
                <LogoTile logo={page.logo} size={72} />
                <View
                  style={{
                    position: 'absolute',
                    right: -8,
                    bottom: -8,
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    borderWidth: 3,
                    borderColor: theme.colors.sf,
                    backgroundColor: theme.colors.ok,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Check size={14} color={theme.colors.sf} strokeWidth={3} />
                </View>
              </View>
            ) : null}
            <Text size={24} weight={700} lh={1.15} tracking={-0.02} style={{ textAlign: 'center' }}>
              {title}
            </Text>
            {[cameText, line].map((said) =>
              said ? (
                <Text key={said} size={15} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
                  {said}
                </Text>
              ) : null,
            )}
          </View>
          {children}
          {page && doors ? <ConnectorAfter after={page.after} doors={doors} /> : null}
          <Button variant="secondary" label={connectionsWords(rawLocale).next.done} onPress={close} />
        </View>
      </HomeCard>
    </View>
  );
}
