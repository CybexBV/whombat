/**
 * A dashboard's outdoor widgets in the phone app: the weather forecast the Home box shares, garden watering from the
 * water workflow and the alarm's status (docs/design/dashboard-widgets.md, the Outside page of the mockups). What each
 * shows and offers comes from `@whombat/client/home-box-app` (`dashOutdoor.ts`); watering and the alarm are rehearsals
 * and say so. The alarm card only reads: arming and disarming stay in the alarm's own card. Controls stay greyed while
 * control is paused or the Home box can't be reached.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashAlarmRow,
  type DashboardSection,
  type DashGardenZone,
  type DashOutdoorPlace,
  type DashSky,
  dashOutdoorWords,
  dashWeatherView,
} from '@whombat/client/home-box-app';
import { useDashAlarm, useDashGarden } from '@whombat/client/home-box-app/react';
import CloudRain from 'lucide-react-native/icons/cloud-rain';
import CloudSnow from 'lucide-react-native/icons/cloud-snow';
import Sprout from 'lucide-react-native/icons/sprout';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useHomeAlarmPlace } from '../../../homeBoxApp/alarmHere';
import { HomeWeatherRow } from '../../../homeBoxApp/HomeConnectRows';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { mixColor } from '../../../ui/HomeMark';
import {
  ChevronRight,
  Cloud,
  CloudSun,
  DoorOpen,
  Droplets,
  Fence,
  Info,
  LockKeyhole,
  type LucideIcon,
  ShieldCheck,
  Sun,
  TriangleAlert,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import type { DashCtx } from './sections';

const STROKE = 1.75;

/** The weather, garden and alarm widgets; any other kind draws nothing here. */
export function OutdoorWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'weather':
      return <WeatherCard widget={widget} ctx={ctx} />;
    case 'garden':
      return <GardenCard widget={widget} ctx={ctx} />;
    case 'alarm':
      return <AlarmCard widget={widget} ctx={ctx} />;
    default:
      return null;
  }
}

/* The card ------------------------------------------------------------------------------------------------------- */

function Card({
  kind,
  icon: Glyph,
  title,
  side,
  children,
}: {
  kind: 'weather' | 'garden' | 'alarm';
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      testID={`dash-widget-${kind}`}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 18,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 15 }}>
        <Glyph size={21} color={theme.colors.brand} strokeWidth={STROKE} />
        <Text size={18} weight={600} tracking={-0.025} accessibilityRole="header" style={{ flexShrink: 1 }}>
          {title}
        </Text>
        {side ? (
          <View style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center' }}>{side}</View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Side({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

function Big({ children, testID }: { children: string; testID?: string }) {
  return (
    <Text size={29} weight={600} tracking={-0.055} lh={1.24} testID={testID}>
      {children}
    </Text>
  );
}

function Small({ children, color }: { children: ReactNode; color?: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.38} color={color ?? theme.colors.mut}>
      {children}
    </Text>
  );
}

function Quiet({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text size={14} lh={1.45} color={theme.colors.mut} testID={testID}>
      {children}
    </Text>
  );
}

function Foot({
  icon: Glyph,
  warn = false,
  children,
}: {
  icon: LucideIcon;
  warn?: boolean;
  children: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ marginTop: 'auto', paddingTop: 14 }}>
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
          paddingTop: 12,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
        }}
      >
        <Glyph size={16} color={warn ? theme.colors.warnText : theme.colors.ok} strokeWidth={STROKE} />
        <View style={{ flex: 1 }}>
          <Small>{children}</Small>
        </View>
      </View>
    </View>
  );
}

/** A link or button in the card's head, at least 44 points to touch. */
function HeadLink({ label, spoken, onPress }: { label: string; spoken: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="link"
      accessibilityLabel={spoken}
      onPress={onPress}
      feedback="fade"
      ringRadius={6}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ minHeight: 28, justifyContent: 'center' }}
    >
      <Text size={14} weight={500} color={theme.colors.brand} numberOfLines={1}>
        {label}
      </Text>
    </Touchable>
  );
}

