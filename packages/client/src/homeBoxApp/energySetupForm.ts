/**
 * The questions only the owner can answer about the home's energy (Home API 2.56): the fields of each kind of
 * equipment and of the home's limits, as text while someone types, and back to what the box takes. No field is ever
 * filled in beforehand. What Home worked out itself stands beside the field, to take over with one tap.
 */
import { EnergyLimits, type EnergySetup, type EnergyUnit, EnergyUnitSettings } from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { energyUnitUsed, type HomeEnergySetupWords, homeEnergySetupWords } from './energySetup';
import { fillWords } from './words';

export type EnergyForm = Readonly<Record<string, string>>;

export interface EnergyField {
  key: string;
  label: string;
  hint: string | null;
  kind: 'number' | 'choice' | 'time';
  unit: string | null;
  /** In the field's own unit. */
  min: number;
  max: number;
  choices: { value: string; label: string }[];
  /** Common values, one tap each. */
  taps: number[];
}

/** Shown and typed in kilowatts; the box counts in watts. */
const KILO: ReadonlySet<string> = new Set(['ratedW', 'chargeW', 'contractWatts']);
const factor = (key: string) => (KILO.has(key) ? 1_000 : 1);

export const ENERGY_FUSES = [16, 20, 25, 35, 40, 50, 63, 80] as const;

const text = (n: number, locale?: string | null): string => {
  const decimals = Number.isInteger(n) ? 0 : Number.isInteger(Math.round(n * 1e6) / 1e5) ? 1 : 2;
  return formatHomeNumber(n, decimals, locale);
};

/** What someone typed as a number, with a comma or a point; null when it isn't one. */
export function energyNumber(typed: string): number | null {
  const clean = typed.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(clean) ? Number(clean) : null;
}

const number = (
  key: string,
  label: string,
  unit: string,
  min: number,
  max: number,
  hint: string | null = null,
): EnergyField => ({ key, label, hint, kind: 'number', unit, min, max, choices: [], taps: [] });
const choice = (
  key: string,
  label: string,
  choices: EnergyField['choices'],
  hint: string | null = null,
): EnergyField => ({ key, label, hint, kind: 'choice', unit: null, min: 0, max: 0, choices, taps: [] });

const phaseChoices = (w: HomeEnergySetupWords) => [
  { value: '1', label: w.settings.phase.one },
  { value: '3', label: w.settings.phase.three },
];

/** The questions of one unit, with those that only follow from another answer. */
export function energyUnitFields(
  setup: EnergySetup,
  unit: EnergyUnit,
  form: EnergyForm,
  locale?: string | null,
): EnergyField[] {
  const w = homeEnergySetupWords(locale);
  const s = w.settings;
  const live = unit.steers === 'live';
  const can = (command: string) => unit.commands.some((c) => c.command === command && c.value !== null);
  switch (unit.role) {
    case 'solar':
      // Only a home that may limit its panels needs to know how much they can make.
      return can('production_limit') ? [number('ratedW', s.ratedW, 'kW', 0.1, 100)] : [];
    case 'battery':
      return [
        number('capacityKwh', s.capacityKwh, 'kWh', 0.5, 1_000),
        ...(can('grid_target') ? [number('chargeW', s.chargeW, 'kW', 0.1, 100)] : []),
      ];
    case 'car_charger': {
      const range = unit.commands.find((c) => c.command === 'charge_current' && c.value !== null)?.range;
      const lowest = Math.max(6, Math.ceil(range?.min ?? 6));
      const highest = Math.min(80, Math.floor(range?.max ?? 80));
      const chargers = setup.units.filter((u) => u.role === 'car_charger' && energyUnitUsed(u)).length;
      return [
        ...(setup.limits.phases === 1 ? [] : [choice('phases', s.phases, phaseChoices(w))]),
        ...(setup.limits.phases !== 1 && form.phases === '1'
          ? [
              choice(
                'line',
                s.line,
                [1, 2, 3].map((n) => ({ value: String(n), label: String(n) })),
              ),
            ]
          : []),
        // A charger on one phase can't charge a car on three.
        ...(setup.limits.phases === 1 || form.phases === '1'
          ? []
          : [choice('carPhases', s.carPhases, phaseChoices(w), s.carPhasesSub)]),
        number('minA', s.minA, 'A', lowest, highest),
        number(
          'maxA',
          s.maxA,
          'A',
          Math.max(lowest, energyNumber(form.minA ?? '') ?? lowest),
          highest,
          s.maxASub,
        ),
        ...(chargers > 1
          ? [
              choice(
                'order',
                s.order,
                Array.from({ length: chargers }, (_, i) => ({
                  value: String(i + 1),
                  label: fillWords(s.orderAt, { n: String(i + 1), count: String(chargers) }),
                })),
              ),
            ]
          : []),
      ];
    }
    case 'hot_water':
      return [
        number('heaterW', s.heaterW, 'W', 100, 100_000, live ? s.shedSub : null),
        choice(
          'thermostat',
          s.thermostat,
          [
            { value: 'sensor', label: s.thermostats.sensor },
            { value: 'own', label: s.thermostats.own },
          ],
          form.thermostat === 'own' ? (live ? s.ownSub : s.ownAdvice) : null,
        ),
        ...(form.thermostat === 'sensor' ? [number('targetC', s.targetC, '°C', 45, 65)] : []),
        ...(form.thermostat === 'own'
          ? [
              number('hoursPerDay', s.hoursPerDay, 'h', 1, 24),
              { ...number('readyBy', s.readyBy, '', 0, 0), kind: 'time' as const, unit: null },
            ]
          : []),
      ];
    case 'heat_pump':
      return can('cooling_offset') || can('heating_offset') ? [number('shiftK', s.shiftK, '°C', 0.5, 5)] : [];
    case 'air':
      return [
        number('coolToC', s.coolToC, '°C', 16, 26),
        ...(can('air_target') ? [number('normalC', s.normalC, '°C', 15, 28)] : []),
      ];
    default:
      return [];
  }
}

