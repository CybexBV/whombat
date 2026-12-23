/**
 * Connecting cameras, players and brokers, Weather and routine triggers on the web (Home API 2.60), through the app's
 * own pages over the made-up home. Also: a login or key is only ever in its field and in the one call that needs it.
 */
import type { QueryClient } from '@tanstack/react-query';
import * as query from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { homePriceValue, homeRuleEditorWords } from '@whombat/client/home-box';
import {
  connectionsWords,
  connectorDirectoryWords,
  connectorPageWords,
  connectorStory,
  eventsSetupWords,
  fillWords,
  homeBoxPath,
  weatherWords,
} from '@whombat/client/home-box-app';
import { FAKE_CALENDARS, FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const path = homeBoxPath(FAKE_HOME_BOX.key);
const w = connectionsWords('en');
const d = connectorDirectoryWords('en');
const c = connectorPageWords('en');
const protect = connectorStory('c-unifi-protect', 'en');
/** The step of the maker's own steps where the key goes names its field. */
const KEY_FIELD = protect?.login?.steps.find((s) => s.field)?.text ?? '';
const e = eventsSetupWords('en');
const weather = weatherWords('en');
const KEY = 'made-up-key-for-examples';
const PASSWORD = 'made-up-password';
const story = 'whombat:fixture-home-sources';
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function home(sources: string | null = null, as: 'owner' | 'admin' = 'owner', api: string | null = null) {
  if (sources) localStorage.setItem(story, sources);
  if (api) localStorage.setItem('whombat:fixture-home-api', api);
  const services = fixtureServices({ homeBoxes: as });
  const { app } = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const calls = vi.spyOn(app.session, 'call');
  const sent = (call: string) => calls.mock.calls.filter(([c]) => c === call).map(([, input]) => input);
  return { services, app, calls, sent };
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const type = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const at = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(selector);
    return el;
  });
/** A family's row, by the title a person reads on it. */
const inBrowse = (title: string) =>
  waitFor(() => {
    const rows = document.querySelectorAll<HTMLElement>('[data-home-connector-list="browse"] button');
    const row = [...rows].find((r) => r.querySelector('b')?.textContent === title);
    if (!row) throw new Error(title);
    return row;
  });
async function openFamily(title: string) {
  await press(connectorPageWords('en').add.title);
  fireEvent.change(await screen.findByRole('searchbox', { name: c.add.search }), {
    target: { value: title },
  });
  fireEvent.click(await inBrowse(title));
  await at('[data-connector]');
}
/** Its address in the field on the page, or in the step where it goes on. */
async function connectAt(address: string) {
  // Where something of the kind is connected already, a new one is one press away.
  const form = await at('[data-connect-address], [data-connect-another]');
  if (form.matches('[data-connect-another]')) {
    fireEvent.click(form);
    return connectAt(address);
  }
  fireEvent.change(form.querySelector('input') as HTMLElement, { target: { value: address } });
  fireEvent.click(form.querySelector('button[type="submit"]') as HTMLElement);
}

