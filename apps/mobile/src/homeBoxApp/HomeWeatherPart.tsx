/**
 * Weather in a Home box's Settings on the phone (Home API 2.60): the owner's own sensors, the forecast of a whole
 * square, the solar panels with what they are expected to make, and what may use all of it. Every edit is checked with
 * the box after a moment, and Save confirms exactly what the page then shows. The map is a drawing of the square the
 * box names: no map service is asked, and the home's position isn't on it.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  compassPoint,
  connectionsWords,
  fillWords,
  type PanelForm,
  SOLAR_ARRAYS_MAX,
  solarText,
  tiltText,
  WEATHER_SENSORS,
  WEATHER_USES,
  type WeatherStatus,
  type WeatherWords,
  weatherAddPanels,
  weatherAreaText,
  weatherProblemText,
  weatherSensorChoices,
  weatherSquareText,
  weatherWords,
} from '@whombat/client/home-box-app';
import {
  type SourcesSetup,
  useHomePlace,
  useSourcesSetup,
  useWeatherSetup,
  type WeatherSetup,
} from '@whombat/client/home-box-app/react';
import { useMemo } from 'react';
import { Linking, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { DashSlider } from '../screens/homeBox/dashboards/parts';
import { PlaceSettingsCard } from '../screens/homeBox/HomeManageModals';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { tint } from '../ui/glanceColors';
import { Button } from '../ui/primitives';
import {
  AccessNote,
  ChangeOutcome,
  localInput,
  Pick,
  Plain,
  Quiet,
  SetupCard,
  TickRow,
} from './HomeConnectionParts';
import type { HomeBoxHere } from './here';
import { FieldLabel, PlainButton } from './parts';
import { Note } from './setupNote';

/** The owner's, on a box that has it. By another route, and while the session is away, the page says why. */
export function homeWeatherPartShown(
  here: HomeBoxHere,
  setup: Pick<SourcesSetup, 'access' | 'ready' | 'seen'>,
): boolean {
  return here.role === 'owner' && (setup.ready || (setup.seen && setup.access !== 'older'));
}
export const useWeatherHere = (here: HomeBoxHere | null) => useSourcesSetup(here, 'weather');

interface Part {
  page: WeatherSetup;
  w: WeatherWords;
  o: HomeViewOptions;
}
type Shown = Part & { status: WeatherStatus };

export function HomeWeatherPart({ here, locale }: { here: HomeBoxHere; locale: string }) {
  const timeZone = useHomePlace(here.app, here.state.phase === 'open').data?.timeZone;
  const o = useMemo(() => (timeZone ? { locale, timeZone } : { locale }), [locale, timeZone]);
  const w = weatherWords(locale);
  const c = connectionsWords(locale);
  const page = useWeatherSetup(here, locale);
  const { status, form } = page;
  if (!status || !form)
    return page.failed ? (
      <View style={{ gap: 12 }}>
        <Note warn live>
          {c.access.failed}
        </Note>
        <Button label={c.access.retry} onPress={page.refresh} />
      </View>
    ) : page.access === 'ready' ? (
      <Quiet live>{c.access.loading}</Quiet>
    ) : (
      <AccessNote access={page.access} w={c} />
    );
  const { credit } = status.area;
  return (
    <View style={{ gap: 16 }} testID="home-weather">
      <AccessNote access={page.access} w={c} />
      <Sensors page={page} status={status} w={w} o={o} />
      <Area here={here} page={page} status={status} w={w} o={o} />
      <Panels page={page} status={status} w={w} o={o} />
      <SetupCard title={w.uses}>
        <View>
          {WEATHER_USES.map((use) => (
            <View key={use} style={{ flexDirection: 'row' }}>
              <TickRow
                label={w.use[use]}
                checked={form.uses[use]}
                onChange={(on) => page.edit({ uses: { ...form.uses, [use]: on } })}
              />
            </View>
          ))}
        </View>
      </SetupCard>
      <Save page={page} w={w} o={o} />
      {status.older.length ? <Older page={page} status={status} w={w} o={o} /> : null}
      {/* Its licence asks for it, wherever the forecast shows. */}
      <PlainButton label={credit.text} onPress={() => void Linking.openURL(credit.url)} />
      <Quiet>{w.notice}</Quiet>
    </View>
  );
}

function Sensors({ page, status, w }: Shown) {
  const { form } = page;
  if (!form) return null;
  const rows = WEATHER_SENSORS.map((sensor) => ({
    sensor,
    choices: weatherSensorChoices(status, sensor),
  })).filter((r) => r.choices.length);
  return (
    <SetupCard title={w.sensors}>
      <Quiet>{rows.length ? w.sensorsLead : w.noSensors}</Quiet>
      {rows.map(({ sensor, choices }) => (
        <Pick
          key={sensor}
          label={w.sensor[sensor]}
          value={form.sensors[sensor] ?? ''}
          options={[
            { value: '', label: w.none },
            ...choices.map((x) => ({ value: x.value as string, label: x.name })),
          ]}
          onChange={(value) => page.edit({ sensors: { ...form.sensors, [sensor]: value || null } })}
        />
      ))}
    </SetupCard>
  );
}