/** The answers the box has, as the fields show them. */
export function energyUnitForm(unit: EnergyUnit, locale?: string | null): EnergyForm {
  return Object.fromEntries(
    Object.entries(unit.settings)
      .filter(([key]) => key !== 'role')
      .map(([key, value]) => [
        key,
        typeof value === 'number'
          ? text(value / factor(key), locale)
          : typeof value === 'string'
            ? value
            : '',
      ]),
  );
}

/** What Home thinks a field is: beside the field, with one tap. Nothing when it already says so. */
export function energySuggestion(
  unit: EnergyUnit,
  field: EnergyField,
  form: EnergyForm,
  locale?: string | null,
): { value: string; label: string } | null {
  const known = Object.hasOwn(unit.suggested, field.key) ? unit.suggested[field.key] : undefined;
  if (known === undefined) return null;
  const value = typeof known === 'number' ? text(known / factor(field.key), locale) : known;
  if ((form[field.key] ?? '') === value) return null;
  const shown =
    field.kind === 'choice'
      ? field.choices.find((c) => c.value === value)?.label
      : field.unit
        ? `${value}\u00a0${field.unit}`
        : value;
  if (!shown) return null;
  return { value, label: fillWords(homeEnergySetupWords(locale).equipment.suggestion, { value: shown }) };
}

export type EnergyFormResult<T> = { ok: true; value: T } | { ok: false; field: string; text: string };

function readField(
  field: EnergyField,
  form: EnergyForm,
  locale?: string | null,
): EnergyFormResult<number | string | null> {
  const w = homeEnergySetupWords(locale);
  const typed = (form[field.key] ?? '').trim();
  // An empty answer is an answer: not known. What needs it stays off.
  if (!typed) return { ok: true, value: null };
  if (field.kind === 'time')
    return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(typed)
      ? { ok: true, value: typed }
      : { ok: false, field: field.key, text: w.badTime };
  if (field.kind === 'choice') return { ok: true, value: /^\d+$/.test(typed) ? Number(typed) : typed };
  const n = energyNumber(typed);
  if (n === null || n < field.min || n > field.max)
    return {
      ok: false,
      field: field.key,
      text: fillWords(w.badNumber, { min: text(field.min, locale), max: text(field.max, locale) }),
    };
  return { ok: true, value: Math.round(n * factor(field.key) * 100) / 100 };
}

