/**
 * The electricity price as a condition of an automation (Home API 2.60). The Home box compares its own contract price
 * with a limit it keeps for each automation and says only `below`, `equal` or `above`; the limit itself is the owner's,
 * saved through `events.setup`. A price never starts an automation: it only answers a condition.
 */

import { ENERGY_PRICE_DEVICE, ENERGY_PRICE_RULE_VALUES } from '@whombat/home-api/v2';
import type { HomeIfForm, HomeRuleForm } from './ruleForm';
import type { HomeEditorChoices, HomeEditorRoom, HomeEditorValue } from './ruleFormChoices';

/** The Home box's own name for its contract prices. */
export const HOME_PRICE_DEVICE = ENERGY_PRICE_DEVICE;
export const HOME_PRICE_WAYS = ['import', 'export'] as const;
export type HomePriceWay = (typeof HOME_PRICE_WAYS)[number];
export const homePriceValue = (way: HomePriceWay) => ENERGY_PRICE_RULE_VALUES[way];

/** Which price a value is, or null for any other value. */
export function homePriceWay(value: string | null | undefined): HomePriceWay | null {
  return HOME_PRICE_WAYS.find((way) => homePriceValue(way) === value) ?? null;
}

export interface HomePriceWords {
  group: string;
  import: string;
  export: string;
  states: Readonly<Record<'below' | 'equal' | 'above', string>>;
}

/**
 * The editor's choices with the prices: known wherever the Home box has them, so an automation that has one stays whole
 * for an admin too, and offered in conditions only to who can set the limit.
 */
export function homePriceChoices(
  base: HomeEditorChoices,
  words: HomePriceWords,
  offered: boolean,
): HomeEditorChoices {
  const values = HOME_PRICE_WAYS.map(
    (way): HomeEditorValue => ({
      id: homePriceValue(way),
      device: HOME_PRICE_DEVICE,
      word: way,
      name: words[way],
      deviceName: words[way],
      reading: null,
      range: null,
      writable: false,
      // `below` first: it is what a new condition starts with.
      reads: { kind: 'state', states: ['below', 'equal', 'above'], said: words.states },
    }),
  );
  const group: HomeEditorRoom = {
    // No room's id has a `~`.
    id: '~price',
    name: words.group,
    devices: values.map((v) => ({ id: v.id, name: v.name, room: null, values: [v] })),
  };
  const more = base.more ?? { when: [], read: [], set: [] };
  return {
    ...base,
    ...(offered && { more: { ...more, read: [...more.read, group] } }),
    value: (id) => base.value(id) ?? values.find((v) => v.id === id) ?? null,
  };
}

/** The prices an automation's conditions look at. */
export function homeRulePrices(form: Pick<HomeRuleForm, 'onlyIf'>): HomePriceWay[] {
  const all = form.onlyIf.flatMap((c: HomeIfForm) => (c.if === 'any' ? c.of : [c]));
  return HOME_PRICE_WAYS.filter((way) => all.some((c) => c.if === 'value' && homePriceWay(c.value) === way));
}

/** A price per kWh as typed, with a comma or a point; null when it isn't one Home takes. Below zero is a real price. */
export function homePriceLimit(text: string): number | null {
  const t = text.trim().replace(',', '.').replace('−', '-');
  if (!/^-?\d{1,2}(\.\d{1,5})?$/.test(t)) return null;
  const n = Number(t);
  return n >= -10 && n <= 10 ? n : null;
}
