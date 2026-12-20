/**
 * A person's phone battery sharing in a Home box's Settings on the phone (Home API 2.27, `app.sensors`): off until they
 * choose, on this phone, what it shares (its battery level, whether it charges), who sees it (only them, or everyone in
 * the home) and for how long; nothing is picked for them. Their own sharings with when each ends and Stop, Send now
 * for this phone's, and what people share with everyone. The phone measures only while the app is open and in front
 * (`appSensorsHere.ts`, kept by the Home box's pages); in the background, offline or without a sharing it measures
 * nothing. Never where the phone is or its network. The demo's made-up phone sends its made-up battery
 * (`phoneBattery.ts`), never the phone's own.
 */
import {
  APP_SENSOR_KINDS,
  type AppSensorAudience,
  type AppSensorDays,
  type AppSensorKind,
  fillWords,
  HOME_APP_SENSOR_EMPTY_DRAFT,
  type HomeAppSensorDraft,
  homeAppErrorText,
  homeAppSensorChoice,
  homeAppSensorHouseholdView,
  homeAppSensorMineView,
  homeAppSensorRefusalText,
  homeAppSensorReportText,
  homeAppSensorsAccess,
  homeAppSensorsSpoken,
  homeAppSensorsWords,
  homeAppSensorTermOptions,
  homeAppSensorThisBinding,
  homeMoveInWhen,
  homeThisWayKind,
} from '@whombat/client/home-box-app';
import {
  useHomeAppSensorChange,
  useHomeAppSensorReport,
  useHomeAppSensorsHousehold,
  useHomeAppSensorsMine,
  useHomeMe,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ShieldCheck, Smartphone, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { homeVersionOf, useAppInFront, useHalfMinuteClock } from './appSensorsHere';
import { useHomeDevice } from './device';
import { Pill, Tick } from './HomeChoices';
import type { HomeBoxHere } from './here';
import { MoveChip } from './moveParts';
import { homePhoneBattery } from './phoneBattery';

type Words = ReturnType<typeof homeAppSensorsWords>;

/** Whether Settings shows phone battery sharing: a Home box from 2.27. */
export function homeAppSensorsPartShown(here: HomeBoxHere): boolean {
  return homeAppSensorsSpoken(homeVersionOf(here));
}

export function HomeAppSensorsPart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  const w = useMemo(() => homeAppSensorsWords(rawLocale), [rawLocale]);
  const connected = here.state.phase === 'open';
  const spoken = homeAppSensorsSpoken(homeVersionOf(here));
  const me = useHomeMe(here.app, spoken && connected);
  const way = homeThisWayKind(me.data?.ways);
  // The phone app on a phone: it may start this phone's sharing once it knows its own way in is a phone's.
  const access = homeAppSensorsAccess({ version: homeVersionOf(here), surface: 'phone', way, connected });
  const shown = access.view === 'shown';
  const mine = useHomeAppSensorsMine(here.app, shown && connected);
  const household = useHomeAppSensorsHousehold(here.app, shown && connected);
  const change = useHomeAppSensorChange(here.app, here.box);
  const now = useHalfMinuteClock();
  const binding = homeAppSensorThisBinding(mine.data, now);
  const canReport = useAppInFront() && access.view === 'shown' && access.canBind;
  const device = useHomeDevice();
  const report = useHomeAppSensorReport(canReport ? here.app : null, binding, homePhoneBattery(device));
  const [draft, setDraft] = useState<HomeAppSensorDraft>(HOME_APP_SENSOR_EMPTY_DRAFT);
  const mineView = useMemo(
    () => (mine.data ? homeAppSensorMineView(mine.data, now, o) : null),
    [mine.data, now, o],
  );
  const householdView = useMemo(
    () => (household.data ? homeAppSensorHouseholdView(household.data, now, o) : null),
    [household.data, now, o],
  );
  const s = change.state;
  // Started: the next choice starts from nothing again.
  useEffect(() => {
    if (s.status === 'bound') setDraft(HOME_APP_SENSOR_EMPTY_DRAFT);
  }, [s.status]);
  if (!shown) return null;
  const lost = s.status === 'lost';
  const canStop = access.canStop && !change.sending && !lost;
  const knowsWay = !connected || !me.isPending;
  const picked = homeAppSensorChoice(draft);
  const toggleSensor = (k: AppSensorKind, on: boolean) => {
    change.dismiss();
    setDraft((d) => ({ ...d, sensors: on ? [...d.sensors, k] : d.sensors.filter((x) => x !== k) }));
  };
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <Card label={w.title.toUpperCase()}>
      <View style={{ padding: 16, gap: 10 }} testID="home-app-sensors">
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {w.lead}
        </Text>
        <Note icon="privacy" testID="home-app-sensors-privacy">
          {`${w.privacy} ${w.foreground}`}
        </Note>
        {/* While the session is being set up the connection line says so: not reaching it isn't news yet. */}
        {!connected && here.state.phase !== 'connecting' ? (
          <Note icon="warn" testID="home-app-sensors-offline">
            {w.access.offline}
          </Note>
        ) : knowsWay && access.noBind === 'not_phone' ? (
          <Note icon="phone" testID="home-app-sensors-not-phone">
            {w.notPhone}
          </Note>
        ) : null}
        <ChangeNote state={s} w={w} o={o} onRetry={() => void change.retry()} sending={change.sending} />
      </View>
      {access.canBind && knowsWay ? (
        <View style={[{ padding: 16, gap: 8 }, line]} testID="home-app-sensors-choose">
          <Legend>{w.sensors.legend}</Legend>
          {APP_SENSOR_KINDS.map((k) => (
            <Tick
              key={k}
              label={w.sensors[k]}
              checked={draft.sensors.includes(k)}
              onChange={(on) => toggleSensor(k, on)}
              disabled={change.sending || lost}
              testID={`home-app-sensors-sensor-${k}`}
            />
          ))}
          <Legend>{w.audience.legend}</Legend>
          <View accessibilityRole="radiogroup" accessibilityLabel={w.audience.legend} style={{ gap: 2 }}>
            {(['self', 'household'] as const satisfies readonly AppSensorAudience[]).map((a) => (
              <View key={a}>
                <Pill
                  label={w.audience[a]}
                  role="radio"
                  chosen={draft.audience === a}
                  onPress={() => {
                    change.dismiss();
                    setDraft((d) => ({ ...d, audience: a }));
                  }}
                  testID={`home-app-sensors-audience-${a}`}
                />
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {a === 'self' ? w.audience.selfLine : w.audience.householdLine}
                </Text>
              </View>
            ))}
          </View>
          <Legend>{w.days.legend}</Legend>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={w.days.legend}
            style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
          >
            {homeAppSensorTermOptions(o).map((t) => (
              <Pill
                key={t.days}
                label={t.label}
                role="radio"
                chosen={draft.days === t.days}
                onPress={() => {
                  change.dismiss();
                  setDraft((d) => ({ ...d, days: t.days as AppSensorDays }));
                }}
                testID={`home-app-sensors-days-${t.days}`}
              />
            ))}
          </View>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {w.days.line}
          </Text>
          {binding ? (
            <Text size={13} lh={1.45} color={theme.colors.ink2} testID="home-app-sensors-replace-line">
              {w.replaceLine}
            </Text>
          ) : null}
          {!picked.ok ? (
            <View testID="home-app-sensors-missing" accessibilityLiveRegion="polite">
              {picked.missing.map((m) => (
                <Text key={m} size={12.5} lh={1.4} color={theme.colors.mut}>
                  {w.choose[m]}
                </Text>
              ))}
            </View>
          ) : null}
          <Button
            label={
              s.status === 'sending' && s.change.kind === 'bind' ? w.binding : binding ? w.replace : w.bind
            }
            disabled={!picked.ok || lost}
            busy={change.sending}
            onPress={() => {
              if (picked.ok) void change.bind(picked.choice);
            }}
          />
        </View>
      ) : null}
      <View style={[{ padding: 16, gap: 10 }, line]} testID="home-app-sensors-mine">
        <Legend>{w.mine.title}</Legend>
        {mine.isError && !mineView ? (
          <ErrorLine text={w.access.failed} />
        ) : !mineView ? (
          connected ? (
            <MoveChip tone="plain" text={w.access.loading} busy />
          ) : null
        ) : mineView.length === 0 ? (
          <Text size={13.5} color={theme.colors.mut} testID="home-app-sensors-none">
            {w.mine.none}
          </Text>
        ) : (
          mineView.map((b) => (
            <View key={b.binding} style={{ gap: 3 }} testID={`home-app-sensors-binding-${b.binding}`}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text size={14.5} weight={600}>
                  {b.device}
                </Text>
                {b.thisOne ? <MoveChip tone="plain" text={w.mine.thisPhone} /> : null}
              </View>
              <Text size={13} lh={1.4} color={theme.colors.ink2}>
                {b.shares}
              </Text>
              <Text size={12.5} lh={1.4} color={b.active ? theme.colors.mut : theme.colors.warnText}>
                {b.until}
              </Text>
              {b.readings.map((r) => (
                <Text
                  key={r.sensor}
                  size={13}
                  lh={1.4}
                  color={r.fresh ? theme.colors.ink2 : theme.colors.mut}
                  testID={`home-app-sensors-reading-${r.sensor}-${r.fresh ? 'fresh' : 'stale'}`}
                >
                  {`${r.label}: ${r.value} · ${r.when}`}
                </Text>
              ))}
              {b.noReading ? (
                <Text size={12.5} color={theme.colors.mut}>
                  {b.noReading}
                </Text>
              ) : null}
              {b.active ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                  <Button
                    label={
                      s.status === 'sending' && s.change.kind === 'revoke' && s.change.binding === b.binding
                        ? w.stopping
                        : w.stop
                    }
                    accessibilityLabel={`${w.stop} · ${b.device}`}
                    variant="secondary"
                    disabled={!canStop}
                    onPress={() => void change.revoke(b.binding)}
                  />
                  {b.thisOne && canReport ? (
                    <Button
                      label={report.sending ? w.sending : w.sendNow}
                      variant="quiet"
                      busy={report.sending}
                      onPress={() => void report.send()}
                    />
                  ) : null}
                </View>
              ) : null}
              {b.thisOne && b.active ? <ReportLine state={report.state} w={w} o={o} /> : null}
            </View>
          ))
        )}
      </View>
      <View style={[{ padding: 16, gap: 10 }, line]} testID="home-app-sensors-household">
        <Legend>{w.household.title}</Legend>
        {household.isError && !householdView ? (
          <ErrorLine text={w.access.failed} />
        ) : !householdView ? (
          connected ? (
            <MoveChip tone="plain" text={w.access.loading} busy />
          ) : null
        ) : (
          <>
            {householdView.phones.map((p) => (
              <View key={p.key} style={{ gap: 2 }} testID="home-app-sensors-phone">
                <Text size={14} weight={600}>
                  {p.title}
                </Text>
                {p.readings.map((r) => (
                  <Text
                    key={r.sensor}
                    size={13}
                    lh={1.4}
                    color={r.fresh ? theme.colors.ink2 : theme.colors.mut}
                  >
                    {`${r.label}: ${r.value} · ${r.when}`}
                  </Text>
                ))}
                {p.noReading ? (
                  <Text size={12.5} color={theme.colors.mut}>
                    {p.noReading}
                  </Text>
                ) : null}
              </View>
            ))}
            {householdView.more || householdView.none ? (
              <Text size={13} color={theme.colors.mut}>
                {householdView.more ?? householdView.none}
              </Text>
            ) : null}
          </>
        )}
      </View>
    </Card>
  );
}