function Area({ here, page, status, w, o }: Shown & { here: HomeBoxHere }) {
  const { form } = page;
  const { area } = status;
  if (!form) return null;
  const line = weatherAreaText(area, w, o);
  // The switch needs a place first, so the home's own place setting is right here.
  const place = !area.square;
  return (
    <>
      <SetupCard title={w.area}>
        <View style={{ flexDirection: 'row' }}>
          <TickRow
            bold
            label={w.area}
            hint={w.areaLead}
            checked={form.area}
            disabled={place && !form.area}
            onChange={(on) => page.edit({ area: on })}
            testID="weather-area"
          />
        </View>
        {place ? <Quiet warn>{w.place}</Quiet> : null}
        {area.square ? (
          <View style={{ gap: 6 }}>
            <SquareMap square={area.square} label={weatherSquareText(area.square, w)} />
            <Quiet>{weatherSquareText(area.square, w)}</Quiet>
          </View>
        ) : null}
        {line.text && !(place && area.state === 'no_position') ? (
          <Quiet warn={line.attention} live>
            {line.text}
          </Quiet>
        ) : null}
        <Quiet>{w.areaWho}</Quiet>
      </SetupCard>
      {place ? <PlaceSettingsCard here={here} /> : null}
    </>
  );
}

/** The square on a grid of its neighbours. A drawing, so nothing outside the box learns where it is. */
function SquareMap({
  square,
  label,
}: {
  square: NonNullable<WeatherStatus['area']['square']>;
  label: string;
}) {
  const theme = useTheme();
  const text = { fill: theme.colors.ink2, fontSize: 12 } as const;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg viewBox="0 0 250 150" width="100%" height={170}>
        {[0, 1, 2, 3, 4].flatMap((x) =>
          [0, 1, 2].map((y) => {
            const own = x === 2 && y === 1;
            return (
              <Rect
                key={`${x}-${y}`}
                x={x * 50 + 1}
                y={y * 50 + 1}
                width={48}
                height={48}
                rx={4}
                fill={own ? tint(theme.colors.brand, 0.18) : theme.colors.sf2}
                stroke={own ? theme.colors.brand : theme.colors.line}
                strokeWidth={own ? 2 : 1}
              />
            );
          }),
        )}
        <SvgText x={105} y={62} {...text}>
          {`${square.north}°`}
        </SvgText>
        <SvgText x={105} y={95} {...text}>
          {`${square.south}°`}
        </SvgText>
        <SvgText x={145} y={79} textAnchor="end" {...text}>
          {`${square.west}–${square.east}°`}
        </SvgText>
      </Svg>
    </View>
  );
}

function Panels({ page, status, w, o }: Shown) {
  const { form, change, problem } = page;
  if (!form) return null;
  const set = (key: string, patch: Partial<PanelForm>) =>
    page.edit({ panels: form.panels.map((x) => (x.key === key ? { ...x, ...patch } : x)) });
  // While the owner edits, the box's answer for this very form; else what is saved.
  const solar = solarText(
    page.dirty ? (page.current ? (change.preview?.solar ?? null) : null) : status.solar,
    w,
    o.locale,
  );
  return (
    <SetupCard title={w.panels} sub={w.panelsLead}>
      {form.panels.map((x) => (
        <Panel
          key={x.key}
          panel={x}
          w={w}
          wrong={problem?.problem === 'badPanel' && problem.panel === x.key}
          set={(patch) => set(x.key, patch)}
          remove={() => page.edit({ panels: form.panels.filter((y) => y.key !== x.key) })}
        />
      ))}
      {form.panels.length ? (
        <>
          <FormField
            {...localInput}
            label={w.inverter}
            hint={w.inverterHint}
            error={problem?.problem === 'badInverter' ? w.badInverter : null}
            keyboardType="decimal-pad"
            value={form.inverterKw}
            onChangeText={(inverterKw) => page.edit({ inverterKw })}
          />
          <View testID="weather-solar" accessibilityLiveRegion="polite" style={{ gap: 4 }}>
            {solar ? (
              <>
                <Plain bold>{solar.expect}</Plain>
                {solar.learned ? <Quiet>{solar.learned}</Quiet> : null}
              </>
            ) : (
              <Quiet>{page.dirty && !page.current && !problem ? w.checking : w.noExpect}</Quiet>
            )}
          </View>
        </>
      ) : null}
      <Button
        variant="secondary"
        label={w.addPanels}
        disabled={form.panels.length >= SOLAR_ARRAYS_MAX}
        onPress={() => page.edit(weatherAddPanels(form, o.locale, (status.area.square?.north ?? 1) <= 0))}
      />
    </SetupCard>
  );
}

