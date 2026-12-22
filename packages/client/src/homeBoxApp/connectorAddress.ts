/**
 * Adding a device by its address, and moving one to a new address (Home API 2.61): for devices that never announce
 * themselves. A plain state machine for one screen, so the web and the phone walk the same way.
 *
 * - A look only reads, and can take a minute and a half. One goes at a time and it is never sent again by itself.
 * - A device that can't say what it is never counts as recognised here: the person compares its readings.
 * - Only `save` changes something. When its answer doesn't come, it isn't sent again: the person checks Connectors.
 */
import {
  type ConnectorAddressProblem,
  type ConnectorByAddress,
  type ConnectorConnection,
  type ConnectorFamily,
  type ConnectorFound,
  type ConnectorSetup,
  type ConnectorsAddressInput,
  type ConnectorsAddressOutput,
  type ConnectorsList,
  DevicePort,
  DeviceUnit,
  HOME_CONNECTOR_ADDRESS_MINOR,
  type HomeApiVersion,
  HomeNetworkAddress,
  type HomeRole,
  Name,
  roleMay,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_ADDRESS_WORDS } from '../i18n/messages/homeConnectorAddress';
import { type HomeAppApi, homeAppError } from './api';
import { connectorManageWords } from './connectorManage';
import { fillWords } from './words';

export function connectorAddressWords(locale?: string | null) {
  return clientTree(locale, HOME_CONNECTOR_ADDRESS_WORDS);
}
export type ConnectorAddressWords = ReturnType<typeof connectorAddressWords>;

/** What a saved device may still have to be asked, as its connector says it. */
export type AddressSetup = ConnectorSetup;

/** What is typed; text until the look. */
export interface AddressWhere {
  address: string;
  port: string;
  unit: string;
}
export interface AddressTarget {
  family: string;
  /** What the family is called on its page. */
  title: string;
  by: ConnectorByAddress;
  /** Several devices can sit behind one address, so the number is asked openly. */
  gateway: boolean;
  /** It only reads its devices, as far as the box knows now. */
  readOnly: boolean;
  /** A saved device to move, with where it is now. */
  device: { id: string; name: string; at: AddressWhere } | null;
}

/* Where it is offered ---------------------------------------------------------------------------------------------- */

export function connectorAddressSupported(
  api: HomeApiVersion | null | undefined,
  connectors: Pick<ConnectorsList, 'setup'> | null | undefined,
  role: HomeRole | null | undefined,
) {
  return (
    api?.major === 2 &&
    api.minor >= HOME_CONNECTOR_ADDRESS_MINOR &&
    connectors?.setup?.address === true &&
    !!role &&
    roleMay(role, 'admin')
  );
}

export function addressTargetOf(
  family: ConnectorFamily,
  title: string,
  moving?: { device: { id: string; name: string }; connection: ConnectorConnection },
): AddressTarget | null {
  const { byAddress: by } = family;
  if (!by || !family.setup.includes('connectors.address')) return null;
  const at = moving?.connection;
  if (moving && at?.port === undefined) return null;
  return {
    family: family.id,
    title,
    by,
    gateway: !!by.unit && family.requires.includes('network_gateway'),
    readOnly: family.controls?.length === 0,
    device:
      moving && at
        ? {
            ...moving.device,
            at: {
              address: at.address ?? '',
              // Null: Home finds it by itself each time.
              port: by.port.fixed || at.port == null ? '' : String(at.port),
              unit: at.unit == null ? '' : String(at.unit),
            },
          }
        : null,
  };
}

/* The words of each step ------------------------------------------------------------------------------------------- */

export function addressBeforeText(family: string, w: ConnectorAddressWords) {
  const by: Readonly<Record<string, string>> = w.before.byFamily;
  return (Object.hasOwn(by, family) ? by[family] : null) ?? w.before.byFamily.other;
}

/** "1502 or 502"; from three on "1, 2 or 3". */
export function addressTries(values: readonly number[], w: ConnectorAddressWords) {
  const last = values.at(-1);
  if (values.length < 2) return String(last ?? '');
  return `${values.slice(0, -1).join(', ')} ${w.or} ${last}`;
}

export type AddressFieldProblem = 'badAddress' | 'badPort' | 'badUnit';
export type AddressProblem =
  | { is: 'field'; why: AddressFieldProblem }
  | {
      is: 'refused';
      problem: ConnectorAddressProblem;
      usedBy: Extract<ConnectorsAddressOutput, { status: 'failed' }>['usedBy'];
    }
  /** The box took the save and stopped at the device itself. */
  | { is: 'setup'; problem: Extract<ConnectorSetup, { state: 'failed' }>['problem'] }
  /** `lost`: a save went and no answer came. The other two changed nothing. */
  | { is: 'failed' | 'notSaved' | 'denied' | 'lost' };

/** What looking again at the same address can't help with, or not from the form. */
const STOPS: readonly ConnectorAddressProblem[] = [
  'expired',
  'no_room',
  'link_off',
  'not_available',
  'not_offered',
];