function Legend({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} weight={600} color={theme.colors.ink} accessibilityRole="header" style={{ marginTop: 4 }}>
      {children}
    </Text>
  );
}

function Note({
  children,
  icon,
  testID,
}: {
  children: string;
  icon: 'privacy' | 'phone' | 'warn';
  testID?: string;
}) {
  const theme = useTheme();
  const warn = icon === 'warn';
  const Glyph = icon === 'privacy' ? ShieldCheck : icon === 'phone' ? Smartphone : TriangleAlert;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}

type ChangeState = ReturnType<typeof useHomeAppSensorChange>['state'];

/** What the last start or stop did: started (until when), stopped, refused, failed, or lost with Try again. */
function ChangeNote({
  state: s,
  w,
  o,
  onRetry,
  sending,
}: {
  state: ChangeState;
  w: Words;
  o: { locale: string };
  onRetry: () => void;
  sending: boolean;
}) {
  if (s.status === 'bound')
    return (
      <View accessibilityLiveRegion="polite">
        <Note icon="privacy" testID={`home-app-sensors-bound-${s.again ? 'again' : 'new'}`}>
          {fillWords(s.again ? w.boundAgain : w.bound, { when: homeMoveInWhen(s.binding.expires, o) })}
        </Note>
      </View>
    );
  if (s.status === 'revoked')
    return (
      <View accessibilityLiveRegion="polite">
        <Note icon="privacy" testID={`home-app-sensors-stopped-${s.again ? 'again' : 'new'}`}>
          {s.again ? w.stoppedAgain : w.stopped}
        </Note>
      </View>
    );
  if (s.status === 'refused')
    return (
      <View accessibilityRole="alert">
        <Note icon="warn" testID={`home-app-sensors-refused-${s.why}`}>
          {homeAppSensorRefusalText(s.why, o)}
        </Note>
      </View>
    );
  if (s.status === 'failed')
    return (
      <View accessibilityRole="alert">
        <Note icon="warn" testID="home-app-sensors-failed">
          {homeAppErrorText(s.error, o)}
        </Note>
      </View>
    );
  if (s.status === 'lost')
    return (
      <View style={{ gap: 8 }} accessibilityRole="alert">
        <Note icon="warn" testID="home-app-sensors-lost">
          {w.lost}
        </Note>
        <View testID="home-app-sensors-try-again">
          <Button label={w.tryAgain} variant="secondary" disabled={sending} onPress={onRetry} />
        </View>
      </View>
    );
  return null;
}

type ReportState = ReturnType<typeof useHomeAppSensorReport>['state'];

/** What this phone's last report did: sent, nothing to send, refused or failed. */
function ReportLine({ state: r, w, o }: { state: ReportState; w: Words; o: { locale: string } }) {
  const theme = useTheme();
  const text =
    r.status === 'reported'
      ? homeAppSensorReportText(r.out, o)
      : r.status === 'nothing'
        ? w.noBattery
        : r.status === 'refused'
          ? homeAppSensorRefusalText(r.why, o)
          : r.status === 'failed'
            ? homeAppErrorText(r.error, o)
            : null;
  if (!text) return null;
  const warn = r.status === 'refused' || r.status === 'failed';
  return (
    <Text
      size={12.5}
      lh={1.4}
      color={warn ? theme.colors.warnText : theme.colors.mut}
      accessibilityLiveRegion="polite"
      testID={`home-app-sensors-report-${r.status}`}
    >
      {text}
    </Text>
  );
}
