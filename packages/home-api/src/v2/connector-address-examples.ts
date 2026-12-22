/** Adding a heat pump and a ventilation unit by address, and moving one (Home API 2.61). Invented devices. */
const LOOK = 'cl_Qm4vT1xk9sWb2LrE';
const VENTILATION = { id: 'c-orcon', version: '1.0.0', title: 'Orcon ventilation' };
const HEAT_PUMP = { id: 'c-nibe-s-series', version: '1.0.0', title: 'NIBE S-series' };
const pumpRow = {
  id: 'heat-pump',
  name: 'Heat pump',
  room: null,
  roomName: null,
  kind: 'climate',
  maker: 'connector',
  brand: 'nibe',
  where: 'NIBE S-series',
  main: null,
  more: [],
  compare: 'not_compared',
  connector: HEAT_PUMP,
} as const;
const failed = (problem: string) => ({ status: 'failed', problem, usedBy: null });
const look = {
  action: 'look',
  for: { family: HEAT_PUMP.id },
  address: '192.168.4.31',
} as const;

export const CONNECTOR_ADDRESS_EXAMPLES = {
  /** A heat pump can't say what it is: the person checks what it reads. */
  look: {
    input: look,
    output: {
      status: 'found',
      found: {
        look: LOOK,
        expires: '2026-12-22T15:45:00+01:00',
        connector: HEAT_PUMP,
        device: null,
        address: '192.168.4.31',
        port: 502,
        unit: 1,
        identity: { sure: 'fits', model: null, serial: null },
        same: null,
        values: [
          {
            name: 'Outside temperature',
            kind: 'climate',
            unit: '°C',
            reading: { kind: 'number', value: 6.2, unit: '°C' },
          },
          {
            name: 'Hot water, top',
            kind: 'climate',
            unit: '°C',
            reading: { kind: 'number', value: 48.5, unit: '°C' },
          },
          { name: 'State', kind: 'sensor', unit: null, reading: { kind: 'state', state: 'heating' } },
        ],
      },
    },
  },
  save: {
    input: { action: 'save', look: LOOK, name: 'Heat pump', room: null },
    output: {
      status: 'setup',
      setup: {
        state: 'done',
        setup: 'cs_7Hn2Lp9QxV',
        connector: HEAT_PUMP,
        added: [pumpRow],
      },
    },
  },
  /** One gateway, a second unit behind it. */
  behindGateway: {
    input: { action: 'look', for: { family: VENTILATION.id }, address: '192.168.4.40', port: 502, unit: 3 },
    output: {
      status: 'found',
      found: {
        look: LOOK,
        expires: '2026-12-22T15:45:00+01:00',
        connector: VENTILATION,
        device: null,
        address: '192.168.4.40',
        port: 502,
        unit: 3,
        identity: { sure: 'named', model: null, serial: '1193046' },
        same: null,
        values: [],
      },
    },
  },
  move: {
    input: { action: 'look', for: { device: 'heat-pump' }, address: '192.168.4.77', port: 502, unit: 1 },
    output: {
      status: 'found',
      found: {
        look: LOOK,
        expires: '2026-12-22T15:45:00+01:00',
        connector: HEAT_PUMP,
        device: 'heat-pump',
        address: '192.168.4.77',
        port: 502,
        unit: 1,
        identity: { sure: 'fits', model: null, serial: null },
        same: null,
        values: [],
      },
    },
  },
  moved: {
    input: { action: 'save', look: LOOK },
    output: { status: 'moved', device: pumpRow },
  },
  used: {
    input: look,
    output: {
      status: 'failed',
      problem: 'address_used',
      usedBy: { device: 'kitchen-plug', name: 'Kitchen plug' },
    },
  },
  /** Its router gave it a new address. */
  already: {
    input: look,
    output: {
      status: 'failed',
      problem: 'already_added',
      usedBy: { device: 'inverter', name: 'Inverter' },
    },
  },
  nobody: { input: look, output: failed('no_answer') },
  linkOff: { input: look, output: failed('link_off') },
  late: { input: { action: 'save', look: LOOK }, output: failed('expired') },
} as const;