/** The problem in words; a wrong field says it at the field. */
export function addressProblemText(
  problem: AddressProblem | null,
  target: Pick<AddressTarget, 'title' | 'device'>,
  role: HomeRole | null,
  locale?: string | null,
): string | null {
  const w = connectorAddressWords(locale);
  const m = connectorManageWords(locale);
  if (!problem || problem.is === 'field') return null;
  switch (problem.is) {
    case 'setup':
      return m.setupProblem[problem.problem];
    case 'lost':
      return m.lost;
    case 'denied':
      return m.denied;
    case 'refused': {
      const { problem: why, usedBy } = problem;
      if (why === 'link_off') return addressLinkText(role, w);
      if (why === 'not_available' || why === 'not_offered') return w.note.notYet;
      return fillWords(w.problem[why], {
        family: target.title,
        name: target.device?.name ?? '',
        used: usedBy?.name ?? w.problem.somethingElse,
      });
    }
    default:
      return w.problem[problem.is];
  }
}
/** Only the owner turns Link on, so an admin reads whom to ask. */
export function addressLinkText(role: HomeRole | null, w: ConnectorAddressWords) {
  return role === 'owner' ? w.note.link : `${w.note.link} ${w.note.askOwner}`;
}

/**
 * The device a refusal names. `moves`: it is this very device at an older address, so its own "Change address" is the
 * way on, with the address typed here.
 */
export function addressProblemDevice(problem: AddressProblem | null) {
  if (problem?.is !== 'refused' || !problem.usedBy?.device) return null;
  const { device: id, name } = problem.usedBy;
  if (problem.problem === 'already_added') return { id, name, moves: true };
  return problem.problem === 'address_used' ? { id, name, moves: false } : null;
}
/** What to fill in for moving that device: this address, and its own port and number where none were typed. */
export const addressMovedTo = (typed: AddressWhere, own: AddressWhere): AddressWhere => ({
  address: typed.address.trim(),
  port: typed.port || own.port,
  unit: typed.unit || own.unit,
});

export function addressFoundView(found: ConnectorFound, target: AddressTarget, o: HomeViewOptions) {
  const w = connectorAddressWords(o.locale);
  const { identity, device } = found;
  const fits = identity.sure === 'fits';
  const facts: [string, string][] = [];
  if (identity.model) facts.push([w.found.model, identity.model]);
  if (identity.serial) facts.push([w.found.serial, identity.serial]);
  const readings = found.values.map((v): [string, string] => [
    v.name,
    formatHomeReading(v.reading, o.locale),
  ]);
  return {
    title: fits ? fillWords(w.found.fits, { family: target.title }) : w.found.named,
    /** Never left out: without it the page would look like the device was recognised. */
    warning: fits ? w.found.fitsHint : null,
    facts,
    readings,
    noReadings: fits && !readings.length ? w.found.noReadings : null,
    place: [
      found.address,
      `${w.where.port} ${found.port}`,
      ...(found.unit === null ? [] : [`${w.where.unit} ${found.unit}`]),
    ].join(' · '),
    same: device && !found.same ? w.found.same : null,
    stays: device ? w.found.stays : null,
    yes: device ? w.found.yesMove : w.found.yesAdd,
  };
}
export type AddressFoundView = ReturnType<typeof addressFoundView>;

/* The steps -------------------------------------------------------------------------------------------------------- */

export type AddressStep = 'before' | 'where' | 'confirm' | 'done' | 'stopped';
export interface AddressGuideState {
  step: AddressStep;
  busy: 'look' | 'save' | null;
  where: AddressWhere;
  /** "More options" is open: also after a refusal about what is in it. */
  more: boolean;
  found: ConnectorFound | null;
  name: string;
  room: string | null;
  problem: AddressProblem | null;
  added: { id: string; name: string }[];
  moved: string | null;
}

/** What is typed, as the call takes it. Empty means the box tries the family's own. */
export function addressLook(
  target: Pick<AddressTarget, 'by' | 'family' | 'device'>,
  where: AddressWhere,
): { input: Extract<ConnectorsAddressInput, { action: 'look' }> } | { problem: AddressFieldProblem } {
  const address = HomeNetworkAddress.safeParse(where.address.trim());
  if (!address.success) return { problem: 'badAddress' };
  const number = (text: string) => (/^\d{1,5}$/.test(text.trim()) ? Number(text) : Number.NaN);
  const port = target.by.port.fixed || !where.port.trim() ? null : DevicePort.safeParse(number(where.port));
  if (port && !port.success) return { problem: 'badPort' };
  const unit = !target.by.unit || !where.unit.trim() ? null : DeviceUnit.safeParse(number(where.unit));
  if (unit && !unit.success) return { problem: 'badUnit' };
  return {
    input: {
      action: 'look',
      for: target.device ? { device: target.device.id } : { family: target.family },
      address: address.data,
      ...(port && { port: port.data }),
      ...(unit && { unit: unit.data }),
    },
  };
}

