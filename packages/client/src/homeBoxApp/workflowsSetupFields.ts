/**
 * What a setup form of a Home workflow is made of (`workflowsSetup.ts`): the kinds of field, and the small builders the
 * tables of fields are written with. From Home API 2.57 (climate) and 2.58 (water) a field can say more: that its value
 * is chosen from what Home found or from the draft itself (`pick`), that it is typed in minutes (`per`), that an item
 * leaves it out when it is empty (`drop`), and that most homes keep its starting value (`more`).
 */
import type { WORKFLOW_CANDIDATE_FOR } from '@whombat/home-api/v2';

/* Fields ---------------------------------------------------------------------------------------------------------- */

/** What a text field holds: an item's id, a device's or value's id, a name, a time, a time zone, a currency, a word. */
export type HomeWorkflowTextFormat =
  | 'id'
  | 'device'
  | 'value'
  | 'name'
  | 'time'
  | 'zone'
  | 'currency'
  | 'word'
  /** A day of the year, `MM-DD`. */
  | 'monthDay';

/** The words a choice draws its options with (`homeWorkflowsWords().choice[set][option]`). */
export type HomeWorkflowChoiceSet =
  | 'role'
  | 'mode'
  | 'whenClimate'
  | 'whenWater'
  | 'whenCharging'
  | 'effectClimate'
  | 'effectWater'
  | 'unit'
  | 'audience'
  | 'alertRole'
  | 'operation'
  | 'zoneReading'
  | 'zoneMeasures'
  | 'rainReading'
  | 'whenUnknown'
  | 'rehearsal'
  | 'quiet'
  | 'drive'
  | 'write'
  | 'decision'
  | 'says'
  | 'target'
  | 'protects'
  | 'deviceLimit';

/** What a value on the Home box can be in a climate or water setup, as `workflows.candidates` is asked. */
export type HomeWorkflowUse = (typeof WORKFLOW_CANDIDATE_FOR)[keyof typeof WORKFLOW_CANDIDATE_FOR][number];

/** Where a field's value is chosen from, so nobody types an id: a value Home found, or an item of this draft. */
export type HomeWorkflowPick =
  | { readonly from: 'home'; readonly use: HomeWorkflowUse }
  | { readonly from: 'draft'; readonly section: string; readonly role?: string };

interface FieldBase {
  /** The item's key the field writes. */
  readonly key: string;
  /** The words' key of its label (`field.<label>`), the key itself unless said. */
  readonly label?: string;
  /** Left out of the item when it is empty, instead of `null`: a word the item may not have at all. */
  readonly drop?: true;
  /** A fine setting: shown apart, since its starting value suits most homes. */
  readonly more?: true;
  readonly pick?: HomeWorkflowPick;
}