describe('Connectors', () => {
  it('connects a camera console: who answers, the key, which cameras, the check, and undo', async () => {
    const { services, sent } = home();
    const caches: QueryClient[] = [];
    const real = query.QueryClient.prototype.mount;
    vi.spyOn(query.QueryClient.prototype, 'mount').mockImplementation(function (this: QueryClient) {
      caches.push(this);
      return real.call(this);
    });
    const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')];
    const view = renderApp(`${path}/connectors`, services);
    await openFamily(w.family.unifi_protect);
    await connectAt('8.8.8.8');
    expect(await screen.findByText(c.address.problem.public)).toBeTruthy();
    expect(sent('connections.setup').some((i) => (i as { action: string }).action === 'begin')).toBe(false);

    // What people copy from the browser's bar is as good as the address in it.
    await connectAt('https://192.168.4.2/protect/dashboard');
    await screen.findByText('Camera console');
    await press(w.identity.show);
    expect(document.body.textContent).toContain('A7:A7:A7:A7 A7:A7:A7:A7');
    await press(w.identity.yes);

    const field = (await screen.findByLabelText(KEY_FIELD)) as HTMLInputElement;
    // The maker's own page opens at this very recorder, in another tab.
    const keys = await at('[data-connect-key-page]');
    expect(keys.getAttribute('href')).toBe('https://192.168.4.2/protect/integrations/');
    expect(keys.getAttribute('target')).toBe('_blank');
    expect(field).toMatchObject({ type: 'password', autocomplete: 'off' });
    expect(field.name).toBe('');
    // Going out of sight empties it, and says so.
    fireEvent.change(field, { target: { value: KEY } });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    hidden.mockRestore();
    expect(field.value).toBe('');
    expect(await screen.findByText(w.login.cleared)).toBeTruthy();

    fireEvent.change(field, { target: { value: 'the wrong one' } });
    await press(c.found.go);
    expect(await screen.findByText(fillWords(w.login.tries, { count: '4' }))).toBeTruthy();
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: KEY } });
    await press(c.found.go);

    const items = await at('[data-home-connection-items]');
    const ticks = within(items).getAllByRole('checkbox') as HTMLInputElement[];
    expect(ticks).toHaveLength(3);
    expect(ticks.some((t) => t.checked)).toBe(false);
    await press(w.check.review);
    expect(await screen.findByText(w.choose.needOne)).toBeTruthy();
    fireEvent.click(ticks[0] as HTMLElement);
    await press(w.check.review);
    expect(
      await screen.findByText(fillWords(w.check.network, { address: '192.168.4.2', port: '443' })),
    ).toBeTruthy();
    await press(w.save);
    expect(await screen.findByText(c.done.camerasTitle(1))).toBeTruthy();
    // Each suggestion is a way into Home, and nobody sees a picture yet.
    expect(await button(new RegExp(`^${c.done.setUp} · Choose who may see pictures`))).toBeTruthy();
    expect(screen.getByText(w.choose.nobody)).toBeTruthy();
    expect(view.location()).toBe(`${path}/connectors?connector=c-unifi-protect&way=connection&step=done`);

    const withKey = sent('connections.setup').filter((i) => JSON.stringify(i).includes(KEY));
    expect(withKey).toMatchObject([{ action: 'signIn' }]);
    const kept = [
      ...caches.flatMap((qc) => [
        ...qc
          .getQueryCache()
          .getAll()
          .map((x) => [x.queryKey, x.state]),
        ...qc
          .getMutationCache()
          .getAll()
          .map((x) => x.state),
      ]),
      { ...localStorage },
      { ...sessionStorage },
      view.location(),
      window.location.href,
      window.history.state,
      document.documentElement.outerHTML,
      logged.flatMap((l) => l.mock.calls.map(String)),
    ];
    expect(caches.length).toBeGreaterThan(0);
    expect(JSON.stringify(kept)).not.toContain(KEY);
    expect(JSON.stringify(kept)).not.toContain('the wrong one');

    await press(w.undo);
    expect((await screen.findAllByText(w.undone)).length).toBeGreaterThan(0);
  });

  it('says what an unencrypted broker with a login means, and saves only after “I understand”', async () => {
    const { services, sent } = home();
    renderApp(`${path}/connectors`, services);
    await openFamily('MQTT');
    // The first look is the safe one. It says so when nothing answers there, with the port and encryption to change.
    await connectAt('192.168.4.5');
    fireEvent.click(await screen.findByLabelText(new RegExp(`^${w.where.tls.replace(/[()]/g, '\\$&')}`)));
    expect(((await screen.findByLabelText(w.where.port)) as HTMLInputElement).value).toBe('1883');
    await connectAt('192.168.4.5');
    await type(w.login.username, 'home');
    await type(w.login.password, 'made-up-password');
    await press(c.found.go);
    await press(w.check.review);
    expect(await screen.findByText(w.check.limitsPlain)).toBeTruthy();
    expect(screen.queryByText(w.check.limitsOpen)).toBeNull();
    expect(((await button(w.save)) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await screen.findByLabelText(w.check.understood));
    await waitFor(async () => expect(((await button(w.save)) as HTMLButtonElement).disabled).toBe(false));
    await press(w.save);
    await button(new RegExp(`^${c.done.setUp} · Choose your devices`));
    expect(sent('connections.setup')).toContainEqual(
      expect.objectContaining({ change: expect.objectContaining({ kind: 'save', understood: true }) }),
    );
  });

  it('brings back what a restore held with one press', async () => {
    const { services, sent } = home('held');
    renderApp(`${path}/connectors`, services);
    const card = await at('[data-home-connections-held]');
    expect(card.textContent).toContain('Porch cameras');
    fireEvent.click(within(card).getByRole('button', { name: w.held.use }));
    await waitFor(() => expect(within(card).getAllByRole('button', { name: w.held.use })).toHaveLength(1));
    await at('[data-home-connection-preview="resume"]');
    fireEvent.click(within(card).getByRole('button', { name: w.held.use }));
    expect(await screen.findByText(w.changed)).toBeTruthy();
    expect(sent('connections.setup')).toContainEqual(expect.objectContaining({ action: 'confirm' }));
  });

  it('says so when an older file didn’t read', async () => {
    const { services } = home('refused');
    renderApp(`${path}/connectors`, services);
    expect(await screen.findByText(w.older.refused)).toBeTruthy();
  });

  it.each([
    [null, false],
    ['onvif', true],
  ])('offers other cameras only where the box does (%s)', async (sources, there) => {
    const { services } = home(sources);
    renderApp(`${path}/connectors`, services);
    await press(connectorPageWords('en').add.title);
    fireEvent.click(await screen.findByRole('button', { name: d.category.media }));
    await inBrowse(w.family.frigate);
    expect(!!screen.queryByText(w.family.onvif)).toBe(there);
  });

  it('shows an admin the families, asks nothing for them, and an older box none', async () => {
    const admin = home(null, 'admin');
    const view = renderApp(`${path}/connectors`, admin.services);
    await press(connectorPageWords('en').add.title);
    fireEvent.click(await inBrowse(w.family.frigate));
    expect(await screen.findByText(d.note.owner)).toBeTruthy();
    expect(document.querySelector('[data-connect-address], [data-home-connector-action]')).toBeNull();
    expect(admin.sent('connections.setup')).toEqual([]);
    view.unmount();
    const older = home('seeded', 'owner', '2.59');
    renderApp(`${path}/connectors`, older.services);
    await press(connectorPageWords('en').add.title);
    await inBrowse('MQTT');
    expect(screen.queryByText(w.family.frigate)).toBeNull();
    expect(screen.queryByRole('button', { name: d.category.media })).toBeNull();
    expect(older.sent('connections.setup')).toEqual([]);
  });
});

