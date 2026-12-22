import type {
  ChargerRow,
  ChargingSetupItem,
  ChargingSupplyRow,
  ClimateEquipmentRow,
  ClimateSetupItem,
  ClimateZoneRow,
  WaterOutput,
  WaterSetupItem,
  WorkflowDryRunCommand,
  WorkflowFeedGrant,
  WorkflowInputRow,
  WorkflowInterlockRow,
  WorkflowIssue,
  WorkflowItemRef,
  WorkflowWrite,
} from '@whombat/home-api/v2';
import { DRIVE_CHARGER } from '@whombat/home-api/v2/examples';
import {
  type Family,
  fixtures,
  type Item,
  iso,
  sensors as plainSensors,
  type Reading,
  same,
  system,
} from './fixtures';
import { readyClimate, readySensors, readyWater } from './ready';

const plain = fixtures(false);
// Both homes' devices exist on the bench: the one of 2.33 and the one of 2.57 and 2.58.
const inventory = {
  ...plain,
  climate: [...plain.climate, ...readyClimate(false)],
  water: [...plain.water, ...readyWater(plain.water)],
};
const sensors = new Map([...plainSensors, ...readySensors]);
/** What a value of the bench reads now. */
export const readingOf = (valueId: string): Reading | null => sensors.get(valueId) ?? null;
const off = { kind: 'on', on: false } as const;
const level = (value: number) => ({ kind: 'number', value, unit: '%' }) as const;
const watts = (value: number) => ({ kind: 'number', value, unit: 'W' }) as const;