function Panel({
  panel,
  w,
  wrong,
  set,
  remove,
}: {
  panel: PanelForm;
  w: WeatherWords;
  wrong: boolean;
  set: (patch: Partial<PanelForm>) => void;
  remove: () => void;
}) {
  const theme = useTheme();
  const facing = `${compassPoint(panel.direction, w)} · ${panel.direction}°`;
  return (
    <View
      testID="weather-panel"
      style={{ gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}
    >
      <FormField
        {...localInput}
        autoCapitalize="sentences"
        label={w.panelName}
        maxLength={80}
        value={panel.name}
        onChangeText={(name) => set({ name })}
      />
      <FormField
        {...localInput}
        label={w.kWp}
        error={wrong ? w.badPanel : null}
        keyboardType="decimal-pad"
        value={panel.kWp}
        onChangeText={(kWp) => set({ kWp })}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <FieldLabel>{`${w.tilt}: ${tiltText(panel.tilt, w)}`}</FieldLabel>
          <DashSlider
            label={w.tilt}
            value={panel.tilt}
            max={90}
            step={5}
            valueText={(v) => tiltText(v, w)}
            onSet={(tilt) => set({ tilt })}
          />
        </View>
        <Svg viewBox="0 0 48 48" width={48} height={48}>
          <Line x1={4} y1={40} x2={44} y2={40} stroke={theme.colors.line2} strokeWidth={2} />
          <Line
            x1={8}
            y1={40}
            x2={40}
            y2={40}
            stroke={theme.colors.brand}
            strokeWidth={4}
            strokeLinecap="round"
            transform={`rotate(${-panel.tilt} 8 40)`}
          />
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <FieldLabel>{`${w.direction}: ${facing}`}</FieldLabel>
          <DashSlider
            label={w.direction}
            value={panel.direction}
            max={355}
            step={5}
            valueText={(v) => `${compassPoint(v, w)}, ${v}°`}
            onSet={(direction) => set({ direction })}
          />
        </View>
        <Svg viewBox="0 0 48 48" width={48} height={48}>
          <Circle cx={24} cy={24} r={20} fill="none" stroke={theme.colors.line2} strokeWidth={2} />
          <Path
            d="M24 8 L30 26 L24 22 L18 26 Z"
            fill={theme.colors.brand}
            transform={`rotate(${panel.direction} 24 24)`}
          />
        </Svg>
      </View>
      <Button
        variant="secondary"
        wrap
        label={fillWords(w.removePanels, { name: panel.name || w.panelName })}
        onPress={remove}
      />
    </View>
  );
}

function Save({ page, w, o }: Part) {
  const c = connectionsWords(o.locale);
  const { change, current, dirty } = page;
  const own = change.change?.kind === 'settings';
  const problem = own && change.problem ? weatherProblemText(change.problem, w, o.locale) : null;
  if (!dirty && !(own && (change.saved || problem))) return null;
  const loses = current ? (change.preview?.loses ?? []) : [];
  return (
    <SetupCard title={w.confirmTitle} testID="weather-save">
      {current && change.preview?.fetches ? <Plain>{w.fetches}</Plain> : null}
      {loses.length ? <Quiet warn>{`${w.loses}: ${loses.map((r) => r.name).join(', ')}`}</Quiet> : null}
      <ChangeOutcome change={change} problem={problem} saved={w.saved} o={o} />
      {dirty ? (
        <>
          <Button
            label={w.save}
            busy={change.busy === 'confirm'}
            disabled={!page.ready || !!change.busy || !current || !change.preview}
            onPress={change.confirm}
          />
          {problem && change.problem?.is !== 'lost' ? (
            <Button
              variant="secondary"
              label={c.check.review}
              disabled={!!change.busy}
              onPress={page.again}
            />
          ) : null}
          <Button
            variant="secondary"
            label={c.cancel}
            disabled={change.busy === 'confirm'}
            onPress={page.reset}
          />
        </>
      ) : null}
    </SetupCard>
  );
}

function Older({ page, status, w, o }: Shown) {
  const c = connectionsWords(o.locale);
  const { change } = page;
  const own = change.change?.kind === 'stopOlder' ? change.change.feed : null;
  const problem = own && change.problem ? weatherProblemText(change.problem, w, o.locale) : null;
  return (
    <SetupCard title={w.older} sub={w.olderLead}>
      {status.older.map((f) => (
        <View key={f.feed} style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Plain bold>{f.name}</Plain>
              <Quiet>{`${w.olderWhat[f.what]} · ${w.olderState[f.state]}`}</Quiet>
            </View>
            <PlainButton
              grow={false}
              label={w.stop}
              accessibilityLabel={`${w.stop} · ${f.name}`}
              disabled={!page.ready || !!change.busy || page.dirty}
              onPress={() => page.stopOlder(f.feed)}
            />
          </View>
          {own === f.feed && change.preview ? (
            <>
              <Plain>{fillWords(w.stopTitle, { name: f.name })}</Plain>
              {change.preview.loses.length ? (
                <Quiet warn>{`${w.loses}: ${change.preview.loses.map((r) => r.name).join(', ')}`}</Quiet>
              ) : null}
              <Button label={w.stop} busy={!!change.busy} onPress={change.confirm} />
              <Button variant="secondary" label={c.cancel} onPress={change.clear} />
            </>
          ) : null}
        </View>
      ))}
      {problem ? <ChangeOutcome change={change} problem={problem} saved={w.saved} o={o} /> : null}
    </SetupCard>
  );
}
