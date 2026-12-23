import type { ConnectorsAddressInput } from '@whombat/home-api/v2';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import {
  type AddressTarget,
  type AddressWhere,
  addressBeforeText,
  addressFoundView,
  addressMovedTo,
  addressProblemDevice,
  addressProblemText,
  addressTries,
  connectorAddressWords,
  createAddressGuide,
} from './connectorAddress';
import { connectorDirectoryView, connectorMove, readConnectorDirectory } from './connectorDirectory';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import { FAKE_ADDRESSES as A } from './fakeConnectorAddress';

const NIBE = 'c-nibe-s-series';
const NIBE_40 = 'c-nibe-modbus-40';
const SOLAR = 'c-solaredge';
const FAN = 'c-orcon';
const BLINDS = 'c-motion-blinds';
const ALL = [NIBE, NIBE_40, SOLAR, FAN, BLINDS];
const w = connectorAddressWords('en');
const states = Object.fromEntries(ALL.map((id) => [id, 'download' as const]));
const at = (address: string, port = '', unit = ''): AddressWhere => ({ address, port, unit });

function home(options: FakeHomeAppOptions = {}) {
  return createFakeHomeApp({ connectors: { address: { states } }, ...options });
}
type Home = ReturnType<typeof home>;
const view = async (box: Home, locale = 'en') =>
  connectorDirectoryView(await readConnectorDirectory(box.session), { locale });
async function targetOf(box: Home, id: string): Promise<AddressTarget> {
  const family = (await view(box)).families.find((f) => f.id === id);
  const action = family?.actions.find((a) => a.kind === 'address');
  if (action?.kind !== 'address') throw new Error(`no address for ${id}`);
  return action.target;
}

function open(box: Home, target: AddressTarget, where?: AddressWhere) {
  const sent: ConnectorsAddressInput[] = [];
  const setups: { setup: string; name: string }[] = [];
  const problem: { lose: boolean; error: unknown } = { lose: false, error: null };
  const saved = vi.fn();
  const api: HomeAppApi = {
    async call(call, input) {
      sent.push(input as ConnectorsAddressInput);
      if (problem.error) throw problem.error;
      const out = await box.session.call(call, input);
      if (problem.lose) throw new Error('no answer');
      return out;
    },
  };
  const guide = createAddressGuide(target, {
    api: () => api,
    onState: () => {},
    onSaved: saved,
    onSetup: (setup, name) => setups.push({ setup: setup.setup, name }),
    where: where ?? null,
  });
  const done = () =>
    vi.waitFor(() => {
      if (guide.state().busy) throw new Error('busy');
      return guide.state();
    });
  const look = (to: AddressWhere) => {
    guide.next();
    guide.setWhere(to);
    guide.look();
    return done();
  };
  const save = () => {
    guide.save();
    return done();
  };
  return { guide, sent, setups, problem, saved, look, save, done };
}
async function add(box: Home, family: string, where: AddressWhere, name?: string) {
  const g = open(box, await targetOf(box, family));
  await g.look(where);
  if (name) g.guide.setName(name);
  const state = await g.save();
  const id = state.added[0]?.id;
  if (!id) throw new Error(`not added: ${JSON.stringify(state.problem)}`);
  return id;
}
async function move(box: Home, device: string, name = 'It') {
  const found = connectorMove((await view(box)).families, { id: device, name }, 'en');
  if (!found) throw new Error('cannot move');
  return found.action.target;
}
const text = (g: ReturnType<typeof open>, target: AddressTarget, role: 'owner' | 'admin' = 'owner') =>
  addressProblemText(g.guide.state().problem, target, role, 'en');