describe('a certificate that changed', () => {
  // The second one still reads as connected when Test hears that another certificate answers.
  it.each([
    ['Holiday cameras', false],
    ['Porch cameras', true],
  ] as const)('says so for %s, never “doesn’t respond”, and leads to a new look', async (title, test) => {
    const { services, app, calls } = home('seeded');
    calls.mockRestore();
    const real = app.session.call.bind(app.session);
    vi.spyOn(app.session, 'call').mockImplementation((async (name: string, input: { action?: string }) => {
      const out = await real(name as never, input as never);
      return name === 'connections.setup' && input.action === 'test'
        ? { ...(out as object), problem: 'changed' }
        : out;
    }) as never);
    renderApp(`${path}/connectors`, services);
    await press(connectorPageWords('en').add.title);
    fireEvent.change(await screen.findByRole('searchbox', { name: c.add.search }), {
      target: { value: w.family.unifi_protect },
    });
    fireEvent.click(await inBrowse(w.family.unifi_protect));
    const row = await waitFor(() => {
      const rows = document.querySelectorAll<HTMLElement>('[data-connector] [data-connect-row="connected"]');
      const mine = [...rows].find((r) => r.textContent?.includes(title));
      if (!mine) throw new Error(title);
      return mine;
    });
    expect(row.textContent).toContain(test ? d.status.reading : d.status.changed);
    fireEvent.click(within(row).getByRole('button', { name: new RegExp(title) }));
    if (test) await press(w.page.test);
    const notice = await at('[data-household-notice="connection-changed"]');
    expect(notice.textContent).toContain(w.identity.changed);
    expect(document.querySelector('[data-connect-note="connection-test"]')).toBeNull();
    expect(document.body.textContent).not.toContain(w.state.unreachable);
    fireEvent.click(within(notice).getByRole('button', { name: w.page.check }));
    expect(await at('[data-home-connection-guide]')).toBeTruthy();
    if (!test) {
      await waitFor(() => expect(document.querySelectorAll('[data-home-identity]')).toHaveLength(2));
      expect(await button(w.identity.yes)).toBeTruthy();
      // It isn't theirs: nothing changes, and the connection still says so.
      await press(w.identity.no);
      expect(await at('[data-household-notice="connection-changed"]')).toBeTruthy();
    }
  });
});

