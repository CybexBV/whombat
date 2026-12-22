/**
 * Weather in a Home box's Settings on the web (Home API 2.60): the owner's own sensors, the forecast of a whole square,
 * the solar panels with what they are expected to make, and what may use all of it. Every edit is checked with the box
 * after a moment, and Save confirms exactly what the page then shows. The map is a drawing of the square the box names:
 * no map service is asked, and the home's position isn't on it.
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
  useSourcesSetup,
  useWeatherSetup,
  type WeatherSetup,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, Plus, RefreshCw } from 'lucide-react';
import { useId } from 'react';
import { ToggleRow } from '../../components/Toggle';
import hb from '../homeBox/HomeBox.module.css';
import { PlaceSettingsRow } from '../homeBox/HomeManage';
import { Button, Card, Notice, useHouseholdOptions } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import { AccessNotice, ChangeOutcome, SelectField, TextField, Tick } from './HomeConnectionParts';
import s from './HomeConnections.module.css';
import p from './HomeWeather.module.css';

/** The owner's, on a box that has it. By another route, and while the session is away, the page says why. */
export function homeWeatherShown(
  here: HomeBoxHere,
  setup: Pick<SourcesSetup, 'access' | 'ready' | 'seen'>,
): boolean {
  return here.role === 'owner' && (setup.ready || (setup.seen && setup.access !== 'older'));
}
export const useWeatherHere = (here: HomeBoxHere | null) => useSourcesSetup(here, 'weather');

export function HomeWeatherPage({ here }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const w = weatherWords(o.locale);
  const c = connectionsWords(o.locale);
  const page = useWeatherSetup(here, o.locale);
  const { status, form } = page;
  if (!status || !form)
    return page.failed ? (
      <Notice
        icon={CircleAlert}
        role="alert"
        action={
          <Button icon={RefreshCw} onClick={page.refresh}>
            {c.access.retry}
          </Button>
        }
      >
        {c.access.failed}
      </Notice>
    ) : page.access === 'ready' ? (
      <p role="status">{c.access.loading}</p>
    ) : (
      <AccessNotice access={page.access} w={c} />
    );
  return (
    <div className={s.stack} data-home-weather="">
      <AccessNotice access={page.access} w={c} />
      <Sensors page={page} status={status} w={w} />
      <Area here={here} page={page} status={status} w={w} o={o} />
      <Panels page={page} status={status} w={w} o={o} />
      <Uses page={page} w={w} />
      <Save page={page} w={w} o={o} />
      {status.older.length ? <Older page={page} status={status} w={w} /> : null}
      <Credit status={status} w={w} />
    </div>
  );
}

interface Part {
  page: WeatherSetup;
  w: WeatherWords;
}
type Shown = Part & { status: WeatherStatus };

function Sensors({ page, status, w }: Shown) {
  const { form } = page;
  if (!form) return null;
  const rows = WEATHER_SENSORS.map((sensor) => ({
    sensor,
    choices: weatherSensorChoices(status, sensor),
  })).filter((r) => r.choices.length);
  return (
    <Card title={w.sensors}>
      <div className={s.body}>
        <p className={s.hint}>{rows.length ? w.sensorsLead : w.noSensors}</p>
        <div className={p.grid}>
          {rows.map(({ sensor, choices }) => (
            <SelectField
              key={sensor}
              label={w.sensor[sensor]}
              value={form.sensors[sensor] ?? ''}
              onChange={(event) =>
                page.edit({ sensors: { ...form.sensors, [sensor]: event.currentTarget.value || null } })
              }
            >
              <option value="">{w.none}</option>
              {choices.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.name}
                </option>
              ))}
            </SelectField>
          ))}
        </div>
      </div>
    </Card>
  );
}

