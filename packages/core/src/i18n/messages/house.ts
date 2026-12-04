import { splitPairs } from './pairs.js';

/**
 * Whombat House presence labels, watch check names, ignore descriptions, and alert phrasing
 * (`house/presence.ts`, `house/alerts.ts`).
 */
export const HOUSE_MESSAGES = splitPairs({
  // People presence labels
  'house.presence.home': ['Home', 'Thuis'],
  'house.presence.away': ['Away', 'Weg'],
  'house.presence.unknown': ['Unknown', 'Onbekend'],
  'house.presence.notSharing': ['Not sharing where they are', 'Deelt niet waar die is'],

  // What Whombat watches — check names
  'house.watch.name.house.leak': ['Water leaks', 'Waterlekken'],
  'house.watch.name.house.smoke': ['Smoke', 'Rook'],
  'house.watch.name.house.carbon_monoxide': ['Carbon monoxide', 'Koolmonoxide'],
  'house.watch.name.house.gas_heat': ['Gas or high heat', 'Gas of hitte'],
  'house.watch.name.house.cold_warm': ['Warm freezer or fridge', 'Warme vriezer of koelkast'],
  'house.watch.name.house.source_down': ['A house source stopping', 'Een huisbron die niet meer werkt'],
  'house.watch.name.house.low_battery': ['Low batteries', 'Lege batterijen'],
  'house.watch.name.house.device_offline': ['Devices going offline', 'Apparaten die offline gaan'],
  'house.watch.name.house.door_open': ['Doors left open', 'Deuren die open blijven staan'],
  'house.watch.name.house.warning': ['Warnings from house devices', 'Waarschuwingen van apparaten in huis'],

  // What Whombat watches — Ignore words (at most 60 chars)
  'house.watch.words.house.leak': ['Until it’s dry again.', 'Tot het weer droog is.'],
  'house.watch.words.house.smoke': ['Until it’s clear again.', 'Tot de rook weg is.'],
  'house.watch.words.house.carbon_monoxide': ['Until it’s clear again.', 'Tot het weer veilig is.'],
  'house.watch.words.house.gas_heat': ['Until it’s clear again.', 'Tot het weer veilig is.'],
  'house.watch.words.house.cold_warm': ['Until it’s cold again.', 'Tot hij weer koud is.'],
  'house.watch.words.house.source_down': ['Until it answers again.', 'Tot hij weer reageert.'],
  'house.watch.words.house.low_battery': ['Until its battery is replaced.', 'Tot de batterij vervangen is.'],
  'house.watch.words.house.device_offline': ['Until it’s back online.', 'Tot hij weer online is.'],
  'house.watch.words.house.door_open': ['Until it’s closed again.', 'Tot hij weer dicht is.'],
  'house.watch.words.house.warning': ['Until the warning clears.', 'Tot de waarschuwing verdwijnt.'],

  // Alert copy — water leak
  'house.alert.leak.title': ['Water leak in {where}', 'Waterlek in {where}'],
  'house.alert.leak.titleNoRoom': ['Water leak at {name}', 'Waterlek bij {name}'],
  'house.alert.leak.detail': ['{name} noticed water.', '{name} merkt water op.'],
  'house.alert.leak.note': ['Water leak', 'Waterlek'],

  // Alert copy — smoke
  'house.alert.smoke.title': ['Smoke in {where}', 'Rook in {where}'],
  'house.alert.smoke.titleNoRoom': ['Smoke at {name}', 'Rook bij {name}'],
  'house.alert.smoke.detail': ['{name} noticed smoke.', '{name} merkt rook op.'],
  'house.alert.smoke.note': ['Smoke', 'Rook'],

  // Alert copy — carbon monoxide
  'house.alert.carbon_monoxide.title': ['Carbon monoxide in {where}', 'Koolmonoxide in {where}'],
  'house.alert.carbon_monoxide.titleNoRoom': ['Carbon monoxide at {name}', 'Koolmonoxide bij {name}'],
  'house.alert.carbon_monoxide.detail': ['{name} noticed carbon monoxide.', '{name} merkt koolmonoxide op.'],
  'house.alert.carbon_monoxide.note': ['Carbon monoxide', 'Koolmonoxide'],

  // Alert copy — gas & heat detectors
  'house.alert.gas.title': ['Gas in {where}', 'Gas in {where}'],
  'house.alert.gas.titleNoRoom': ['Gas at {name}', 'Gas bij {name}'],
  'house.alert.gas.detail': ['{name} noticed gas.', '{name} merkt gas op.'],
  'house.alert.gas.note': ['Gas detected', 'Gas gedetecteerd'],
  'house.alert.heat.title': ['High heat in {where}', 'Hitte in {where}'],
  'house.alert.heat.titleNoRoom': ['High heat at {name}', 'Hitte bij {name}'],
  'house.alert.heat.detail': ['{name} noticed high heat.', '{name} merkt hoge hitte op.'],
  'house.alert.heat.note': ['High heat', 'Hitte'],

  // Alert copy — warm freezer or fridge
  'house.alert.cold_warm.title': ['{name} is warm', '{name} is warm'],
  'house.alert.cold_warm.detailWithSince': [
    '{temp} since {time}, over {limit}. Its door may be open.',
    '{temp} sinds {time}, boven {limit}. De deur staat misschien open.',
  ],
  'house.alert.cold_warm.detail': [
    '{temp}, over {limit}. Its door may be open.',
    '{temp}, boven {limit}. De deur staat misschien open.',
  ],
  'house.alert.cold_warm.note': ['{temp} · warm', '{temp} · warm'],

  // Alert copy — source stopped answering
  'house.alert.source_down.title': ['{name} stopped answering', '{name} reageert niet meer'],
  'house.alert.source_down.detailWithSince': [
    'Whombat hasn’t heard from it since {time}.',
    'Whombat heeft er sinds {time} niets meer van gehoord.',
  ],
  'house.alert.source_down.detail': [
    'Whombat can’t reach it right now.',
    'Whombat kan het nu niet bereiken.',
  ],
  'house.alert.source_down.note': ['Not answering', 'Reageert niet'],

  // Alert copy — low battery
  'house.alert.low_battery.title': ['{name} battery is low', 'Batterij van {name} is bijna leeg'],
  'house.alert.low_battery.detailPct': ['At {pct}%.', 'Op {pct}%.'],
  'house.alert.low_battery.detail': [
    'Replace or charge its battery soon.',
    'Vervang of laad de batterij binnenkort op.',
  ],
  'house.alert.low_battery.notePct': ['Battery {pct}%', 'Batterij {pct}%'],
  'house.alert.low_battery.note': ['Low battery', 'Batterij bijna leeg'],

  // Alert copy — device offline
  'house.alert.device_offline.title': ['{name} is offline', '{name} is offline'],
  'house.alert.device_offline.detailInRoom': ['Not answering in {where}.', 'Reageert niet in {where}.'],
  'house.alert.device_offline.detail': ['Not answering right now.', 'Reageert nu niet.'],
  'house.alert.device_offline.note': ['Offline', 'Offline'],

  // Alert copy — door left open
  'house.alert.door_open.title': ['{name} has been left open', '{name} staat open'],
  'house.alert.door_open.detailWithSince': ['Open since {time}.', 'Open sinds {time}.'],
  'house.alert.door_open.detail': ['Open right now.', 'Staat nu open.'],
  'house.alert.door_open.note': ['Left open', 'Staat open'],

  // Alert copy — device warning
  'house.alert.warning.title': ['{name} needs a look', '{name}: even naar kijken'],
  'house.alert.warning.detailInRoom': [
    'Reported a warning in {where}.',
    'Meldt een waarschuwing in {where}.',
  ],
  'house.alert.warning.detail': ['Reported a warning.', 'Meldt een waarschuwing.'],
  'house.alert.warning.note': ['Needs a look', 'Even naar kijken'],

  // Open alert whose sensor stopped answering while the alert is still active
  'house.alert.sensorUnavailable.detail': ['Sensor not answering.', 'Sensor reageert niet.'],
  'house.alert.sensorUnavailable.note': ['Sensor not answering', 'Sensor reageert niet'],
});