describe('where adding by address is offered', () => {
  it('lists the five families before they are on the box, each with its button', async () => {
    const { families } = await view(home());
    for (const id of ALL) {
      const family = families.find((f) => f.id === id);
      expect(family).toMatchObject({ installed: false, note: null });
      // The signed download's own description comes with the list, so the page can say what it will read.
      expect(family?.reads?.length).toBeGreaterThan(0);
      expect(family?.actions).toMatchObject([{ kind: 'address', label: 'Add by address' }]);
    }
  });

  it('asks for Link first, in the owner’s words and in an admin’s', async () => {
    const page = async (as: 'owner' | 'admin') =>
      (await view(createFakeHomeApp({ as }))).families.find((f) => f.id === SOLAR);
    const owner = await page('owner');
    expect(owner?.note).toBe(w.note.link);
    expect(owner?.actions).toMatchObject([{ kind: 'link', label: 'Open Settings' }]);
    const admin = await page('admin');
    expect(admin?.note).toBe(`${w.note.link} ${w.note.askOwner}`);
    expect(admin?.actions).toEqual([]);
  });

  it('has no button for a connector that isn’t there yet', async () => {
    const box = home({ connectors: { address: { states: { [FAN]: 'not_yet' } } } });
    const family = (await view(box)).families.find((f) => f.id === FAN);
    expect(family).toMatchObject({ actions: [], note: w.note.notYet });
  });

  it('stays as it was on a box below 2.61, and on one that doesn’t offer it', async () => {
    for (const options of [
      { minor: 60 },
      { connectors: { setup: { directory: true, hue: true, knx: true, connections: true } as const } },
    ]) {
      const { families } = await view(home(options));
      expect(families.length).toBeGreaterThan(10);
      expect(families.filter((f) => ALL.includes(f.id))).toEqual([]);
      expect(families.flatMap((f) => f.actions).filter((a) => a.kind === 'address')).toEqual([]);
    }
  });
});

describe('the words', () => {
  it('says what to do first, and what Home tries', () => {
    expect(addressBeforeText(NIBE, w)).toContain('menu 7.5.9');
    expect(addressBeforeText('c-something-new', w)).toBe(w.before.byFamily.other);
    expect(addressBeforeText('constructor', w)).toBe(w.before.byFamily.other);
    expect(addressTries([502], w)).toBe('502');
    expect(addressTries([1502, 502], w)).toBe('1502 or 502');
    expect(addressTries([1, 2, 3], connectorAddressWords('nl'))).toBe('1, 2 of 3');
  });
});