// A snapshot of simulated equipment, shared by preview and status. Never call a device or a provider.
export function inspect(state: Family, items: Item[], now: number, preview = false) {
  const { kind, holds } = state;
  const issues: WorkflowIssue[] = [];
  const writes: WorkflowWrite[] = [];
  const dryRun: WorkflowDryRunCommand[] = [];
  const inputs: WorkflowInputRow[] = [];
  const interlocks: WorkflowInterlockRow[] = [];
  const zones: ClimateZoneRow[] = [];
  const equipment: ClimateEquipmentRow[] = [];
  const chargers: ChargerRow[] = [];
  const supplies: ChargingSupplyRow[] = [];
  const feeds: WorkflowFeedGrant[] = [];
  const issue = (path: string, code: WorkflowIssue['code'] = 'invalid') => {
    issues.push({ path, code, blocking: true });
  };
  const checkTime = (zone: string, path: string) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
    } catch {
      issue(path, 'bad_time_zone');
    }
  };
  const hold = (ref: WorkflowItemRef) => holds.find((h) => same(h.item, ref));
  const on = preview || state.enabled;
  const feed = (feed: 'weather' | 'tariff', stale: boolean) => {
    const at = iso(stale ? now - 3600000 : now);
    const freshness = stale ? 'stale' : 'fresh';
    feeds.push({ feed, needed: true, granted: true, sources: 1, freshness, at });
    inputs.push({ valueId: null, feed, role: feed, usedBy: [system], freshness, at, reading: null });
  };
  const units: Partial<Record<WorkflowInputRow['role'], string>> = {
    temperature: '°C',
    humidity: '%',
    surface: '°C',
    supply_temperature: '°C',
    setpoint: '°C',
    outdoor: '°C',
    phase_current: 'A',
    meter: 'm³',
    pump_power: 'W',
    charger_power: 'W',
    meter_power: 'W',
    charger_energy: 'kWh',
  };
  const input = (
    valueId: string,
    role: WorkflowInputRow['role'],
    ref: WorkflowItemRef,
    reading: Reading | null = sensors.get(valueId) ?? null,
  ) => {
    const unit = units[role];
    const wrongKind = reading && unit && (reading.kind !== 'number' || reading.unit !== unit);
    if (!reading || wrongKind)
      issue(`${ref.item}.${ref.id ?? 'settings'}.${role}`, !reading ? 'value_missing' : 'wrong_reading');
    inputs.push({
      valueId,
      feed: null,
      role,
      usedBy: [ref],
      freshness: wrongKind ? 'wrong_kind' : reading ? 'fresh' : 'missing',
      at: reading ? iso(now) : null,
      reading: wrongKind ? null : reading,
    });
    return !wrongKind && reading?.kind === 'number' ? reading.value : null;
  };
  const owners = new Map<string, string>();
  const claim = (key: string, path: string, code: WorkflowIssue['code'] = 'duplicate') => {
    const other = owners.get(key);
    if (other) {
      issue(other, code);
      issue(path, code);
    }
    owners.set(key, path);
  };
  const write = (
    path: string,
    item: WorkflowItemRef,
    valueId: string,
    op: WorkflowWrite['op'],
    measures: (string | undefined)[],
  ) => {
    claim(`write:${valueId}`, path, 'other_writer');
    const measuredBy = [...new Set(measures.filter((m): m is string => !!m))];
    if (!measuredBy.length) return issue(path, 'no_measured_feedback');
    if (measuredBy.includes(valueId)) issue(path, 'feedback_not_independent');
    writes.push({ item, valueId, op, measuredBy });
  };
  const required = (...sections: Item['section'][]) => {
    for (const section of sections) if (!items.some((i) => i.section === section)) issue(section);
  };
  const interlock = (
    id: string,
    valueId: string,
    scope: WorkflowItemRef[],
    effect: WorkflowInterlockRow['effect'],
    when: { kind: string; on?: boolean; open?: boolean },
  ) => {
    const reading = sensors.get(valueId);
    input(valueId, 'interlock', { item: 'interlock', id });
    const known = reading && reading.kind === when.kind && (reading.kind === 'on' || reading.kind === 'open');
    if (reading && !known) issue(`interlock.${id}`, 'wrong_reading');
    const active =
      reading?.kind === 'on'
        ? reading.on === when.on
        : reading?.kind === 'open' && reading.open === when.open;
    interlocks.push({
      interlock: id,
      scope,
      effect,
      state: known ? (active ? 'active' : 'clear') : 'fails_safe',
      freshness: known ? 'fresh' : reading ? 'wrong_kind' : 'missing',
    });
  };
  const blocked = (item: WorkflowItemRef) =>
    interlocks.find((i) => i.state !== 'clear' && i.scope.some((s) => same(s, item)));

  // The wire schema has already checked each item against its own family's sections.
  if (kind === 'climate') {
    const setup = items as ClimateSetupItem[];
    const devices = setup.flatMap((s) => (s.section === 'equipment' ? [s.item] : []));
    const circuits = setup.flatMap((s) => (s.section === 'circuit' ? [s.item] : []));
    const settings = setup.find((s) => s.section === 'settings')?.item;
    required('equipment', 'zone', 'circuit', 'settings');
    if (settings?.useWeather) feed('weather', false);
    const role = (id: string, want: string, path: string, shared = false) => {
      if (!devices.some((d) => d.id === id && d.role === want)) issue(path, 'unknown_ref');
      if (!shared) claim(`device:${id}`, path);
    };
    for (const c of circuits) {
      role(c.source, 'source', `circuit.${c.id}.source`);
      if (c.circulator) role(c.circulator, 'circulator', `circuit.${c.id}.circulator`);
      const ref = { item: 'circuit', id: c.id } as const;
      for (const id of c.changeover?.selectors ?? []) role(id, 'selector', `circuit.${c.id}.selectors`);
      if (c.changeover) input(c.changeover.mode.valueId, 'mode', ref);
      if (c.supply) input(c.supply.valueId, 'supply_temperature', ref);
    }
    const demand = new Map<string, { reason: string; protective: boolean }>();
    for (const s of setup) {
      if (s.section === 'exercise') checkTime(s.item.timeZone, 'exercise.timeZone');
      if (s.section === 'schedule') checkTime(s.item.timeZone, `schedule.${s.item.id}.timeZone`);
      if (s.section === 'group') role(s.item.supplyValve, 'valve', `group.${s.item.id}.supplyValve`);
      if (s.section === 'interlock') {
        const lock = s.item;
        for (const id of lock.appliesTo)
          if (!devices.some((d) => d.id === id)) issue(`interlock.${lock.id}`, 'unknown_ref');
        interlock(
          lock.id,
          lock.valueId,
          lock.appliesTo.map((id) => ({ item: 'equipment', id })),
          lock.effect,
          lock.when,
        );
      }
      if (s.section !== 'zone') continue;
      const z = s.item,
        ref = { item: 'zone', id: z.id } as const;
      for (const mode of ['heating', 'cooling'] as const) {
        const band = z[mode];
        if (!band) continue;
        if (!circuits.some((c) => c.id === band.circuit && (c.mode === mode || c.mode === 'changeover')))
          issue(`zone.${z.id}.${mode}.circuit`, 'unknown_ref');
        // One loop may heat and cool the same room.
        const both = mode === 'cooling' && !!z.heating;
        for (const v of band.valves)
          role(v, 'valve', `zone.${z.id}.${mode}.valves`, both && !!z.heating?.valves.includes(v));
      }
      const temperatures = z.temperatures.flatMap((id) => {
        const reading = input(id, 'temperature', ref);
        return reading === null ? [] : [reading];
      });
      const low = Math.min(...temperatures),
        high = Math.max(...temperatures);
      const humidity = z.humidity ? input(z.humidity, 'humidity', ref) : null;
      const surface = z.surface ? input(z.surface, 'surface', ref) : null;
      if (z.target?.from === 'thermostat') input(z.target.setpointValueId, 'setpoint', ref);
      if (z.target?.from === 'schedule') {
        const { schedule } = z.target;
        if (!setup.some((i) => i.section === 'schedule' && i.item.id === schedule))
          issue(`zone.${z.id}.target.schedule`, 'unknown_ref');
      }
      const sensors =
        temperatures.length !== z.temperatures.length
          ? 'unknown'
          : high - low > z.maxSpreadC
            ? 'contradictory'
            : 'ok';
      const heatBand = z.heating,
        coolBand = z.cooling;
      const frost = !!heatBand && low < heatBand.frostC;
      const overheat = !!heatBand && high >= heatBand.overheatC;
      const gamma = humidity ? Math.log(humidity / 100) + (17.62 * high) / (243.12 + high) : null;
      const dewBlocked =
        !!coolBand &&
        (gamma === null ||
          surface === null ||
          surface < (243.12 * gamma) / (17.62 - gamma) + coolBand.dewMarginC);
      const heat =
        on &&
        !!heatBand &&
        (frost || (!overheat && sensors === 'ok' && high < heatBand.comfortC - heatBand.hysteresisC / 2));
      const cool =
        on &&
        !!coolBand &&
        sensors === 'ok' &&
        !dewBlocked &&
        low > coolBand.comfortC + coolBand.hysteresisC / 2;
      zones.push({ zone: z.id, sensors, heat, cool, frost, overheat, dewBlocked });
      // Behind a supply valve, and on a source with a pump, the first room that asks brings the rest along.
      if (heat || cool) {
        const why = { reason: heat ? (frost ? 'frost' : 'comfort_heat') : 'comfort_cool', protective: frost };
        for (const g of setup)
          if (g.section === 'group' && g.item.zones.includes(z.id)) demand.set(g.item.supplyValve, why);
        const c = circuits.find((x) => x.id === (heat ? heatBand : coolBand)?.circuit);
        if (c?.changeover) {
          if (c.circulator) demand.set(c.circulator, { reason: 'sequence', protective: false });
          demand.set(c.source, { reason: 'sequence', protective: false });
        }
      }
      if (heat)
        for (const id of heatBand?.valves ?? [])
          demand.set(id, { reason: frost ? 'frost' : 'comfort_heat', protective: frost });
      if (cool)
        for (const id of coolBand?.valves ?? [])
          demand.set(id, { reason: 'comfort_cool', protective: false });
    }
    const vent = setup.find((s) => s.section === 'ventilation')?.item;
    let fan = 0;
    if (vent) {
      role(vent.fan, 'fan', 'ventilation.fan');
      const ref = { item: 'ventilation', id: null } as const;
      const humidity = Math.max(...vent.humidity.map((id) => input(id, 'humidity', ref) ?? 0));
      const outdoor = vent.outdoor ? input(vent.outdoor, 'outdoor', ref) : null;
      const cap = outdoor === null || outdoor <= vent.frostOutdoorC;
      let stage = vent.baseStage;
      if (humidity >= (vent.stages[stage + 1]?.upPct ?? Infinity)) stage++;
      fan = vent.stages[cap ? Math.min(stage, vent.frostMaxStage) : stage]?.levelPercent ?? 0;
      demand.set(vent.fan, { reason: cap ? 'ventilation_frost' : 'ventilation_stage', protective: cap });
    }
    for (const [index, d] of devices.entries()) {
      const ref = { item: 'equipment', id: d.id } as const,
        path = `equipment[${index}]`;
      // One device may be two pieces: a heat pump's own switch, and what it is told to do.
      const parts = inventory.climate.filter(
        (s) => s.section === 'equipment' && s.item.deviceId === d.deviceId,
      );
      const known = parts.find((s) => s.section === 'equipment' && s.item.valueId === d.valueId) ?? parts[0];
      if (known?.section !== 'equipment') issue(`${path}.deviceId`, 'device_missing');
      else if (known.item.valueId !== d.valueId || known.item.role !== d.role)
        issue(`${path}.valueId`, 'not_writable');
      else if (d.feedbackValueId !== known.item.feedbackValueId && d.feedbackValueId !== d.valueId)
        issue(`${path}.feedbackValueId`, 'value_missing');
      const isLevel = d.role === 'fan' || d.role === 'valve';
      const switched = !isLevel || (d.role === 'valve' && d.drive !== undefined);
      const tellsMode = d.role === 'selector' && d.write.as === 'heat_cool';
      write(path, ref, d.valueId, tellsMode ? 'mode' : switched ? 'switch' : 'level', [d.feedbackValueId]);
      input(
        d.feedbackValueId,
        'feedback',
        ref,
        d.role === 'selector' ? (sensors.get(d.feedbackValueId) ?? null) : switched ? off : level(0),
      );
      const until = hold(ref)?.until;
      const lock = blocked(ref);
      const action = demand.get(d.id);
      const target = d.role === 'valve' ? d.openPercent : d.role === 'fan' ? fan : true;
      const pending =
        on &&
        action &&
        !lock &&
        (!until || action.protective) &&
        dryRun.length < (settings?.commandsPerTick ?? 0);
      if (pending && action)
        dryRun.push({
          item: ref,
          valueId: d.valueId,
          command: switched ? { op: 'switch', on: true } : { op: 'level', percent: Number(target) },
          ...action,
        });
      equipment.push({
        equipment: d.id,
        role: d.role,
        status: pending ? 'pending' : 'idle',
        target: pending ? target : null,
        protective: pending ? !!action?.protective : false,
        override: until ? { by: 'person', until } : null,
        interlock: lock?.effect === 'stop' ? 'stop' : lock ? 'block' : 'none',
      });
    }
  }
  if (kind === 'water') {
    const setup = items as WaterSetupItem[];
    const sources = setup.flatMap((s) => (s.section === 'supply' ? [s.item] : []));
    const beds = setup.flatMap((s) => (s.section === 'zone' ? [s.item] : []));
    const settings = setup.find((s) => s.section === 'settings')?.item;
    required('settings', 'frost', 'zone', 'supply');
    if (settings) checkTime(settings.timeZone, 'settings.timeZone');
    if (
      setup.some(
        (s) =>
          (s.section === 'rain' && s.item.useWeather) ||
          (s.section === 'frost' && (!s.item.localValueId || s.item.forecastHours)),
      )
    )
      feed('weather', true);
    const outlets = inventory.water.flatMap((s) =>
      s.section === 'zone' && 'output' in s.item
        ? [s.item.output]
        : s.section === 'supply' && 'pump' in s.item
          ? [
              ...(s.item.pump ? [s.item.pump.output] : []),
              ...('mainValve' in s.item && s.item.mainValve ? [s.item.mainValve.output] : []),
            ]
          : [],
    );
    function outlet(
      ref: WorkflowItemRef,
      output: WaterOutput,
      measures: (string | undefined)[],
      running: boolean,
    ) {
      const path = `${ref.item}.${ref.id}.output`;
      const matched = outlets.find((o) => o.deviceId === output.deviceId);
      if (!matched) issue(path, 'device_missing');
      else if (matched.operation !== output.operation || matched.valueId !== output.valueId)
        issue(path, 'not_writable');
      write(path, ref, output.valueId, output.operation === 'switch' ? 'switch' : 'level', measures);
      if (running)
        dryRun.push({
          item: ref,
          valueId: output.valueId,
          command: { op: 'switch', on: false },
          reason: 'config_changed',
          protective: true,
        });
    }
    for (const s of sources) {
      const ref = { item: 'supply', id: s.id } as const;
      const running = state.runs.some((r) => beds.some((b) => b.id === r.zone && b.supplyId === s.id));
      if (s.meter) input(s.meter.valueId, 'meter', ref);
      if (s.pump) {
        const p = s.pump;
        if (p.power)
          input(
            p.power.valueId,
            'pump_power',
            ref,
            p.power.valueId === 'well-pump.power' ? watts(running ? 510 : 0) : null,
          );
        outlet({ item: 'pump', id: s.id }, p.output, [p.power?.valueId, s.meter?.valueId], running);
      }
      if (s.mainValve) {
        input(s.mainValve.feedback.valueId, 'feedback', ref, { kind: 'open', open: running });
        outlet(ref, s.mainValve.output, [s.mainValve.feedback.valueId], running);
      }
    }
    for (const z of beds) {
      const path = `zone.${z.id}`;
      const ref = { item: 'zone', id: z.id } as const;
      const supply = sources.find((s) => s.id === z.supplyId);
      if (!supply) issue(`${path}.supplyId`, 'unknown_ref');
      if (z.maxRunS > z.maxDailyS || (supply?.pump && z.maxRunS > supply.pump.maxRunS))
        issue(`${path}.maxRunS`, 'over_limit');
      const running = state.runs.some((r) => r.zone === z.id);
      if (z.feedback) {
        if (
          z.feedback.valueId !== z.output.deviceId.replace(/-valve$/, '-flow.on') ||
          z.feedback.reading !== 'on'
        )
          issue(`${path}.feedback`, 'wrong_reading');
        input(z.feedback.valueId, 'feedback', ref, { kind: 'on', on: running });
      }
      outlet(
        ref,
        z.output,
        [z.feedback?.valueId, supply?.meter?.valueId, supply?.pump?.power?.valueId],
        running,
      );
    }
    for (const s of setup) {
      if (s.section === 'frost' && s.item.localValueId) input(s.item.localValueId, 'outdoor', system);
      if (s.section === 'rain' && s.item.sensor) {
        const { valueId, reading } = s.item.sensor;
        const actual = sensors.get(valueId);
        if (actual && (actual.kind === 'number' ? actual.unit : actual.kind) !== reading)
          issue('rain.sensor', 'wrong_reading');
        input(valueId, 'rain', system);
      }
      if (s.section === 'interlock') {
        const lock = s.item;
        const scope: WorkflowItemRef[] = [];
        for (const id of lock.scope.zones) {
          if (!beds.some((z) => z.id === id)) issue(`interlock.${lock.id}.zones`, 'unknown_ref');
          scope.push({ item: 'zone', id });
        }
        for (const id of lock.scope.supplies) {
          if (!sources.some((z) => z.id === id)) issue(`interlock.${lock.id}.supplies`, 'unknown_ref');
          scope.push({ item: 'supply', id });
        }
        interlock(lock.id, lock.valueId, scope, lock.effect, lock.when);
      }
      if (s.section === 'program') {
        const daily = new Map<string, number>();
        for (const [index, step] of s.item.steps.entries()) {
          const path = `program.${s.item.id}.steps[${index}]`;
          const z = beds.find((b) => b.id === step.zoneId);
          if (!z) {
            issue(path, 'unknown_ref');
            continue;
          }
          const total = step.seconds + (daily.get(z.id) ?? 0);
          if (step.seconds > z.maxRunS || total > z.maxDailyS) issue(path, 'over_limit');
          daily.set(z.id, total);
        }
      }
    }
  }
  if (kind === 'charging') {
    const setup = items as ChargingSetupItem[];
    const devices = setup.flatMap((s) => (s.section === 'charger' ? [s.item] : []));
    required('charger');
    if (devices.some((c) => c.tariff)) feed('tariff', false);
    for (const s of setup) {
      if (s.section === 'charger') continue;
      const path = `${s.section}.${s.item.id}`;
      for (const id of s.item.chargers) {
        if (!devices.some((c) => c.id === id)) issue(path, 'unknown_ref');
        if (s.section === 'supply') claim(`supply:${id}`, path);
      }
      if (s.section === 'interlock') {
        const lock = s.item;
        interlock(
          lock.id,
          lock.valueId,
          lock.chargers.map((id) => ({ item: 'charger', id })),
          'block',
          lock.blockWhen,
        );
      } else {
        const p = s.item;
        const phases = p.phaseValueIds.map((id) => input(id, 'phase_current', { item: 'supply', id: p.id }));
        const fresh = phases.every((v) => v !== null);
        const highestA = fresh ? Math.max(...phases) : null;
        supplies.push({
          supply: p.id,
          limitA: p.limitA,
          highestA,
          fresh,
          lowering: highestA === null || highestA > p.limitA,
          chargers: p.chargers,
        });
      }
    }
    for (const c of devices) {
      const ref = { item: 'charger', id: c.id } as const,
        path = `charger.${c.id}`;
      const profile = inventory.charging.find(
        (s) => s.section === 'charger' && s.item.deviceId === c.deviceId,
      );
      if (profile?.section !== 'charger') issue(`${path}.deviceId`, 'device_missing');
      else {
        const known = profile.item;
        if (
          Object.entries(c.words).some(([k, v]) => v !== null && known.words[k as keyof typeof c.words] !== v)
        )
          issue(`${path}.words`, 'no_profile');
        if (
          (c.limits.maxCurrentA ?? 0) > (known.limits.maxCurrentA ?? 0) ||
          (c.limits.minCurrentA ?? 80) < (known.limits.minCurrentA ?? 0) ||
          (c.limits.nominalCurrentA ?? 0) > (known.limits.nominalCurrentA ?? 0) ||
          c.limits.maxPowerW > known.limits.maxPowerW
        )
          issue(`${path}.limits`, 'over_limit');
      }
      const word = (key: string) => `${c.deviceId}.${key}`;
      const power = word(c.words.power);
      const measures = [power, c.meter?.powerValueId];
      write(path, ref, word(c.words.switch), 'switch', measures);
      if (c.words.current) write(path, ref, word(c.words.current), 'current', measures);
      const held = holds.find((h) => same(h.item, ref) && h.hold !== 'yielded');
      const override =
        held?.until && (held.hold === 'pause' || held.hold === 'charge_now')
          ? { kind: held.hold, until: held.until }
          : null;
      const blocks: string[] = [];
      const supply = supplies.find((s) => s.chargers.includes(c.id));
      if (
        supply &&
        (supply.lowering ||
          supply.highestA === null ||
          supply.highestA + (c.limits.minCurrentA ?? c.limits.nominalCurrentA ?? 0) > supply.limitA)
      )
        blocks.push('supply_headroom');
      if (blocked(ref)) blocks.push('interlock');
      if (
        c.tariff &&
        (c.tariff.currency !== 'EUR' || c.tariff.maxImportPerKwh < 0.24) &&
        override?.kind !== 'charge_now'
      )
        blocks.push('tariff_high');
      if (override?.kind === 'pause') blocks.push('pause');
      // Only the invented drive has a plugged-in car. A pause and a hard limit both keep it stopped.
      const plugged = c.deviceId === DRIVE_CHARGER.deviceId;
      const current = c.limits.minCurrentA ?? c.limits.nominalCurrentA ?? 0;
      if (
        current * 230 > c.limits.maxPowerW ||
        c.limits.maxSessionKwh <= 4.2 ||
        c.limits.maxSessionMinutes <= 35
      )
        blocks.push('hard_limit');
      const yielded = holds.some((h) => same(h.item, ref) && h.hold === 'yielded') && on;
      const active = plugged && on && !yielded && !blocks.length;
      const measured = watts(active ? current * 230 : 0);
      input(power, 'charger_power', ref, measured);
      input(word(c.words.energy), 'charger_energy', ref, {
        kind: 'number',
        value: plugged ? 183.4 : 28.1,
        unit: 'kWh',
      });
      if (c.words.state)
        input(word(c.words.state), 'charger_state', ref, {
          kind: 'state',
          state: active ? 'charging' : 'idle',
        });
      if (c.meter)
        input(
          c.meter.powerValueId,
          'meter_power',
          ref,
          c.meter.powerValueId === 'drive-meter.power' ? measured : null,
        );
      chargers.push({
        charger: c.id,
        enabled: on,
        phase: yielded ? 'yielded' : active ? 'active' : 'idle',
        session:
          on && (plugged || yielded)
            ? {
                opened: iso(state.started - 2100000),
                firstStart: iso(state.started - 1800000),
                energyKwh: plugged ? 4.2 : null,
                measured: plugged,
                starts: 1,
              }
            : null,
        blocks,
        override,
        confirmedCurrentA: active ? current : null,
        stopReason: blocks[0] ?? null,
        simulated: true,
      });
      if (on && plugged)
        dryRun.push({
          item: ref,
          valueId: word(c.words.switch),
          command: { op: 'switch', on: active },
          reason: blocks[0] ?? 'charge',
          protective: !active,
        });
    }
  }
  return { issues, writes, dryRun, inputs, interlocks, equipment, zones, chargers, supplies, feeds };
}
