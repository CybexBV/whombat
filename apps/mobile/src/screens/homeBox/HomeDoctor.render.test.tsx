/** The Rooms card stays reachable without device warnings and never sends a control request. */
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDoctorWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { expect, it, vi } from 'vitest';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeHealthCard } from './HomeHealth';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => ({}) }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

it('opens a private Dutch report on the phone and reads again after showing the impact', async () => {
  const fake = createFakeHomeApp({ as: 'owner', health: 'attention' });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const calls = vi.spyOn(app, 'call');
  const locale = 'nl-NL';
  const w = homeDoctorWords(locale);
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, locale),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: 'owner',
    powers: homePowers('owner'),
    forget: () => {},
  };
  const page = (scope: HomeBoxHere) => (
    <HomeBoxHereProvider value={scope}>
      <HomeHealthCard o={{ locale }} health={null} counts={null} open={vi.fn()} />
    </HomeBoxHereProvider>
  );
  const screen = await renderOnPhone(page(here), { locale });
  const press = async (label: string) => {
    const button = screen.buttons().find((b) => b.label.includes(label));
    if (!button) throw new Error(`Missing button ${label}`);
    await button.press();
  };
  try {
    expect(calls).not.toHaveBeenCalled();
    await press(w.title);
    await press(w.status.open);
    const lines = screen.texts();
    expect(lines).toContain(w.evidence);
    expect(lines).toContain(w.verify);
    expect(lines).toContain(w.impact);
    expect(lines.indexOf(w.steps)).toBeGreaterThan(lines.indexOf(w.impact));
    await press(w.refresh);
    expect(calls.mock.calls).toEqual(Array(2).fill(['health.doctor', { language: 'nl' }]));
    await screen.rerender(page({ ...here, state: { phase: 'connecting' } }));
    expect(screen.texts()).not.toContain(w.title);
    expect(screen.texts()).not.toContain(w.evidence);
  } finally {
    await screen.unmount();
  }
});