describe('adding by address', () => {
  it('asks whether it is theirs when a device can’t say its name, and saves only after yes', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    const g = open(box, target);
    expect(g.guide.state().step).toBe('before');
    const { found, step, name } = await g.look(at(` ${A.heatPump} `));
    expect(step).toBe('confirm');
    expect(name).toBe('NIBE S-series');
    expect(g.sent).toEqual([{ action: 'look', for: { family: NIBE }, address: A.heatPump }]);
    if (!found) throw new Error('nothing found');
    expect(addressFoundView(found, target, { locale: 'en' })).toMatchObject({
      title: 'Is this your NIBE S-series?',
      warning: w.found.fitsHint,
      facts: [],
      readings: [
        ['Outside temperature', '6.2 °C'],
        ['Hot water, top', '48.5 °C'],
        ['State', 'Heating'],
      ],
      place: '192.168.4.31 · Port 502 · Device number 1',
      same: null,
      stays: null,
      yes: 'Yes, add it',
    });
    expect((await box.session.call('connectors', {})).connectors.some((c) => c.id === NIBE)).toBe(false);
    g.guide.setName('Heat pump');
    g.guide.setRoom('study');
    expect(await g.save()).toMatchObject({ step: 'done', added: [{ name: 'Heat pump' }], problem: null });
    expect(g.sent.at(-1)).toMatchObject({ action: 'save', name: 'Heat pump', room: 'study' });
    expect(g.saved).toHaveBeenCalledTimes(1);
    const rows = await box.session.call('devices', { maker: 'connector', limit: 200 });
    expect(rows.rows).toMatchObject([{ name: 'Heat pump', room: 'study', connector: { id: NIBE } }]);
    // Now the box has the connector, so its page says what it reads.
    expect((await view(box)).families.find((f) => f.id === NIBE)).toMatchObject({ installed: true });
  });

  it('never looks sure of a device it could not read yet', async () => {
    const box = home();
    const target = await targetOf(box, NIBE_40);
    expect(target.gateway).toBe(true);
    const { found } = await open(box, target).look(at(A.heatPumpGateway, '', '2'));
    if (!found) throw new Error('nothing found');
    const seen = addressFoundView(found, target, { locale: 'en' });
    expect(seen).toMatchObject({
      title: 'Is this your NIBE with MODBUS 40?',
      warning: w.found.fitsHint,
      noReadings: w.found.noReadings,
    });
  });

  it('shows who it is when the device says so', async () => {
    const box = home();
    const target = await targetOf(box, SOLAR);
    const { found } = await open(box, target).look(at(A.inverter));
    if (!found) throw new Error('nothing found');
    expect(addressFoundView(found, target, { locale: 'nl' })).toMatchObject({
      title: 'Dit vond Home',
      warning: null,
      facts: [
        ['Model', 'SE5000H-DEMO'],
        ['Serienummer', '7E10-DEMO-01'],
      ],
    });
  });

  it('adds a second device behind one gateway by its number', async () => {
    const box = home();
    await add(box, FAN, at(A.ventilationGateway, '', '2'), 'Downstairs');
    const g = open(box, await targetOf(box, FAN));
    expect(await g.look(at(A.ventilationGateway, '', '2'))).toMatchObject({
      step: 'where',
      problem: { problem: 'address_used', usedBy: { name: 'Downstairs' } },
    });
    await g.look(at(A.ventilationGateway, '', '3'));
    g.guide.setName('Upstairs');
    expect(await g.save()).toMatchObject({ step: 'done', added: [{ name: 'Upstairs' }] });
    const { families } = await view(box);
    expect(families.find((f) => f.id === FAN)?.connections.map((c) => [c.name, c.address, c.unit])).toEqual([
      ['Downstairs', A.ventilationGateway, 2],
      ['Upstairs', A.ventilationGateway, 3],
    ]);
  });

  it('hands Motion Blinds over to the connector’s own steps for its key', async () => {
    const box = home();
    const target = await targetOf(box, BLINDS);
    expect(target.by).toMatchObject({ port: { fixed: true }, unit: null });
    const g = open(box, target);
    // A port the family never uses isn't sent, whatever was typed before.
    await g.look(at(A.blinds, '99', '4'));
    expect(g.sent).toEqual([{ action: 'look', for: { family: BLINDS }, address: A.blinds }]);
    g.guide.setName('Blind');
    await g.save();
    expect(g.setups).toHaveLength(1);
    expect(g.guide.state()).toMatchObject({ step: 'where', added: [] });
    const setup = g.setups[0]?.setup as string;
    const done = await box.session.call('connectors.setup.step', {
      setup,
      answers: { app_key: '12ab-34cd-56ef78' },
    });
    expect(done).toMatchObject({ state: 'done', added: [{ name: 'Blind' }, { name: 'Blind 2' }] });
    // Its answers are used once.
    await expect(
      box.session.call('connectors.setup.step', { setup, answers: { app_key: '12ab-34cd-56ef78' } }),
    ).rejects.toMatchObject({ error: { code: 'not_found', what: 'setup' } });
  });

  it('says a wrong key as every ready-made connector does', async () => {
    const box = home();
    const g = open(box, await targetOf(box, BLINDS));
    await g.look(at(A.blindsOtherKey));
    await g.save();
    expect(
      await box.session.call('connectors.setup.step', {
        setup: g.setups[0]?.setup as string,
        answers: { app_key: '12ab-34cd-56ef78' },
      }),
    ).toMatchObject({ state: 'failed', problem: 'wrong_answer' });
  });

  it('looks once at a time, and an answer after leaving changes nothing', async () => {
    const box = home({ connectors: { address: { states, lookMs: 250 } } });
    const target = await targetOf(box, NIBE);
    const g = open(box, target);
    g.guide.next();
    g.guide.setWhere(at(A.heatPump));
    g.guide.look();
    g.guide.look();
    g.guide.setWhere(at(A.nobody));
    expect(g.guide.state()).toMatchObject({ busy: 'look', where: { address: A.heatPump } });
    // Another person's look meanwhile.
    expect(await open(box, target).look(at(A.heatPump))).toMatchObject({ problem: { problem: 'busy' } });
    g.guide.close();
    await new Promise((done) => setTimeout(done, 300));
    expect(g.sent).toHaveLength(1);
    expect(g.guide.state()).toMatchObject({ found: null });
  });

  it('checks what is typed before anything is sent', async () => {
    const box = home();
    const target = await targetOf(box, SOLAR);
    const g = open(box, target);
    for (const [where, why, more] of [
      [at('8.8.8.8'), 'badAddress', false],
      [at('my-inverter'), 'badAddress', false],
      [at(A.inverter, '53'), 'badPort', true],
      [at(A.inverter, '70000'), 'badPort', true],
      [at(A.inverter, '502', '248'), 'badUnit', true],
      [at(A.inverter, '502', '1.5'), 'badUnit', true],
    ] as const) {
      g.guide.setMore(false);
      expect(await g.look(where)).toMatchObject({ step: 'where', more, problem: { is: 'field', why } });
      expect(text(g, target)).toBeNull();
    }
    expect(g.sent).toEqual([]);
  });
});