function Button({
  label,
  spoken,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  spoken: string;
  disabled: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      testID={testID}
      style={{
        minHeight: 44,
        paddingHorizontal: 13,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text size={14} weight={500}>
        {label}
      </Text>
    </Touchable>
  );
}

function Row({ first, children }: { first: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 60,
        paddingVertical: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {children}
    </View>
  );
}

function titleOf(widget: DashboardSection, fallback: string): string {
  return widget.title?.trim() || fallback;
}

/** The clock, read again each minute so hours that are over leave the forecast. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/* Weather -------------------------------------------------------------------------------------------------------- */

const SKY_ICON: Record<DashSky, LucideIcon> = {
  clear: Sun,
  partly_cloudy: CloudSun,
  cloudy: Cloud,
  rain: CloudRain,
  snow: CloudSnow,
};

function WeatherCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const theme = useTheme();
  const o = ctx.o;
  const w = useMemo(() => dashOutdoorWords(o.locale).weather, [o.locale]);
  const now = useMinute();
  const here = useHomeBoxScope();
  const api = here?.state.phase === 'open' ? here.state.api : here?.version;
  const minor = api?.major === 2 ? api.minor : null;
  const view = useMemo(
    () => dashWeatherView(ctx.view.forecast, now, o, minor),
    [ctx.view.forecast, now, o, minor],
  );
  const title = titleOf(widget, w.title);
  const side = view.source ? <Side>{view.source}</Side> : null;
  if (view.state !== 'shown')
    return (
      <Card kind="weather" icon={CloudSun} title={title} side={side}>
        <Quiet testID={`dash-weather-${view.state}`}>{view.text}</Quiet>
        {view.state === 'none' ? <HomeWeatherRow small /> : null}
      </Card>
    );
  const Now = SKY_ICON[view.sky];
  return (
    <Card kind="weather" icon={CloudSun} title={title} side={side}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 15 }}>
        <Now size={48} color={theme.colors.brand} strokeWidth={STROKE} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Big>{view.temperature}</Big>
          <Small>{view.line}</Small>
        </View>
      </View>
      <View
        style={{ flexDirection: 'row', justifyContent: 'space-between', paddingTop: 14, marginTop: 'auto' }}
      >
        {view.hours.map((h) => {
          const Sky = SKY_ICON[h.sky];
          return (
            <View
              key={h.key}
              accessible
              accessibilityLabel={h.spoken}
              style={{ alignItems: 'center', gap: 7 }}
              testID="dash-weather-hour"
            >
              <Text size={12} mono color={theme.colors.mut}>
                {h.label}
              </Text>
              <Sky size={21} color={theme.colors.brand} strokeWidth={STROKE} />
              <Text size={14} mono tracking={-0.045}>
                {h.temperature}
              </Text>
              <Text size={12} mono color={mixColor(theme.chart.chart1, theme.colors.ink, 0.76)}>
                {h.rain}
              </Text>
            </View>
          );
        })}
      </View>
      <Foot icon={view.stale ? TriangleAlert : Droplets} warn={view.stale}>
        {view.foot}
      </Foot>
    </Card>
  );
}

/* Garden watering ------------------------------------------------------------------------------------------------ */

function GardenCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeAlarmPlace(useHomeBoxScope());
  const w = dashOutdoorWords(ctx.o.locale).garden;
  const title = titleOf(widget, w.title);
  if (!place)
    return (
      <Card kind="garden" icon={Sprout} title={title}>
        <Quiet>{w.older}</Quiet>
      </Card>
    );
  return <GardenLive place={place} title={title} ctx={ctx} />;
}

function GardenLive({ place, title, ctx }: { place: DashOutdoorPlace; title: string; ctx: DashCtx }) {
  const theme = useTheme();
  const o: HomeViewOptions = ctx.o;
  const w = dashOutdoorWords(o.locale).garden;
  const navigation = useAppNavigation();
  const g = useDashGarden(place, o);
  const v = g.view;
  const open = (
    <HeadLink
      label={w.open}
      spoken={w.openSpoken}
      onPress={() => navigation.navigate('HomeBoxWorkflows', { box: place.box, kind: 'water' })}
    />
  );
  if (!('zones' in v))
    return (
      <Card kind="garden" icon={Sprout} title={title}>
        <Quiet testID={`dash-garden-${v.state}`}>{v.text}</Quiet>
      </Card>
    );
  const can = g.live && !ctx.still && !g.sending;
  const button = (z: DashGardenZone) => {
    if (z.watering && v.stop)
      return (
        <Button
          label={w.stop}
          spoken={w.stopSpoken}
          disabled={!can || g.noGrant.has(v.stop.key)}
          onPress={g.stopAll}
          testID="dash-garden-stop"
        />
      );
    if (!z.run) return null;
    return (
      <Button
        label={w.simulate}
        spoken={z.run.spoken}
        disabled={!can || g.noGrant.has(z.run.view.key)}
        onPress={() => g.simulate(z)}
        testID="dash-garden-simulate"
      />
    );
  };
  return (
    <Card kind="garden" icon={Sprout} title={title} side={open}>
      <Big testID={`dash-garden-${v.state}`}>{v.headline}</Big>
      {v.line ? <Small>{v.line}</Small> : null}
      {v.zones.length ? (
        <View style={{ marginTop: 10 }}>
          {v.zones.map((z, i) => (
            <Row key={z.key} first={i === 0}>
              <Sprout size={21} color={theme.colors.brand} strokeWidth={STROKE} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text size={15} weight={600}>
                  {z.label}
                </Text>
                {z.detail ? <Small>{z.detail}</Small> : null}
              </View>
              {button(z)}
            </Row>
          ))}
        </View>
      ) : v.state === 'shown' ? (
        <View style={{ marginTop: 10 }}>
          <Quiet>{w.noZones}</Quiet>
        </View>
      ) : null}
      {!place.connected ? (
        <View style={{ marginTop: 10 }} accessibilityLiveRegion="polite">
          <Small>{w.offline}</Small>
        </View>
      ) : null}
      {g.notice ? (
        <View
          style={{ marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}
          accessibilityLiveRegion={g.notice.alert ? 'assertive' : 'polite'}
          accessibilityRole={g.notice.alert ? 'alert' : undefined}
        >
          <View style={{ flex: 1 }}>
            <Small color={g.notice.alert ? theme.colors.bad : undefined}>{g.notice.text}</Small>
          </View>
          <HeadLink label={w.hide} spoken={w.hide} onPress={g.dismiss} />
        </View>
      ) : null}
      <Foot icon={Info}>{v.foot}</Foot>
    </Card>
  );
}

/* Alarm ---------------------------------------------------------------------------------------------------------- */

const ROW_ICON: Record<DashAlarmRow['icon'], LucideIcon> = {
  zone: DoorOpen,
  lock: LockKeyhole,
  gate: Fence,
};

function AlarmCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeAlarmPlace(useHomeBoxScope());
  const w = dashOutdoorWords(ctx.o.locale).alarm;
  const title = titleOf(widget, w.title);
  if (!place)
    return (
      <Card kind="alarm" icon={ShieldCheck} title={title}>
        <Quiet>{w.older}</Quiet>
      </Card>
    );
  return <AlarmLive place={place} title={title} ctx={ctx} />;
}