function Area({ here, page, status, w, o }: Shown & { here: HomeBoxHere; o: HomeViewOptions }) {
  const { form } = page;
  const { area } = status;
  if (!form) return null;
  const line = weatherAreaText(area, w, o);
  // The credit says who made it. The switch needs a place first, so the home's own place setting is right here.
  const place = !area.square;
  return (
    <Card title={w.area}>
      <div className={s.body}>
        <ToggleRow
          label={w.area}
          hint={w.areaLead}
          checked={form.area}
          onCheckedChange={(on) => page.edit({ area: on })}
          {...(place && !form.area ? { locked: true, note: w.place } : {})}
        />
        {place ? (
          <div className={hb.card}>
            <dl className={hb.rows}>
              <PlaceSettingsRow here={here} />
            </dl>
          </div>
        ) : null}
        {area.square ? (
          <figure className={p.map}>
            <SquareMap square={area.square} label={weatherSquareText(area.square, w)} />
            <figcaption className={s.hint}>{weatherSquareText(area.square, w)}</figcaption>
          </figure>
        ) : null}
        {line.text && !(place && area.state === 'no_position') ? (
          <p role="status" className={line.attention ? s.warn : s.hint}>
            {line.text}
          </p>
        ) : null}
        <p className={s.hint}>{w.areaWho}</p>
      </div>
    </Card>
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
  const cells = [0, 1, 2, 3, 4];
  return (
    <svg viewBox="0 0 250 150" role="img" aria-label={label} className={p.square}>
      {cells.flatMap((x) =>
        [0, 1, 2].map((y) => (
          <rect
            key={`${x}-${y}`}
            x={x * 50 + 1}
            y={y * 50 + 1}
            width={48}
            height={48}
            rx={4}
            className={x === 2 && y === 1 ? p.own : p.cell}
          />
        )),
      )}
      <text x={105} y={62} className={p.degrees}>
        {square.north}°
      </text>
      <text x={105} y={95} className={p.degrees}>
        {square.south}°
      </text>
      <text x={145} y={79} textAnchor="end" className={p.degrees}>
        {square.west}–{square.east}°
      </text>
    </svg>
  );
}

function Panels({ page, status, w, o }: Shown & { o: HomeViewOptions }) {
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
    <Card
      title={w.panels}
      extra={
        <Button
          icon={Plus}
          disabled={form.panels.length >= SOLAR_ARRAYS_MAX}
          onClick={() => page.edit(weatherAddPanels(form, o.locale, (status.area.square?.north ?? 1) <= 0))}
        >
          {w.addPanels}
        </Button>
      }
    >
      <div className={s.body}>
        <p className={s.hint}>{w.panelsLead}</p>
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
            <TextField
              label={w.inverter}
              hint={w.inverterHint}
              error={problem?.problem === 'badInverter' ? w.badInverter : null}
              inputMode="decimal"
              value={form.inverterKw}
              onChange={(event) => page.edit({ inverterKw: event.currentTarget.value })}
            />
            <div className={p.expect} role="status" data-home-weather-solar="">
              {solar ? (
                <>
                  <b>{solar.expect}</b>
                  {solar.learned ? <span className={s.hint}>{solar.learned}</span> : null}
                </>
              ) : (
                <span className={s.hint}>
                  {page.dirty && !page.current && !problem ? w.checking : w.noExpect}
                </span>
              )}
            </div>
          </>
        ) : null}
      </div>
    </Card>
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
  const id = useId();
  return (
    <fieldset className={p.panel} data-home-weather-panel="">
      <legend className={s.legend}>{panel.name || w.panelName}</legend>
      <div className={p.grid}>
        <TextField
          label={w.panelName}
          maxLength={80}
          value={panel.name}
          onChange={(event) => set({ name: event.currentTarget.value })}
        />
        <TextField
          label={w.kWp}
          inputMode="decimal"
          error={wrong ? w.badPanel : null}
          value={panel.kWp}
          onChange={(event) => set({ kWp: event.currentTarget.value })}
        />
        <div className={p.dial}>
          <div className={s.field}>
            <label htmlFor={`${id}-tilt`}>
              {w.tilt}: {tiltText(panel.tilt, w)}
            </label>
            <input
              id={`${id}-tilt`}
              type="range"
              min={0}
              max={90}
              step={5}
              value={panel.tilt}
              aria-valuetext={tiltText(panel.tilt, w)}
              onChange={(event) => set({ tilt: Number(event.currentTarget.value) })}
            />
          </div>
          <svg viewBox="0 0 48 48" aria-hidden="true" className={p.drawing}>
            <line x1={4} y1={40} x2={44} y2={40} className={p.ground} />
            <line
              x1={8}
              y1={40}
              x2={40}
              y2={40}
              className={p.pane}
              transform={`rotate(${-panel.tilt} 8 40)`}
            />
          </svg>
        </div>
        <div className={p.dial}>
          <div className={s.field}>
            <label htmlFor={`${id}-direction`}>
              {w.direction}: {compassPoint(panel.direction, w)} · {panel.direction}°
            </label>
            <input
              id={`${id}-direction`}
              type="range"
              min={0}
              max={355}
              step={5}
              value={panel.direction}
              aria-valuetext={`${compassPoint(panel.direction, w)}, ${panel.direction}°`}
              onChange={(event) => set({ direction: Number(event.currentTarget.value) })}
            />
          </div>
          <svg viewBox="0 0 48 48" aria-hidden="true" className={p.drawing}>
            <circle cx={24} cy={24} r={20} className={p.ring} />
            <path
              d="M24 8 L30 26 L24 22 L18 26 Z"
              className={p.needle}
              transform={`rotate(${panel.direction} 24 24)`}
            />
          </svg>
        </div>
      </div>
      <div>
        <Button onClick={remove}>{fillWords(w.removePanels, { name: panel.name || w.panelName })}</Button>
      </div>
    </fieldset>
  );
}