describe('when it goes wrong', () => {
  it('keeps the form filled in for what the person can change there', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    for (const [address, says] of [
      [A.nobody, w.problem.no_answer],
      [A.closed, w.problem.port_closed],
      [A.inverter, 'There is a device at this address'],
      [A.downloadFails, w.problem.download_failed],
      [A.busy, w.problem.busy],
    ] as const) {
      const g = open(box, target);
      expect(await g.look(at(address))).toMatchObject({ step: 'where', where: { address } });
      expect(text(g, target)).toContain(says);
    }
    const wrong = open(box, target);
    await wrong.look(at(A.inverter, '1502'));
    expect(text(wrong, target)).toBe('Something answers here, but it isn’t a NIBE S-series.');
    const silent = open(box, target);
    // Its number is under More options, so that opens.
    expect(await silent.look(at(A.heatPump, '', '9'))).toMatchObject({ more: true });
    expect(text(silent, target)).toBe(w.problem.unit_silent);
  });

  it('stops where looking again from the form can’t help', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    for (const [address, says] of [
      [A.full, w.problem.no_room],
      [A.notReleased, w.note.notYet],
    ] as const) {
      const g = open(box, target);
      expect(await g.look(at(address))).toMatchObject({ step: 'stopped', found: null });
      expect(text(g, target)).toBe(says);
    }
    const late = open(box, target);
    await late.look(at(A.tooLate));
    expect(await late.save()).toMatchObject({ step: 'stopped' });
    expect(text(late, target)).toBe(w.problem.expired);
    // Looking again takes the same address.
    late.guide.look();
    expect(await late.done()).toMatchObject({ step: 'confirm', where: { address: A.tooLate } });
  });

  it('says it when Link went off while the form was open', async () => {
    const box = createFakeHomeApp();
    await box.session.call('ownLink.set', { on: true });
    const target = await targetOf(box, SOLAR);
    await box.session.call('ownLink.set', { on: false });
    const g = open(box, target);
    expect(await g.look(at(A.inverter))).toMatchObject({ step: 'stopped' });
    expect(text(g, target)).toBe(w.note.link);
    expect(text(g, target, 'admin')).toBe(`${w.note.link} ${w.note.askOwner}`);
  });

  it('names what uses the address already, with its page when it is a device', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    const shelly = (await box.session.call('connectors.directory', {})).connections.find(
      (c) => c.family === 'c-shelly' && c.address,
    );
    const g = open(box, target);
    await g.look(at(shelly?.address as string));
    expect(text(g, target)).toMatch(/already uses this address\.$/);
    expect(addressProblemDevice(g.guide.state().problem)).toMatchObject({
      id: expect.any(String),
      moves: false,
    });
    const { settings } = await box.session.call('sources', {});
    await g.look(at(settings.knx.interface as string));
    expect(text(g, target)).toBe('KNX already uses this address.');
    expect(addressProblemDevice(g.guide.state().problem)).toBeNull();
  });

  it('never sends a save again when its answer is lost', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    const g = open(box, target);
    await g.look(at(A.heatPump));
    g.problem.lose = true;
    expect(await g.save()).toMatchObject({ step: 'stopped', problem: { is: 'lost' }, found: null });
    expect(text(g, target)).toContain('Check Connectors');
    await g.save();
    expect(g.sent.filter((i) => i.action === 'save')).toHaveLength(1);
    // It may well have been added, so the lists are read again.
    expect(g.saved).toHaveBeenCalledTimes(1);
  });

  it('says nothing was saved when a look gets no answer', async () => {
    const box = home();
    const target = await targetOf(box, NIBE);
    const g = open(box, target);
    g.problem.error = new Error('gone 192.168.4.31');
    expect(await g.look(at(A.heatPump))).toMatchObject({ step: 'where', problem: { is: 'failed' } });
    expect(text(g, target)).toBe(w.problem.failed);
  });
});