export function createAddressGuide(
  target: AddressTarget,
  options: {
    api: () => HomeAppApi | null;
    onState: () => void;
    /** A save went out: what the lists show may have changed, also when its answer never came. */
    onSaved?: () => void;
    /** The connector asks something more. Its steps are the ones every ready-made connector uses. */
    onSetup: (setup: ConnectorSetup, name: string) => void;
    /** Filled in before, for example when the person starts again. It skips what to do first. */
    where?: AddressWhere | null;
  },
) {
  const { device } = target;
  let turn = 0;
  let closed = false;
  let state: AddressGuideState = {
    // Someone moving a device knows how it is set up.
    step: device || options.where ? 'where' : 'before',
    busy: null,
    where: options.where ?? device?.at ?? { address: '', port: '', unit: '' },
    more: false,
    found: null,
    name: '',
    room: null,
    problem: null,
    added: [],
    moved: null,
  };
  function put(patch: Partial<AddressGuideState>) {
    if (closed) return;
    state = { ...state, ...patch };
    options.onState();
  }
  async function send(input: ConnectorsAddressInput) {
    const app = options.api();
    if (!app) throw new Error('No Home session');
    return app.call('connectors.address', input);
  }

  function refused({ problem, usedBy }: Extract<ConnectorsAddressOutput, { status: 'failed' }>) {
    const stops = STOPS.includes(problem);
    put({
      busy: null,
      found: null,
      step: stops ? 'stopped' : 'where',
      problem: { is: 'refused', problem, usedBy },
      // The number the person has to check must be in sight.
      ...(problem === 'unit_silent' && !target.gateway && { more: true }),
    });
  }

  async function look() {
    if (state.busy || closed) return;
    const made = addressLook(target, state.where);
    if ('problem' in made) {
      const hidden = made.problem === 'badPort' || (made.problem === 'badUnit' && !target.gateway);
      return put({
        step: 'where',
        problem: { is: 'field', why: made.problem },
        ...(hidden && { more: true }),
      });
    }
    const mine = ++turn;
    put({ step: 'where', busy: 'look', problem: null, found: null });
    try {
      const out = await send(made.input);
      if (mine !== turn || closed) return;
      if (out.status === 'failed') return refused(out);
      // An answer about another device or family is none.
      if (
        out.status !== 'found' ||
        out.found.device !== (device?.id ?? null) ||
        (!device && out.found.connector.id !== target.family)
      )
        return put({ busy: null, problem: { is: 'failed' } });
      const { found } = out;
      put({ busy: null, found, step: 'confirm', name: state.name || found.connector.title });
    } catch (error) {
      if (mine !== turn) return;
      put({
        busy: null,
        problem: { is: homeAppError(error)?.code === 'not_allowed' ? 'denied' : 'failed' },
      });
    }
  }

  async function save() {
    const { found } = state;
    if (!found || state.busy || closed || state.step !== 'confirm') return;
    const name = Name.safeParse(state.name.trim());
    const mine = ++turn;
    put({ busy: 'save', problem: null });
    try {
      const out = await send({
        action: 'save',
        look: found.look,
        ...(device ? {} : { ...(name.success && { name: name.data }), room: state.room }),
      });
      if (mine !== turn || closed) return;
      if (out.status === 'failed') return refused(out);
      if (out.status === 'moved' && device)
        return put({ busy: null, step: 'done', found: null, moved: out.device.name });
      if (out.status !== 'setup' || device)
        return put({ busy: null, step: 'stopped', found: null, problem: { is: 'lost' } });
      const { setup } = out;
      if (setup.state === 'failed')
        return put({
          busy: null,
          step: 'where',
          found: null,
          problem: { is: 'setup', problem: setup.problem },
        });
      if (setup.state === 'step') {
        put({ busy: null, step: 'where', found: null });
        return options.onSetup(setup, state.name.trim() || found.connector.title);
      }
      put({
        busy: null,
        step: 'done',
        found: null,
        added: setup.added.map(({ id, name }) => ({ id, name })),
      });
    } catch (error) {
      if (mine !== turn || closed) return;
      const code = homeAppError(error)?.code;
      if (code === 'not_allowed') return put({ busy: null, problem: { is: 'denied' } });
      // The box said no before it did anything. Anything else may have been saved.
      if (code === 'not_found' || code === 'invalid_input' || code === 'unknown_call')
        return put({ busy: null, problem: { is: 'notSaved' } });
      put({ busy: null, step: 'stopped', found: null, problem: { is: 'lost' } });
    } finally {
      options.onSaved?.();
    }
  }

  return {
    state: () => state,
    next() {
      if (state.step === 'before') put({ step: 'where' });
    },
    setWhere(where: AddressWhere) {
      if (!state.busy) put({ where, problem: null });
    },
    setMore: (more: boolean) => put({ more }),
    setName: (name: string) => put({ name }),
    setRoom: (room: string | null) => put({ room }),
    look: () => void look(),
    /** "No, change the address": what was found goes, what was typed stays. */
    reject() {
      if (state.step === 'confirm' && !state.busy) put({ step: 'where', found: null, problem: null });
    },
    save: () => void save(),
    close() {
      turn++;
      closed = true;
    },
  };
}
export type AddressGuide = ReturnType<typeof createAddressGuide>;
