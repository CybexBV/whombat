/**
 * What the phone's Doors and gates and Technical editors in House settings draw for each device, kept apart from
 * React Native so the tests can read it: each row's words, whether a door has a switch and where it stands, whether a
 * Technical device may move, and the question before a door is taken out.
 */
import { houseDoorRowMark, houseSettingsRowLine } from '@whombat/client/house';
import type { HouseSettingsDeviceItem, HouseSettingsResponse } from '@whombat/core/contracts';
import type { mobileTranslator } from '../../i18n/translate';

type T = ReturnType<typeof mobileTranslator>['t'];

interface RowContext {
  t: T;
  rooms: HouseSettingsResponse['rooms'];
  /** The house's own name for Technical. */
  technical: string;
}

export interface DoorRow {
  id: string;
  line: string;
  /** The switch's state, or null when the row has none (a door known by what it is, or one kept to the owner). */
  door: boolean | null;
}

export interface TechnicalRow {
  id: string;
  /** Null when the row can't move (the list isn't all loaded, or it has one device); else whether each way is open. */
  move: { up: boolean; down: boolean } | null;
}

const words = ({ t, technical }: RowContext) => ({
  technical,
  notInRoom: t('house.settings.notInRoom'),
  always: t('house.settings.doorAlways'),
  onlyYou: t('house.settings.doorOnlyYou'),
});

/** A row of what shows under Doors and gates: a switch only where the owner may take it out. */
export function doorShownRow(dev: HouseSettingsDeviceItem, ctx: RowContext): DoorRow {
  const mark = houseDoorRowMark(dev);
  return {
    id: dev.id,
    line: houseSettingsRowLine(dev, { rooms: ctx.rooms, words: words(ctx), mark }),
    door: mark === 'switch' ? true : null,
  };
}

/** A row of what may become a door: its switch, off. */
export function doorChoiceRow(dev: HouseSettingsDeviceItem, ctx: RowContext): DoorRow {
  return {
    id: dev.id,
    line: houseSettingsRowLine(dev, { rooms: ctx.rooms, words: words(ctx) }),
    door: false,
  };
}

/** A row of Technical's devices: Move up and Move down once the whole list is loaded and has more than one. */
export function technicalRow(index: number, count: number, complete: boolean, id: string): TechnicalRow {
  return { id, move: complete && count > 1 ? { up: index > 0, down: index < count - 1 } : null };
}

/** The question before a door leaves Doors and gates, with the whole of what that does. */
export function takeOutDoorQuestion(name: string, t: T) {
  return {
    title: t('house.settings.takeOutDoorTitle', { name }),
    body: t('house.settings.takeOutDoorBody'),
    confirm: t('house.settings.takeOutDoorConfirm'),
    cancel: t('data.common.cancel'),
  };
}