export function energyUnitFromForm(
  setup: EnergySetup,
  unit: EnergyUnit,
  form: EnergyForm,
  locale?: string | null,
): EnergyFormResult<EnergyUnitSettings> {
  const w = homeEnergySetupWords(locale);
  const answers: Record<string, unknown> = { ...unit.settings };
  const fields = energyUnitFields(setup, unit, form, locale);
  for (const field of fields) {
    const read = readField(field, form, locale);
    if (!read.ok) return read;
    answers[field.key] = read.value;
  }
  if (unit.role === 'car_charger') {
    // What the other answers settle isn't asked.
    if (setup.limits.phases === 1) answers.phases = 1;
    if (answers.phases === 1) answers.carPhases = 1;
    if (answers.phases !== 1 || setup.limits.phases === 1) answers.line = null;
    answers.order ??= 1;
  }
  if (unit.role === 'hot_water') {
    if (answers.thermostat !== 'sensor') answers.targetC = null;
    if (answers.thermostat !== 'own') Object.assign(answers, { hoursPerDay: null, readyBy: null });
  }
  const parsed = EnergyUnitSettings.safeParse(answers);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    field: String(parsed.error.issues[0]?.path[0] ?? fields[0]?.key ?? ''),
    text: w.refused,
  };
}

/* The home's limits ------------------------------------------------------------------------------------------------ */

export function energyLimitFields(
  battery: boolean,
  form: EnergyForm,
  locale?: string | null,
  advice = false,
): EnergyField[] {
  const w = homeEnergySetupWords(locale, advice);
  const l = w.limits;
  return [
    choice('phases', l.phases, phaseChoices(w)),
    { ...number('fuseA', l.fuseA, 'A', 10, 125, l.fuseSub), taps: [...ENERGY_FUSES] },
    choice(
      'contract',
      l.contract,
      [
        { value: 'none', label: l.contractNone },
        { value: 'watts', label: l.contractWatts },
      ],
      l.contractSub,
    ),
    ...(form.contract === 'watts' ? [number('contractWatts', l.contractWatts, 'kW', 1, 100)] : []),
    number('keepFreeA', l.keepFreeA, 'A', 0, 80, l.keepFreeSub),
    ...(battery ? [number('batteryReserve', l.batteryReserve, '%', 5, 80)] : []),
  ];
}

export function energyLimitsForm(limits: EnergyLimits, locale?: string | null): EnergyForm {
  const shown = (n: number | null) => (n === null ? '' : text(n, locale));
  return {
    phases: shown(limits.phases),
    fuseA: shown(limits.fuseA),
    contract: limits.contract?.kind ?? '',
    contractWatts: limits.contract?.kind === 'watts' ? text(limits.contract.watts / 1_000, locale) : '',
    keepFreeA: shown(limits.keepFreeA),
    batteryReserve: shown(limits.batteryReserve),
  };
}

/** Whether a limit is still a question, for the line that says to ask an installer. */
export const energyLimitsOpen = (limits: EnergyLimits): boolean =>
  limits.phases === null || limits.fuseA === null || limits.contract === null;

export function energyLimitsFromForm(
  limits: EnergyLimits,
  battery: boolean,
  form: EnergyForm,
  locale?: string | null,
): EnergyFormResult<EnergyLimits> {
  const w = homeEnergySetupWords(locale);
  const read: Record<string, number | string | null> = {};
  for (const field of energyLimitFields(battery, form, locale)) {
    const answer = readField(field, form, locale);
    if (!answer.ok) return answer;
    read[field.key] = answer.value;
  }
  // “At most” without a figure says nothing yet.
  const contract =
    read.contract === 'none'
      ? { kind: 'none' }
      : read.contract === 'watts' && typeof read.contractWatts === 'number'
        ? { kind: 'watts', watts: read.contractWatts }
        : null;
  const parsed = EnergyLimits.safeParse({
    phases: read.phases,
    fuseA: read.fuseA,
    contract,
    keepFreeA: read.keepFreeA ?? 0,
    batteryReserve: battery ? (read.batteryReserve ?? null) : limits.batteryReserve,
  });
  if (parsed.success) return { ok: true, value: parsed.data };
  const field = String(parsed.error.issues[0]?.path[0] ?? 'fuseA');
  return {
    ok: false,
    field,
    text: field === 'keepFreeA' ? w.limits.keepTooMuch : fillWords(w.badNumber, { min: '10', max: '125' }),
  };
}

/** The field a refusal of the box is about: `units.0.settings.maxA` is `maxA`. */
export function energyRefusedField(paths: readonly string[]): string | null {
  for (const path of paths) {
    const last = path.split('.').at(-1);
    if (last && !/^\d+$/.test(last)) return last === 'watts' ? 'contractWatts' : last;
  }
  return null;
}