function AlarmLive({ place, title, ctx }: { place: DashOutdoorPlace; title: string; ctx: DashCtx }) {
  const theme = useTheme();
  const o = ctx.o;
  const words = dashOutdoorWords(o.locale);
  const w = words.alarm;
  const navigation = useAppNavigation();
  const a = useDashAlarm(place, o);
  const v = a.view;
  const toAlarm = () => navigation.navigate('HomeBox', { box: place.box });
  if (v.state !== 'shown')
    return (
      <Card kind="alarm" icon={ShieldCheck} title={title}>
        <Quiet testID={`dash-alarm-${v.state}`}>{v.text}</Quiet>
        {v.state === 'failed' ? (
          <View style={{ marginTop: 14, alignItems: 'flex-start' }}>
            <Button label={w.readAgain} spoken={w.readAgain} disabled={false} onPress={a.readAgain} />
          </View>
        ) : null}
      </Card>
    );
  const tone = (r: DashAlarmRow) => (r.tone === 'bad' ? theme.colors.bad : theme.colors.warnText);
  return (
    <Card
      kind="alarm"
      icon={ShieldCheck}
      title={title}
      side={<HeadLink label={w.open} spoken={w.openSpoken} onPress={toAlarm} />}
    >
      {v.partitions.length > 1 ? (
        <View
          accessibilityRole="tablist"
          accessibilityLabel={w.partition}
          style={{
            flexDirection: 'row',
            gap: 2,
            padding: 3,
            marginBottom: 12,
            borderRadius: 10,
            backgroundColor: theme.colors.sf2,
          }}
        >
          {v.partitions.map((p) => {
            const on = p.id === v.partition;
            return (
              <Touchable
                key={p.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                onPress={() => a.choose(p.id)}
                feedback="fade"
                ringRadius={8}
                style={{
                  flex: 1,
                  minHeight: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 8,
                  backgroundColor: on ? theme.colors.sf : 'transparent',
                }}
              >
                <Text size={13} weight={on ? 600 : 400} color={on ? theme.colors.ink : theme.colors.mut}>
                  {p.name}
                </Text>
              </Touchable>
            );
          })}
        </View>
      ) : null}
      <Big testID={`dash-alarm-${v.phase}`}>{v.headline}</Big>
      <Small>{v.line}</Small>
      {v.rows.length ? (
        <View style={{ marginTop: 10 }}>
          {v.rows.map((r, i) => {
            const Glyph = ROW_ICON[r.icon];
            return (
              <Touchable
                key={r.key}
                accessibilityRole="link"
                accessibilityLabel={`${r.name}, ${r.problem}`}
                onPress={toAlarm}
                feedback="wash"
                testID="dash-alarm-row"
              >
                <Row first={i === 0}>
                  <Glyph size={21} color={tone(r)} strokeWidth={STROKE} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text size={15} weight={600}>
                      {r.name}
                    </Text>
                  </View>
                  <Text size={15} color={r.tone === 'bad' ? theme.colors.bad : theme.colors.ink}>
                    {r.problem}
                  </Text>
                  <ChevronRight size={16} color={theme.colors.mut} strokeWidth={STROKE} />
                </Row>
              </Touchable>
            );
          })}
        </View>
      ) : null}
      {v.fault ? (
        <View style={{ marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={STROKE} />
          <View style={{ flex: 1 }}>
            <Small>{v.fault}</Small>
          </View>
        </View>
      ) : null}
      {!v.fresh || !place.connected ? (
        <View style={{ marginTop: 10 }}>
          <Small>{place.connected ? v.checked : `${words.offline} ${v.checked}`}</Small>
        </View>
      ) : null}
      <Foot icon={Info}>{v.foot}</Foot>
    </Card>
  );
}
