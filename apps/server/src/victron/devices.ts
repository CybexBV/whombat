/**
 * The kinds of device a Victron GX tells about (docs/decisions/victron.md): one per service in its register list, with
 * the name people know it by and the values Whombat reads for a summary. Services that aren't a device of their own
 * (`system`, `settings`, `hub4`, `platform`) answer only at unit 100 and are never listed as devices.
 */

import { VICTRON_GX_SYSTEM_UNIT } from '@whombat/core/devices/victron';

export interface VictronKind {
  service: string;
  /** “Inverter/charger”, “Battery”. */
  name: string;
  /** Plural, lower case after a number: “3 batteries”. */
  plural: string;
  /** The values a summary reads (paths); alarms come on top (`/Alarms/…`). */
  keys: readonly string[];
  /** Only at unit 100: the GX's own services, never a device in the list. */
  gxOnly?: boolean;
}

const k = (
  service: string,
  name: string,
  plural: string,
  keys: readonly string[],
  extra: Partial<VictronKind> = {},
): VictronKind => ({ service, name, plural, keys, ...extra });

const DC = ['/Dc/0/Voltage', '/Dc/0/Current', '/Dc/0/Temperature'];
const AC3 = ['/Ac/L1/Power', '/Ac/L2/Power', '/Ac/L3/Power'];