export type HomeWorkflowField =
  | (FieldBase & {
      readonly kind: 'text';
      readonly format: HomeWorkflowTextFormat;
      /** Empty means none (`null`). */
      readonly optional?: boolean;
      /** The item's own id, made from its name when it has none yet; never shown. */
      readonly own?: true;
      /** Filled by the choice beside it (its device, what measures it); shown only while that leaves it empty. */
      readonly filled?: true;
      /** An id people type as a name: made into one when it isn't one yet (climate's interlocks have no name). */
      readonly named?: true;
    })
  | (FieldBase & {
      readonly kind: 'number';
      readonly min: number;
      readonly max: number;
      readonly whole: boolean;
      readonly optional?: boolean;
      /** Seconds in the item, minutes in the form. */
      readonly per?: 60;
    })
  | (FieldBase & { readonly kind: 'bool' })
  | (FieldBase & {
      readonly kind: 'choice';
      readonly options: readonly string[];
      readonly set: HomeWorkflowChoiceSet;
      /** The option the item says by leaving the key out (the Home box's default), never sent as a word. */
      readonly absent?: string;
      /** Each option has words that say what it does (`choiceHint[set][option]`), shown with the choice. */
      readonly explain?: boolean;
    })
  | (FieldBase & {
      readonly kind: 'list';
      readonly format: 'id' | 'value' | 'word';
      readonly min: number;
      readonly max: number;
    })
  | (FieldBase & { readonly kind: 'days' })
  | (FieldBase & { readonly kind: 'roles' })
  /** Any of a few words, each a check box (what protects a heat pump by itself). */
  | (FieldBase & {
      readonly kind: 'marks';
      readonly options: readonly string[];
      readonly set: HomeWorkflowChoiceSet;
    })
  /** A fixed value the owner sees but never changes (a charger's simulated effects). */
  | (FieldBase & { readonly kind: 'fixed'; readonly value: string | boolean })
  | (FieldBase & {
      readonly kind: 'group';
      readonly fields: readonly HomeWorkflowField[];
      /** The owner may leave it out (`null`). */
      readonly optional?: boolean;
      /** The words' key (`hint.<hint>`) that says how its values fit together. */
      readonly hint?: string;
    })
  | (FieldBase & {
      readonly kind: 'variant';
      /** The key the choice writes (`role`, `kind`), or `$` for a union told apart by its fields alone. */
      readonly tag: string;
      readonly set: HomeWorkflowChoiceSet;
      readonly options: Readonly<Record<string, readonly HomeWorkflowField[]>>;
      /** Its fields sit in the item itself (a piece of equipment's role), not under `key`. */
      readonly inline?: boolean;
      /** The option the item says by leaving the whole key out. */
      readonly absent?: string;
      readonly explain?: boolean;
    })
  | (FieldBase & {
      readonly kind: 'rows';
      readonly fields: readonly HomeWorkflowField[];
      readonly min: number;
      readonly max: number;
      readonly hint?: string;
    });

/** A form's value as the owner typed it: numbers and lists as text, choices by their option. */
export type HomeWorkflowFormValue = { [key: string]: HomeWorkflowFormLeaf };
export type HomeWorkflowFormLeaf =
  | string
  | boolean
  | null
  | readonly string[]
  | HomeWorkflowFormValue
  | readonly HomeWorkflowFormValue[];

type More = Pick<FieldBase, 'label' | 'drop' | 'more' | 'pick'>;

export const text = (
  key: string,
  format: HomeWorkflowTextFormat,
  more: More & { optional?: boolean; own?: true; filled?: true; named?: true } = {},
) => ({ key, kind: 'text', format, ...more }) as const satisfies HomeWorkflowField;
export const num = (
  key: string,
  r: { readonly min: number; readonly max: number },
  more: More & { whole?: boolean; optional?: boolean; per?: 60 } = {},
) =>
  ({ key, kind: 'number', min: r.min, max: r.max, whole: more.whole ?? false, ...more }) as HomeWorkflowField;
export const int = (
  key: string,
  r: { readonly min: number; readonly max: number },
  more: More & { optional?: boolean; per?: 60 } = {},
) => num(key, r, { ...more, whole: true });
/** Seconds in the item, typed in minutes. */
export const minutes = (
  key: string,
  r: { readonly min: number; readonly max: number },
  more: More & { optional?: boolean } = {},
) => int(key, r, { ...more, per: 60 });
export const bool = (key: string, label?: string, more: More = {}): HomeWorkflowField => ({
  key,
  kind: 'bool',
  ...(label ? { label } : {}),
  ...more,
});
export const choice = (
  key: string,
  options: readonly string[],
  set: HomeWorkflowChoiceSet,
  label?: string,
  more: More & { absent?: string; explain?: boolean } = {},
): HomeWorkflowField => ({
  key,
  kind: 'choice',
  options,
  set,
  ...(label ? { label } : {}),
  ...more,
});
export const list = (
  key: string,
  format: 'id' | 'value' | 'word',
  min: number,
  max: number,
  more: More = {},
): HomeWorkflowField => ({ key, kind: 'list', format, min, max, ...more });
export const group = (
  key: string,
  fields: readonly HomeWorkflowField[],
  more: More & { optional?: boolean; hint?: string } = {},
): HomeWorkflowField => ({ key, kind: 'group', fields, ...more });