describe('Weather', () => {
  it('shows what the panels would make while they are edited, and saves exactly that', async () => {
    const { services, sent } = home('seeded');
    renderApp(`${path}/settings?section=weather`, services);
    const before = (await at('[data-home-weather-solar]')).textContent;
    const [first] = await screen.findAllByLabelText(weather.kWp);
    fireEvent.change(first as HTMLElement, { target: { value: '8,4' } });
    const save = (await button(weather.save)) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await waitFor(() => expect(save.disabled).toBe(false), { timeout: 3000 });
    expect((await at('[data-home-weather-solar]')).textContent).not.toBe(before);
    fireEvent.click(save);
    expect(await screen.findByText(weather.saved)).toBeTruthy();
    const previews = sent('weather.setup').filter((i) => (i as { action: string }).action === 'preview');
    expect(previews.at(-1)).toMatchObject({
      change: { settings: { panels: [{ kWp: 8.4 }, {}] } },
    });
    expect(screen.getByRole('link', { name: 'Contains modified ECMWF open data' })).toBeTruthy();
  });

  it('asks for the home’s place before the forecast', async () => {
    const { services } = home('noPlace');
    renderApp(`${path}/settings?section=weather`, services);
    expect(await screen.findByText(weather.place)).toBeTruthy();
    expect(((await screen.findByRole('switch')) as HTMLButtonElement).disabled).toBe(true);
    expect(await at('[data-home-place-edit]')).toBeTruthy();
  });

  it('isn’t there on an older box, or for an admin', async () => {
    for (const [as, api] of [
      ['owner', '2.59'],
      ['admin', null],
    ] as const) {
      const { services, sent } = home('seeded', as, api);
      const view = renderApp(`${path}/settings`, services);
      await at('[data-setting="rooms"]');
      expect(document.querySelector('[data-setting="weather"]')).toBeNull();
      expect(sent('weather.setup')).toEqual([]);
      view.unmount();
    }
  });
});