/** Every service the GX's register list has, in the order a page lists their devices. */
export const VICTRON_KINDS: readonly VictronKind[] = [
  k(
    'system',
    'The system',
    'systems',
    ['/Serial', '/Ac/ActiveIn/Source', '/Dc/Battery/Soc', '/Dc/Battery/Power', '/Dc/Pv/Power'],
    {
      gxOnly: true,
    },
  ),
  k('vebus', 'Inverter/charger', 'inverter/chargers', [
    '/Mode',
    '/State',
    '/VebusError',
    '/Ac/ActiveIn/CurrentLimit',
    '/Ac/ActiveIn/ActiveInput',
    '/Ac/NumberOfPhases',
    '/Ac/ActiveIn/L1/P',
    '/Ac/ActiveIn/L2/P',
    '/Ac/ActiveIn/L3/P',
    '/Ac/Out/L1/P',
    '/Ac/Out/L2/P',
    '/Ac/Out/L3/P',
    '/Ac/Out/L1/V',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/Ac/Out/NominalInverterPower',
    '/Bms/AllowToCharge',
    '/Bms/AllowToDischarge',
    '/Bms/Error',
    '/CustomName',
  ]),
  k('multi', 'Inverter/charger', 'inverter/chargers', [
    '/Mode',
    '/State',
    '/ErrorCode',
    '/Ac/In/1/CurrentLimit',
    '/Ac/In/2/CurrentLimit',
    '/Ac/In/1/Type',
    '/Ac/In/2/Type',
    '/Ac/ActiveIn/ActiveInput',
    '/Ac/In/1/L1/P',
    '/Ac/Out/L1/P',
    '/Ac/Out/L2/P',
    '/Ac/Out/L3/P',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/Soc',
    '/Yield/Power',
    '/CustomName',
  ]),
  k('acsystem', 'Inverter/charger system', 'inverter/charger systems', [
    '/State',
    '/Ac/In/1/CurrentLimit',
    '/Ac/In/2/CurrentLimit',
    '/Settings/Ess/Mode',
    '/Ess/ActiveSocLimit',
    '/Alarms/GridLost',
    '/CustomName',
  ]),
  k('inverter', 'Inverter', 'inverters', [
    '/Mode',
    '/State',
    '/Ac/Out/L1/P',
    '/Ac/Out/L1/V',
    '/Dc/0/Voltage',
    '/Pv/V',
    '/CustomName',
  ]),
  k('charger', 'Charger', 'chargers', [
    '/Mode',
    '/State',
    '/ErrorCode',
    '/Ac/In/CurrentLimit',
    '/Ac/In/L1/P',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/CustomName',
  ]),
  k('battery', 'Battery', 'batteries', [
    '/Soc',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/Dc/0/Power',
    '/Dc/0/Temperature',
    '/TimeToGo',
    '/State',
    '/ErrorCode',
    '/Capacity',
    '/Io/AllowToCharge',
    '/Io/AllowToDischarge',
    '/System/MinCellVoltage',
    '/System/MaxCellVoltage',
    '/CustomName',
  ]),
  k('solarcharger', 'Solar charger', 'solar chargers', [
    '/Yield/Power',
    '/Pv/V',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/State',
    '/Mode',
    '/ErrorCode',
    '/History/Daily/0/Yield',
    '/History/Daily/0/MaxPower',
    '/CustomName',
  ]),
  k('pvinverter', 'PV inverter', 'PV inverters', [
    ...AC3,
    '/Ac/L1/Energy/Forward',
    '/Ac/L2/Energy/Forward',
    '/Ac/L3/Energy/Forward',
    '/Position',
    '/Serial',
    '/CustomName',
  ]),
  k('grid', 'Grid meter', 'grid meters', [
    ...AC3,
    '/Ac/Energy/Forward',
    '/Ac/Energy/Reverse',
    '/Ac/Frequency',
    '/Serial',
    '/CustomName',
  ]),
  k('acload', 'Energy meter', 'energy meters', [
    ...AC3,
    '/Ac/L1/Energy/Forward',
    '/Ac/Frequency',
    '/Serial',
    '/CustomName',
  ]),
  k('evcharger', 'EV charger', 'EV chargers', [
    '/Status',
    '/Mode',
    '/StartStop',
    '/Ac/Power',
    '/SetCurrent',
    '/MaxCurrent',
    '/Current',
    '/Session/Energy',
    '/Session/Time',
    '/Ac/Energy/Forward',
    '/Position',
    '/Model',
    '/CustomName',
  ]),
  k('genset', 'Generator', 'generators', [
    '/StatusCode',
    '/Start',
    '/RemoteStartModeEnabled',
    ...AC3,
    '/Engine/OperatingHours',
    '/Engine/CoolantTemperature',
    '/StarterVoltage',
    '/Error/0/Id',
    '/CustomName',
  ]),
  k('dcgenset', 'DC generator', 'DC generators', [
    '/StatusCode',
    '/Start',
    '/RemoteStartModeEnabled',
    '/Dc/0/Voltage',
    '/Dc/0/Current',
    '/Engine/OperatingHours',
    '/Error/0/Id',
    '/CustomName',
  ]),
  k(
    'generator',
    'Generator start/stop',
    'generator start/stops',
    [
      '/State',
      '/ManualStart',
      '/AutoStartEnabled',
      '/RunningByConditionCode',
      '/Runtime',
      '/QuietHours',
      '/Error',
      '/Alarms/NoGeneratorAtAcIn',
    ],
    { gxOnly: false },
  ),
  k('tank', 'Tank', 'tanks', ['/Level', '/Remaining', '/Capacity', '/FluidType', '/Status', '/CustomName']),
  k('temperature', 'Sensor', 'sensors', [
    '/Temperature',
    '/Humidity',
    '/TemperatureType',
    '/Status',
    '/CustomName',
  ]),
  k('alternator', 'Alternator', 'alternators', [
    ...DC,
    '/State',
    '/ErrorCode',
    '/Engine/Speed',
    '/CustomName',
  ]),
  k('dcdc', 'DC-DC converter', 'DC-DC converters', [...DC, '/State', '/Mode', '/ErrorCode', '/CustomName']),
  k('dcsource', 'DC source', 'DC sources', [...DC, '/History/EnergyOut', '/CustomName']),
  k('dcload', 'DC load', 'DC loads', [...DC, '/History/EnergyIn', '/CustomName']),
  k('dcsystem', 'DC system', 'DC systems', [...DC, '/CustomName']),
  k('fuelcell', 'Fuel cell', 'fuel cells', [...DC, '/History/EnergyOut']),
  k('heatpump', 'Heat pump', 'heat pumps', [
    '/State',
    '/Ac/Power',
    '/Temperature',
    '/TargetTemperature',
    '/CustomName',
  ]),
  k('motordrive', 'Motor drive', 'motor drives', [
    '/Motor/RPM',
    '/Motor/Temperature',
    '/Dc/0/Voltage',
    '/Dc/0/Power',
  ]),
  k('meteo', 'Weather sensor', 'weather sensors', [
    '/Irradiance',
    '/WindSpeed',
    '/CellTemperature',
    '/ExternalTemperature',
    '/CustomName',
  ]),
  k('digitalinput', 'Digital input', 'digital inputs', [
    '/State',
    '/Type',
    '/Alarm',
    '/Count',
    '/CustomName',
  ]),
  k('pulsemeter', 'Pulse meter', 'pulse meters', ['/Aggregate', '/Count', '/CustomName']),
  k('gps', 'GPS', 'GPS receivers', ['/Fix', '/Position/Latitude', '/Position/Longitude', '/Speed']),
  k('pump', 'Pump', 'pumps', ['/State'], { gxOnly: true }),
  k('settings', 'Settings', 'settings', [], { gxOnly: true }),
  k('hub4', 'ESS', 'ESS', ['/PvPowerLimiterActive', '/Pv/Disable'], { gxOnly: true }),
  k('platform', 'GX device', 'GX devices', [], { gxOnly: true }),
];

const BY_SERVICE = new Map(VICTRON_KINDS.map((x) => [x.service, x]));

/** The kind of a service, or a plain one for a service this list doesn't know yet (a newer register list). */
export function victronKind(service: string): VictronKind {
  return BY_SERVICE.get(service) ?? k(service, service, service, []);
}

/** The order a page lists devices in (unknown services last). */
export function kindRank(service: string): number {
  const i = VICTRON_KINDS.findIndex((x) => x.service === service);
  return i < 0 ? VICTRON_KINDS.length : i;
}

/** The unit id the GX answers its own services at (unit 0 is the same instance; many clients can't send 0). */
export const GX_UNIT = VICTRON_GX_SYSTEM_UNIT;
