import { DashboardView } from '@whombat/home-api/v2';
import { DASHBOARD_WHOLE_VIEW } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { type DashPageInput, dashBlocks, dashPage, dashRoomPreview } from './dashboards';

function pending(key = 'kitchen'): DashPageInput {
  const view = DashboardView.parse({ ...DASHBOARD_WHOLE_VIEW, page: 'home' });
  const page = dashPage(view, key);
  if (!page) throw new Error('Missing fixture page');
  return { view, page, homeLights: null, o: { locale: 'en' } };
}

describe('a room awaiting its dashboard page', () => {
  it('only previews pending room destinations on the current dashboard', () => {
    expect(dashRoomPreview(pending('energy'))).toEqual([]);
    const input = pending();
    input.view.page = input.page.key;
    expect(dashRoomPreview(input)).toEqual([]);
    delete input.view.page;
    expect(dashRoomPreview(input)).toEqual([]);
    input.view.page = 'home';
    input.view.dashboard.pages = input.view.dashboard.pages.filter((p) => p.key !== input.page.key);
    expect(dashRoomPreview(input)).toEqual([]);
  });

  it('keeps scenes and readings across the width without empty date or heading cards', () => {
    const input = pending();
    input.page.sections = [
      { kind: 'greeting', mode: true },
      { kind: 'heading', title: 'Kitchen' },
      { kind: 'scenes', scenes: [] },
      { kind: 'readings', items: [{ value: 'kitchen-thermostat.temperature', chart: false }] },
      { kind: 'lights', lights: ['kitchen-ceiling.on'], all: true },
      { kind: 'blinds', blinds: ['kitchen-shade.position'] },
    ];
    const blocks = dashBlocks(dashRoomPreview(input));
    expect(blocks.map((b) => (b.kind === 'one' ? b.section.kind : 'cards'))).toEqual([
      'scenes',
      'readings',
      'cards',
    ]);
  });

  it('follows a room tile even from another page and keeps the destination’s labels and order', () => {
    const input = pending();
    input.page.room = null;
    input.view.page = 'living-room';
    input.o.locale = 'nl';
    input.page.sections = [
      {
        kind: 'readings',
        title: 'Keuken',
        items: [
          { value: 'kitchen-thermostat.temperature', label: 'Binnen', chart: true },
          { value: 'kitchen-sensor.humidity', label: 'Vocht', chart: false },
        ],
      },
      { kind: 'lights', lights: ['kitchen-ceiling.on'], all: true },
      {
        kind: 'climate',
        temperature: 'kitchen-thermostat.temperature',
        setpoint: 'kitchen-thermostat.set-to',
      },
      { kind: 'blinds', blinds: ['kitchen-shade.position'] },
    ];
    input.view.values = input.view.values
      .filter((v) => v.value !== 'kitchen-thermostat.set-to')
      .map((v) => ({ ...v, fresh: false }));
    const before = structuredClone(input);
    const sections = dashRoomPreview(input);
    expect(sections).toMatchObject([
      {
        title: 'Keuken',
        rows: [
          { label: 'Binnen', value: '21,4 °C' },
          { label: 'Vocht', value: null },
        ],
      },
      { title: 'Lampen', rows: [{ label: 'Kitchen ceiling', value: 'Aan' }] },
      {
        title: 'Klimaat',
        rows: [
          { label: 'Temperatuur', value: '21,4 °C' },
          { label: 'Ingesteld op', value: null },
        ],
      },
      { title: 'Zonwering', rows: [] },
    ]);
    for (const section of sections) {
      expect(Object.keys(section).sort()).toEqual(['key', 'kind', 'rows', 'title']);
      for (const row of section.rows) expect(Object.keys(row).sort()).toEqual(['key', 'label', 'value']);
    }
    expect(input).toEqual(before);
  });

  it('shows the exact thermometer chosen for this page even when it belongs to another room', () => {
    const input = pending();
    const temperature = 'kitchen-thermostat.temperature';
    input.page.sections = [
      { kind: 'readings', items: [{ value: temperature, chart: false }] },
      { kind: 'climate', temperature },
    ];
    input.view.values = input.view.values.map((v) => (v.value === temperature ? { ...v, room: 'hall' } : v));
    expect(dashRoomPreview(input).map((s) => s.rows.map((r) => r.value))).toEqual([['21.4 °C'], ['21.4 °C']]);
  });

  it('uses the room itself without a tile and withholds contact, lock and alarm verdicts', () => {
    const input = pending('living-room');
    for (const page of input.view.dashboard.pages)
      page.sections = page.sections.filter((s) => s.kind !== 'rooms');
    input.page.sections.push(
      { kind: 'switches', items: [{ value: 'plug.on' }, { value: 'window.open' }, { value: 'door.lock' }] },
      { kind: 'open_now', contacts: ['window.open'] },
      { kind: 'alarm' },
    );
    const device = { room: 'living-room', fresh: true, control: null };
    input.view.values.push(
      {
        ...device,
        value: 'plug.on',
        deviceKind: 'power',
        deviceName: 'Fan',
        name: 'On',
        reading: { kind: 'on', on: false },
        control: { word: 'on', range: { kind: 'on' } },
      },
      {
        ...device,
        value: 'window.open',
        deviceKind: 'contact',
        deviceName: 'Window',
        name: 'Open',
        reading: { kind: 'open', open: false },
      },
      {
        ...device,
        value: 'door.lock',
        deviceKind: 'sensor',
        deviceName: 'Door',
        name: 'State',
        reading: { kind: 'state', state: 'locked' },
      },
    );
    const sections = dashRoomPreview(input);
    expect(sections).toMatchObject([
      { title: 'Blinds', rows: [{ label: 'Left blind', value: '80 % closed' }] },
      { title: 'Lights', rows: [] },
      {
        title: 'Switches',
        rows: [
          { label: 'Fan', value: 'Off' },
          { label: 'Window', value: null },
          { label: 'Door', value: null },
        ],
      },
      { rows: [] },
      { rows: [] },
    ]);
  });

  it('never pairs a light by device alone or treats a missing report as off', () => {
    const input = pending();
    input.page.sections = [
      {
        kind: 'lights',
        all: true,
        lights: [
          'bridge.level-2',
          'bridge.on-2',
          'bridge.on-3',
          'kitchen-ceiling.on',
          'hall-ceiling.on',
          'lamp.on',
        ],
      },
    ];
    input.view.lights.push(
      { value: 'bridge.on', room: 'kitchen', name: 'Other channel', on: false },
      {
        value: 'bridge.on-2',
        room: 'kitchen',
        name: 'Table',
        on: true,
        control: true,
        level: { value: 'bridge.level-2', percent: 45, control: true },
      },
    );
    input.view.missing.push({ kind: 'value', value: 'kitchen-ceiling.on' });
    input.view.values.push({
      value: 'lamp.on',
      deviceName: 'Lamp',
      deviceKind: 'light',
      name: 'On',
      room: 'kitchen',
      reading: null,
      control: { word: 'on', range: { kind: 'on' } },
    });
    expect(dashRoomPreview(input)).toMatchObject([
      {
        rows: [
          { label: 'Table', value: 'On · 45 %' },
          { label: 'Lamp', value: null },
        ],
      },
    ]);
    input.view.missing.push({ kind: 'value', value: 'bridge.level-2' });
    expect(dashRoomPreview(input)[0]?.rows[0]).toMatchObject({ label: 'Table', value: 'On' });
  });

  it('keeps overview facts with the right room and never assigns its average to a device', () => {
    const input = pending('living-room');
    input.view.page = 'kitchen';
    input.view.values = input.view.values.filter((v) => v.room === 'kitchen');
    const base = { floor: 'ground', outside: false, devices: 2 };
    input.overview = {
      floors: [
        {
          id: 'ground',
          name: 'Ground',
          rooms: [
            { ...base, id: 'kitchen', name: 'Kitchen', temperature: 30, facts: [] },
            {
              ...base,
              id: 'living-room',
              name: 'Living room',
              temperature: 19.2,
              facts: [
                { fact: 'humidity', percent: 50 },
                { fact: 'someone_here', since: '2026-12-01T10:00:00Z' },
              ],
            },
          ],
        },
      ],
    };
    expect(dashRoomPreview(input)).toMatchObject([
      {
        title: 'Room readings',
        rows: [
          { label: 'Temperature', value: '19.2 °C' },
          { label: 'Humidity', value: '50 %' },
        ],
      },
      { title: 'Blinds', rows: [] },
      { title: 'Lights', rows: [] },
    ]);
  });

  it('bounds the initial work and keeps repeated sections and rows distinct', () => {
    const input = pending();
    input.page.sections = Array.from({ length: 10 }, () => ({
      kind: 'readings' as const,
      items: Array.from({ length: 12 }, () => ({ value: 'kitchen-thermostat.temperature', chart: true })),
    }));
    const sections = dashRoomPreview(input);
    expect(sections).toHaveLength(8);
    expect(new Set(sections.map((s) => s.key)).size).toBe(8);
    for (const section of sections) {
      expect(section.rows).toHaveLength(6);
      expect(new Set(section.rows.map((r) => r.key)).size).toBe(6);
    }
  });
});