describe('What can start a routine', () => {
  it('shows a webhook’s key once, and nowhere after', async () => {
    const { services, sent, calls } = home('seeded');
    renderApp(`${path}/automations`, services);
    const setup = within(await at('[data-home-events-setup]'));
    fireEvent.click(await setup.findByRole('button', { name: e.add }));
    fireEvent.click(await setup.findByLabelText(new RegExp(`^${e.webhook}`)));
    fireEvent.change(await setup.findByLabelText(e.name), { target: { value: 'Bélen aan de deur' } });
    expect((setup.getByLabelText(e.word) as HTMLInputElement).value).toBe('belen-aan-de-deur');
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    fireEvent.click(await setup.findByRole('button', { name: e.save }));
    const once = await at('[data-home-event-once]');
    // Among everything Routines asks, some of it unknown to this made-up home.
    const answers = await Promise.allSettled(calls.mock.results.map((r) => r.value));
    const saved = answers
      .map((a) => (a.status === 'fulfilled' ? a.value : null))
      .find((out) => (out as { once?: unknown } | null)?.once) as unknown as { once: { secret: string } };
    expect(once.textContent).toContain(saved.once.secret);
    // Leaving without it takes a second look.
    fireEvent.click(within(once).getByRole('button', { name: e.leave }));
    expect(within(once).getByText(e.leaveWarn)).toBeTruthy();
    fireEvent.click(within(once).getByRole('button', { name: e.copied }));
    await waitFor(() => expect(document.querySelector('[data-home-event-once]')).toBeNull());
    expect(document.documentElement.outerHTML).not.toContain(saved.once.secret);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(saved.once.secret);
    expect(sent('events.setup')).toContainEqual(expect.objectContaining({ action: 'confirm' }));
  });

  it('reads a calendar file here and sends only its times', async () => {
    const { services, sent } = home();
    renderApp(`${path}/automations`, services);
    const setup = within(await at('[data-home-events-setup]'));
    fireEvent.click(await setup.findByRole('button', { name: e.add }));
    fireEvent.click(await setup.findByLabelText(e.calendar));
    fireEvent.change(await setup.findByLabelText(e.name), { target: { value: 'Bins' } });
    fireEvent.click(await setup.findByLabelText(e.file));
    const start = new Date(Date.now() + 86_400_000).toISOString().replace(/[-:]|\.\d+/g, '');
    const text = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x@example.com\nSUMMARY:Paper bin at number 12\nDTSTART:${start}\nEND:VEVENT\nEND:VCALENDAR`;
    fireEvent.change(setup.getByLabelText(e.pickFile), {
      target: { files: [new File([text], 'bins.ics', { type: 'text/calendar' })] },
    });
    await setup.findByText(/^1 times/);
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    fireEvent.click(await setup.findByRole('button', { name: e.save }));
    await setup.findByText(e.savedDone);
    const inputs = JSON.stringify(sent('events.setup'));
    expect(inputs).toContain('"from":"file"');
    expect(inputs).not.toMatch(/Paper bin|x@example/);
  });

  it('sends a calendar’s login only to who the owner agreed to, and says who answers instead', async () => {
    const { services, sent } = home();
    renderApp(`${path}/automations`, services);
    const setup = within(await at('[data-home-events-setup]'));
    const fill = (label: string, value: string) =>
      fireEvent.change(setup.getByLabelText(label), { target: { value } });
    const previews = () =>
      sent('events.setup').filter((i) => (i as { action: string }).action === 'preview') as {
        change: { spec: { calendar: { identity?: unknown } } };
      }[];
    fireEvent.click(await setup.findByRole('button', { name: e.add }));
    fireEvent.click(await setup.findByLabelText(e.calendar));
    fireEvent.click(await setup.findByLabelText(e.server));
    fill(e.name, 'Holidays');
    fill(w.where.address, FAKE_CALENDARS.changes);
    fill(e.path, '/holidays.ics');
    fill(w.login.username, 'home');
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    expect(await setup.findByText(w.login.both)).toBeTruthy();
    fill(w.login.password, PASSWORD);
    fireEvent.click(setup.getByRole('button', { name: e.check }));

    expect(await setup.findByText(fillWords(e.who.lead, { address: FAKE_CALENDARS.changes }))).toBeTruthy();
    expect(setup.queryByRole('button', { name: e.save })).toBeNull();
    fireEvent.click(setup.getByRole('button', { name: w.identity.show }));
    expect(setup.getByText(/^B2:B2/)).toBeTruthy();
    const agree = () => setup.getByRole('button', { name: e.who.agree }) as HTMLButtonElement;
    // Out of sight the login goes, and with it the way to send it.
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    hidden.mockRestore();
    expect(await setup.findByText(w.login.cleared)).toBeTruthy();
    expect(agree().disabled).toBe(true);
    fill(w.login.password, PASSWORD);
    fireEvent.click(agree());

    // Somebody else answers by now: nothing was sent, and both are there to compare.
    expect(await setup.findByText(e.who.changed)).toBeTruthy();
    expect(document.querySelectorAll('[data-home-identity]')).toHaveLength(2);
    expect(setup.getByText(/^D4:D4/)).toBeTruthy();
    expect((setup.getByLabelText(w.login.password) as HTMLInputElement).value).toBe('');
    expect(agree().disabled).toBe(true);
    // It takes the login and says no: said at the field, with the same one still there to try again.
    fill(w.login.password, 'not this one');
    fireEvent.click(agree());
    expect((await setup.findByText(w.problem.login_refused)).getAttribute('role')).toBe('alert');
    expect(setup.getByLabelText(w.login.password).getAttribute('aria-describedby')).toBe(
      setup.getByText(w.problem.login_refused).id,
    );
    expect(document.querySelectorAll('[data-home-identity]')).toHaveLength(1);
    expect(setup.queryByRole('button', { name: e.save })).toBeNull();
    fill(w.login.password, PASSWORD);
    fireEvent.click(agree());
    fireEvent.click(await setup.findByRole('button', { name: e.save }));
    await setup.findByText(e.savedDone);
    expect(previews().map((p) => !!p.change.spec.calendar.identity)).toEqual([false, true, true, true]);
    expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href])).not.toContain(
      PASSWORD,
    );
  });

  it('warns that a login goes unencrypted, and takes no for an answer', async () => {
    const { services, sent } = home();
    renderApp(`${path}/automations`, services);
    const setup = within(await at('[data-home-events-setup]'));
    const fill = (label: string, value: string) =>
      fireEvent.change(setup.getByLabelText(label), { target: { value } });
    fireEvent.click(await setup.findByRole('button', { name: e.add }));
    fireEvent.click(await setup.findByLabelText(e.calendar));
    fireEvent.click(await setup.findByLabelText(e.server));
    fill(e.name, 'Holidays');
    fill(w.where.address, FAKE_CALENDARS.plain);
    fill(e.path, '/holidays.ics');
    fill(w.login.username, 'home');
    fill(w.login.password, PASSWORD);
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    expect(await setup.findByText(e.who.plain)).toBeTruthy();
    fireEvent.click(setup.getByRole('button', { name: w.identity.no }));
    expect(setup.queryByText(e.who.plain)).toBeNull();
    expect((setup.getByLabelText(w.where.address) as HTMLInputElement).value).toBe(FAKE_CALENDARS.plain);
    // Another address is another question.
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    await setup.findByText(e.who.plain);
    fill(w.where.address, '192.168.4.99');
    expect(setup.queryByText(e.who.plain)).toBeNull();
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    expect(await setup.findByText(w.problem.unreachable)).toBeTruthy();
    expect(setup.queryByRole('button', { name: e.who.agree })).toBeNull();
    expect(JSON.stringify(sent('events.setup'))).not.toContain('"identity"');
  });

  it('listens for a message without starting anything', async () => {
    const { services } = home('seeded');
    renderApp(`${path}/automations`, services);
    fireEvent.click(await button(`${e.listen} · Letterbox`));
    expect(await screen.findByText(e.listening)).toBeTruthy();
    expect(await screen.findByText(/^Received at/, {}, { timeout: 4000 })).toBeTruthy();
  });
});

describe('from the places that show it', () => {
  it('lets a device say who is home, and leaves the yes to that person', async () => {
    const { services, app, sent } = home();
    const people = await app.session.call('people', {});
    const other = people.people.find((p) => p.role !== 'owner');
    if (!other) throw new Error('nobody else');
    renderApp(`${path}/people`, services);
    const part = within(await at(`[data-home-presence-setup="${other.person}"]`));
    fireEvent.click(part.getByRole('button', { name: fillWords(e.presence.add, { name: other.name }) }));
    fireEvent.change(part.getByLabelText(e.name), { target: { value: 'Hall keypad' } });
    fireEvent.click(part.getByRole('button', { name: e.check }));
    fireEvent.click(await part.findByRole('button', { name: e.save }));
    fireEvent.click(await part.findByRole('button', { name: e.copied }));
    expect(await part.findByText(fillWords(e.presence.pending, { name: other.name }))).toBeTruthy();
    expect(sent('events.setup')).toContainEqual(
      expect.objectContaining({
        change: expect.objectContaining({ kind: 'presence.add', via: { by: 'webhook' } }),
      }),
    );
  });

  it.each([
    ['owner', null, true],
    ['admin', null, false],
    ['owner', '2.59', false],
  ] as const)('shows %s on %s the way to add a camera: %s', async (as, api, there) => {
    localStorage.setItem('whombat:fixture-home-household', 'ready');
    const { services, app, calls } = home(null, as, api);
    calls.mockRestore();
    const real = app.session.call.bind(app.session);
    let asked = 0;
    vi.spyOn(app.session, 'call').mockImplementation((async (name: string, input: unknown) => {
      if (name !== 'cameras') return real(name as never, input as never);
      asked++;
      return { cameras: [], next: null };
    }) as never);
    renderApp(path, services);
    if (there) {
      const row = await at('[data-home-add-media="cameras"]');
      expect(row.textContent).toContain(w.empty.cameras);
      // Home draws its page again while it loads, so press the row that is there now.
      const media = await waitFor(() => {
        const now = document.querySelector('[data-home-add-media="cameras"]');
        if (now) fireEvent.click(now);
        return screen.getByRole('button', { name: d.category.media });
      });
      await waitFor(() => expect(media.getAttribute('aria-pressed')).toBe('true'));
    } else {
      await at('[data-household-place="home"]');
      await waitFor(() => expect(asked).toBeGreaterThan(0));
      await new Promise((done) => setTimeout(done, 50));
      expect(document.querySelector('[data-home-add-media]')).toBeNull();
    }
  });
});

describe('going on from there', () => {
  it('opens camera access with the camera just connected filled in', async () => {
    const { services } = home();
    renderApp(`${path}/connectors`, services);
    await openFamily(w.family.unifi_protect);
    await connectAt('192.168.4.2');
    await press(w.identity.yes);
    await type(KEY_FIELD, KEY);
    await press(c.found.go);
    const items = await at('[data-home-connection-items]');
    const ticks = within(items).getAllByRole('checkbox');
    fireEvent.click(ticks[0] as HTMLElement);
    fireEvent.click(ticks[1] as HTMLElement);
    await press(w.check.review);
    await waitFor(async () => expect(((await button(w.save)) as HTMLButtonElement).disabled).toBe(false));
    await press(w.save);
    expect(await screen.findByText(c.done.camerasTitle(2))).toBeTruthy();
    await press(new RegExp(`^${c.done.setUp} · Choose who may see pictures`));
    const sheet = within(await at('[data-household-sheet="camera-grant"]'));
    expect((await sheet.findByRole('radio', { checked: true })).closest('label')?.textContent).toBe(
      'Front door',
    );
  });

  it('says at the field that a camera can’t report something', async () => {
    const { services, sent } = home();
    renderApp(`${path}/automations`, services);
    const setup = within(await at('[data-home-events-setup]'));
    fireEvent.click(await setup.findByRole('button', { name: e.add }));
    fireEvent.click(await setup.findByLabelText(e.camera));
    fireEvent.change(await setup.findByLabelText(e.name), { target: { value: 'Someone there' } });
    const camera = (await setup.findByLabelText(e.camera, { selector: 'select' })) as HTMLSelectElement;
    const other = [...camera.options].find((o) => o.value && !o.value.endsWith('front-door'));
    if (!other) throw new Error('one camera');
    fireEvent.change(camera, { target: { value: other.value } });
    const ring = await setup.findByRole('checkbox', { name: 'Doorbell' });
    fireEvent.click(ring);
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    const said = await setup.findByRole('alert');
    expect(said.textContent).toBe(e.cameraKinds);
    expect(said.closest('fieldset')?.contains(ring)).toBe(true);
    // The form stays as it was, ready to put right.
    fireEvent.click(ring);
    await waitFor(() => expect(setup.queryByRole('alert')).toBeNull());
    fireEvent.click(setup.getByRole('button', { name: e.check }));
    expect(await setup.findByRole('button', { name: e.save })).toBeTruthy();
    expect(sent('events.setup').filter((i) => (i as { action: string }).action === 'preview')).toHaveLength(
      2,
    );
  });

  it('adds “only when the price is below” to an automation, and saves its limit after it', async () => {
    const { services, app, sent, calls } = home();
    const rule = app.rules.rows().find((r) => r.name === 'Good night');
    if (!rule) throw new Error('no rule');
    renderApp(`${path}/automations/${rule.rule}/edit`, services);
    const editor = within(await at('[data-home-rule-editor]'));
    const words = homeRuleEditorWords('en');
    await waitFor(() => expect(sent('events.setup').length).toBeGreaterThan(0));
    fireEvent.click(editor.getByRole('button', { name: words.rule.addIf }));
    const value = homePriceValue('import');
    const pick = await waitFor(() => {
      const found = [...document.querySelectorAll('select')]
        .reverse()
        .find((x) => [...x.options].some((o) => o.value === value));
      if (!found) throw new Error('no price to pick');
      return found;
    });
    fireEvent.change(pick, { target: { value } });
    const limit = await editor.findByLabelText(e.price.below);
    const save = editor.getByRole('button', { name: words.save.save }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(limit, { target: { value: 'cheap' } });
    expect(editor.getByText(e.price.bad)).toBeTruthy();
    fireEvent.change(limit, { target: { value: '0,18' } });
    await waitFor(() => expect(save.disabled).toBe(false), { timeout: 4000 });
    fireEvent.click(save);
    await waitFor(() =>
      expect(sent('events.setup')).toContainEqual(
        expect.objectContaining({
          change: { kind: 'price', limit: { rule: rule.rule, import: 0.18, export: null } },
        }),
      ),
    );
    const order = calls.mock.calls.map(([call, input]) =>
      call === 'events.setup' ? (input as { action: string }).action : call,
    );
    expect(order.indexOf('rules.save')).toBeLessThan(order.lastIndexOf('confirm'));
    await waitFor(() => expect(document.querySelector('[data-home-rule-editor]')).toBeNull());
  });
});