describe('changing an address', () => {
  it('starts filled in, moves the same device and keeps everything of it', async () => {
    const box = home();
    const id = await add(box, NIBE, at(A.heatPump), 'Heat pump');
    const target = await move(box, id, 'Heat pump');
    expect(target.device).toEqual({ id, name: 'Heat pump', at: at(A.heatPump, '502', '1') });
    const g = open(box, target);
    expect(g.guide.state()).toMatchObject({ step: 'where', where: at(A.heatPump, '502', '1') });
    const { found } = await g.look(at(A.heatPumpMoved, '502', '1'));
    expect(g.sent[0]).toMatchObject({ for: { device: id }, address: A.heatPumpMoved, port: 502, unit: 1 });
    if (!found) throw new Error('nothing found');
    // It has no serial number, so nobody but the person can say it is the same one.
    expect(addressFoundView(found, target, { locale: 'en' })).toMatchObject({
      same: w.found.same,
      stays: w.found.stays,
      yes: 'Yes, use this address',
    });
    expect(await g.save()).toMatchObject({ step: 'done', moved: 'Heat pump' });
    expect(g.sent.at(-1)).toEqual({ action: 'save', look: found.look });
    expect((await box.session.call('device', { device: id })).source).toMatchObject({
      address: A.heatPumpMoved,
    });
  });

  it('leaves the port empty when Home finds it by itself, and knows another device by its number', async () => {
    const box = home();
    const id = await add(box, SOLAR, at(A.inverter), 'Inverter');
    const target = await move(box, id, 'Inverter');
    expect(target.device?.at).toEqual(at(A.inverter, '', '1'));
    const other = open(box, target);
    expect(await other.look(at(A.otherInverter))).toMatchObject({ step: 'where' });
    expect(text(other, target)).toBe(
      'This is another SolarEdge inverter than Inverter. Add it as a new device instead.',
    );
    const { found } = await open(box, target).look(at(A.inverterMoved));
    expect(found?.same).toBe(true);
    expect(found && addressFoundView(found, target, { locale: 'en' }).same).toBeNull();
  });

  it('offers it for a device this home already has at another address', async () => {
    const box = home();
    const id = await add(box, SOLAR, at(A.inverter), 'Inverter');
    const g = open(box, await targetOf(box, SOLAR));
    await g.look(at(A.inverterMoved, '1502'));
    expect(text(g, await targetOf(box, SOLAR))).toBe(
      'This is Inverter, which Home knows at another address. Did its address change? Change it there.',
    );
    const known = addressProblemDevice(g.guide.state().problem);
    expect(known).toEqual({ id, name: 'Inverter', moves: true });
    const target = await move(box, id, 'Inverter');
    const where = addressMovedTo(g.guide.state().where, target.device?.at as AddressWhere);
    expect(where).toEqual(at(A.inverterMoved, '1502', '1'));
    const moving = open(box, target, where);
    moving.guide.look();
    expect(await moving.done()).toMatchObject({ step: 'confirm', found: { same: true } });
    expect(await moving.save()).toMatchObject({ step: 'done', moved: 'Inverter' });
  });

  it('is only there for a device the box can read elsewhere', async () => {
    const { families } = await view(home());
    const other = families.flatMap((f) => f.connections).flatMap((c) => c.deviceIds)[0] as string;
    expect(connectorMove(families, { id: other, name: 'x' }, 'en')).toBeNull();
  });
});