function Uses({ page, w }: Part) {
  const { form } = page;
  if (!form) return null;
  return (
    <Card title={w.uses}>
      <div className={s.body}>
        <fieldset className={s.group}>
          <legend hidden>{w.uses}</legend>
          {WEATHER_USES.map((use) => (
            <Tick
              key={use}
              label={w.use[use]}
              checked={form.uses[use]}
              onChange={(on) => page.edit({ uses: { ...form.uses, [use]: on } })}
              data={use}
            />
          ))}
        </fieldset>
      </div>
    </Card>
  );
}

/** Stays in sight while something isn't saved yet. */
function Save({ page, w, o }: Part & { o: HomeViewOptions }) {
  const c = connectionsWords(o.locale);
  const { change, current, dirty } = page;
  const own = change.change?.kind === 'settings';
  const problem = own && change.problem ? weatherProblemText(change.problem, w, o.locale) : null;
  if (!dirty && !(own && (change.saved || problem))) return null;
  const loses = current ? (change.preview?.loses ?? []) : [];
  return (
    <div className={p.save} data-home-weather-save="">
      {current && change.preview?.fetches ? <p>{w.fetches}</p> : null}
      {loses.length ? (
        <p className={s.warn}>
          {w.loses}: {loses.map((r) => r.name).join(', ')}
        </p>
      ) : null}
      <ChangeOutcome change={change} problem={problem} saved={w.saved} o={o} />
      {dirty ? (
        <div className={s.actions}>
          <Button disabled={change.busy === 'confirm'} onClick={page.reset}>
            {c.cancel}
          </Button>
          {problem && change.problem?.is !== 'lost' ? (
            <Button disabled={!!change.busy} onClick={page.again}>
              {c.check.review}
            </Button>
          ) : null}
          <Button
            primary
            disabled={!page.ready || !!change.busy || !current || !change.preview}
            onClick={change.confirm}
          >
            {w.save}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Older({ page, status, w }: Shown) {
  const o = useHouseholdOptions();
  const c = connectionsWords(o.locale);
  const { change } = page;
  const own = change.change?.kind === 'stopOlder' ? change.change.feed : null;
  const problem = own && change.problem ? weatherProblemText(change.problem, w, o.locale) : null;
  return (
    <Card title={w.older}>
      <div className={s.body}>
        <p className={s.hint}>{w.olderLead}</p>
        <ul className={s.items}>
          {status.older.map((f) => (
            <li key={f.feed} className={s.item}>
              <div className={s.itemHead}>
                <span className={s.tick} style={{ cursor: 'default' }}>
                  <span>
                    <b>{f.name}</b>
                    <small>
                      {w.olderWhat[f.what]} · {w.olderState[f.state]}
                    </small>
                  </span>
                </span>
                <Button
                  label={`${w.stop} · ${f.name}`}
                  disabled={!page.ready || !!change.busy || page.dirty}
                  onClick={() => page.stopOlder(f.feed)}
                >
                  {w.stop}
                </Button>
              </div>
              {own === f.feed && change.preview ? (
                <div className={s.body}>
                  <p>{fillWords(w.stopTitle, { name: f.name })}</p>
                  {change.preview.loses.length ? (
                    <p className={s.warn}>
                      {w.loses}: {change.preview.loses.map((r) => r.name).join(', ')}
                    </p>
                  ) : null}
                  <div className={s.actions}>
                    <Button onClick={change.clear}>{c.cancel}</Button>
                    <Button primary disabled={!!change.busy} onClick={change.confirm}>
                      {w.stop}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {problem ? <ChangeOutcome change={change} problem={problem} saved={w.saved} o={o} /> : null}
      </div>
    </Card>
  );
}

/** Its licence asks for it, wherever the forecast shows. */
function Credit({ status, w }: { status: WeatherStatus; w: Shown['w'] }) {
  const { credit } = status.area;
  return (
    <p className={s.hint}>
      <a className={s.link} href={credit.url} target="_blank" rel="noreferrer">
        {credit.text}
      </a>{' '}
      {w.notice}
    </p>
  );
}
