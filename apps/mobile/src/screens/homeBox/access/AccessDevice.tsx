/**
 * The page of a gate, garage door or lock on the phone: its state large with its drawing and buttons, what happened
 * there, and for the owner changing it, testing it and who may open it. A device that is only a part of one says so and
 * leads to it.
 */
import type { DeviceRow } from '@whombat/client/home-box';
import {
  ACCESS_SCENE,
  type AccessKind,
  accessSceneShapes,
  fillWords,
  homeAccessWords,
  isAccessKind,
} from '@whombat/client/home-box-app';
import {
  type HomeAccessPlace,
  useAccessHistory,
  useAccessSetup,
  useHomeDoors,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import Svg, { Rect, Text as SvgText } from 'react-native-svg';
import { useI18n } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../parts';
import { type AccessPanel, AccessPanels } from './AccessPanels';
import {
  AccessActions,
  AccessConfirm,
  AccessMark,
  AccessNotes,
  useAccessPlace,
  useToneColor,
} from './accessParts';

export function AccessScene({ kind, open }: { kind: AccessKind; open: number | null }) {
  const { colors } = useTheme();
  const fill = { frame: colors.line2, beyond: colors.sf2, door: colors.ink2 };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`access-scene-${open === null ? 'unknown' : Math.round(open)}`}
      style={{
        width: '100%',
        maxWidth: 260,
        aspectRatio: ACCESS_SCENE.width / ACCESS_SCENE.height,
        alignSelf: 'center',
      }}
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${ACCESS_SCENE.width} ${ACCESS_SCENE.height}`}>
        {accessSceneShapes(kind, open).map((s) => (
          <Rect
            key={s.key}
            x={s.x}
            y={s.y}
            width={s.width}
            height={s.height}
            rx={s.radius}
            fill={s.unknown ? 'none' : fill[s.part]}
            {...(s.unknown && { stroke: colors.mut, strokeWidth: 1.5, strokeDasharray: '5 4' })}
          />
        ))}
        {open === null ? (
          <SvgText
            x={ACCESS_SCENE.width / 2}
            y={58}
            fontSize={24}
            fontWeight="600"
            fill={colors.mut}
            textAnchor="middle"
          >
            ?
          </SvgText>
        ) : null}
      </Svg>
    </View>
  );
}

export function AccessDevice({ device, onGone }: { device: string; onGone: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeAccessWords(rawLocale);
  const color = useToneColor();
  const place = useAccessPlace();
  const doors = useHomeDoors(place, { devices: [device] });
  const door = doors.doors[0];
  if (!door)
    return (
      <HomeCard>
        <View style={{ padding: 16, gap: 10 }}>
          <Text size={14} color={theme.colors.mut}>
            {doors.failed ?? w.line.reading}
          </Text>
          {doors.failed ? <HomeSmallButton label={w.act.again} onPress={doors.retry} /> : null}
        </View>
      </HomeCard>
    );
  const { view } = door;
  return (
    <>
      <HomeCard>
        <View style={{ padding: 16, gap: 14 }} testID={`access-device-${view.state}`}>
          <AccessScene kind={view.kind} open={view.open} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <AccessMark view={view} size={52} />
            <View style={{ flex: 1 }} accessibilityLiveRegion="polite">
              <Text
                size={25}
                weight={700}
                lh={1.2}
                tracking={-0.02}
                color={color(view.tone) ?? theme.colors.ink}
              >
                {view.word}
              </Text>
              {view.line ? (
                <Text size={14.5} lh={1.45} color={color(view.line.tone) ?? theme.colors.mut}>
                  {view.line.text}
                </Text>
              ) : null}
            </View>
          </View>
          <AccessActions door={door} wide onPress={(action, held) => doors.press(device, action, held)} />
          <AccessNotes door={door} />
          {view.beam && view.beam.text !== view.line?.text ? (
            <Text size={13} color={theme.colors.warnText}>
              {view.beam.text}
            </Text>
          ) : null}
          {view.last || view.battery ? (
            <Text
              size={13.5}
              lh={1.45}
              color={theme.colors.mut}
              style={{ paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}
            >
              {[view.last, view.battery].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
        </View>
      </HomeCard>
      <AccessHistory place={place} device={device} />
      {place.owner ? <OwnerCard place={place} device={device} name={view.name} onGone={onGone} /> : null}
      <AccessConfirm confirm={doors.confirm} />
    </>
  );
}

function AccessHistory({ place, device }: { place: HomeAccessPlace; device: string }) {
  const theme = useTheme();
  const color = useToneColor();
  const w = homeAccessWords(place.o.locale);
  const history = useAccessHistory(place, device);
  return (
    <HomeCard>
      <HomeCardHead title={w.history.title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 12 }} testID="access-history">
        {history.rows.length === 0 ? (
          <Text size={14} color={theme.colors.mut}>
            {history.failed ?? (history.loading ? w.line.reading : w.history.empty)}
          </Text>
        ) : (
          history.rows.map((r, i) => (
            <View
              key={r.key}
              accessible
              style={{
                paddingVertical: 10,
                gap: 1,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={14.5} color={color(r.tone) ?? theme.colors.ink}>
                {r.text}
              </Text>
              {r.why ? (
                <Text size={13} color={theme.colors.mut}>
                  {r.why}
                </Text>
              ) : null}
              <Text size={13} color={theme.colors.mut}>
                {r.when}
              </Text>
            </View>
          ))
        )}
        {history.more ? (
          <HomeSmallButton label={w.history.more} disabled={history.reading} onPress={history.more} />
        ) : null}
      </View>
    </HomeCard>
  );
}

function OwnerCard({
  place,
  device,
  name,
  onGone,
}: {
  place: HomeAccessPlace;
  device: string;
  name: string;
  onGone: () => void;
}) {
  const theme = useTheme();
  const ws = homeAccessWords(place.o.locale).setup;
  const state = useAccessSetup(place);
  const [panel, setPanel] = useState<AccessPanel | null>(null);
  if (state.wrongRoute)
    return (
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {ws.wrongRoute}
      </Text>
    );
  if (!state.answer) return null;
  const kinds = [
    ['form', ws.edit],
    ['test', ws.test],
    ['rights', ws.rights],
    ['remove', ws.remove],
  ] as const;
  return (
    <HomeCard>
      <HomeCardHead title={ws.title} />
      <View
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 16, paddingTop: 0 }}
        testID="access-owner"
      >
        {kinds.map(([kind, label]) => (
          <HomeSmallButton
            key={kind}
            label={label}
            accessibilityLabel={`${label}, ${name}`}
            onPress={() => setPanel({ kind, device })}
          />
        ))}
      </View>
      <AccessPanels place={place} state={state} panel={panel} onPanel={setPanel} onGone={onGone} />
    </HomeCard>
  );
}

/** What a relay, contact or motor belongs to: that door is what moves and what tells, not this page. */
export function AccessPartOf({
  device,
  onOpen,
}: {
  device: Pick<DeviceRow, 'kind' | 'partOf'>;
  onOpen: (device: string) => void;
}) {
  const theme = useTheme();
  const place = useAccessPlace();
  const w = homeAccessWords(place.o.locale);
  const door = useHomeDoors(place, { devices: device.partOf ? [device.partOf] : [] }).doors[0];
  const of = device.partOf;
  if (!place.spoken || !of || isAccessKind(device.kind)) return null;
  const name = door?.view.name ?? of;
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 8 }} testID={`access-part-of-${of}`}>
        <HomeSmallButton label={fillWords(w.partOf, { name })} onPress={() => onOpen(of)} />
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {fillWords(w.partOfLine, { name })}
        </Text>
      </View>
    </HomeCard>
  );
}
