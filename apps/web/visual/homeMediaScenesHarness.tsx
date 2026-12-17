/**
 * Home media scenes harness (dev only, served by Vite at `/visual/homeMediaScenes.html`). The whole web app (`App`, its
 * router, shell and providers) over the made-up Home box with scenes that play on players and screens (Home API 2.39,
 * `createFakeHomeApp({ seedMediaScenes: true })`): Film night sets a lamp and then turns the attic projector on, lowers
 * the screen and picks an input, its screen step asking first; Morning radio tunes the study speaker only. Invented
 * home, players and people: no real device, account or service.
 *
 *   /visual/homeMediaScenes.html?area=home&theme=dark&lang=nl
 *
 * Areas: `home` (an owner's Home: the whole home's scenes and both scenes among the favourites, nothing granted yet),
 * `granted` (the same with Film night's steps granted), `study` (the study's page with Morning radio), `dashboard` (a
 * dashboard page with both scenes' buttons), `member` (a member's Home) and `older` (a Home box at 2.38: Film night
 * without its player steps among the favourites, and no Morning radio, whose steps are all it has). The spec presses,
 * answers and opens the editor itself, as a person would.
 */
import { createMemoryHistory } from '@tanstack/react-router';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { App } from '../src/app/App';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import {
  dashboardSceneMedia,
  favouriteSceneMedia,
  grantSceneMedia,
  sceneMediaHub,
  sceneMediaIds,
} from '../src/features/homeBox/homeSceneMediaFake';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const lang = params.get('lang') === 'nl' ? 'nl' : 'en';
const area = params.get('area') ?? 'home';
writeStoredTheme(theme);
applyTheme(theme);

const BASE = homeBoxPath(FAKE_HOME_BOX.key);

interface Setup {
  as: FakeHomePerson;
  minor?: number;
  grant?: boolean;
  favourites?: boolean;
  dashboard?: boolean;
  path: (dashboard: string | null) => string;
}

const SETUP: Record<string, Setup> = {
  home: { as: 'owner', favourites: true, path: () => BASE },
  granted: { as: 'owner', favourites: true, grant: true, path: () => BASE },
  study: { as: 'owner', path: () => `${BASE}/rooms/study` },
  dashboard: { as: 'owner', dashboard: true, path: (id) => `${BASE}/dashboards/${id ?? ''}` },
  member: { as: 'member', favourites: true, path: () => BASE },
  older: { as: 'owner', minor: 38, favourites: true, path: () => BASE },
};

async function start() {
  const setup = SETUP[area] ?? (SETUP.home as Setup);
  const hub = sceneMediaHub({ as: setup.as, lang, ...(setup.minor !== undefined && { minor: setup.minor }) });
  const ids = await sceneMediaIds(hub.app);
  // As an owner did it before this person opened the page: granted, kept as favourites, put on a dashboard.
  if (setup.grant) await grantSceneMedia(hub.app, ids.film);
  if (setup.favourites) await favouriteSceneMedia(hub.app);
  const dashboard = setup.dashboard ? await dashboardSceneMedia(hub.app) : null;
  const services = createAppServices({ fixtures: {}, homeBoxes: hub });
  const history = createMemoryHistory({ initialEntries: [setup.path(dashboard)] });
  const root = document.getElementById('root');
  if (!root) throw new Error('Missing #root element');
  root.dataset.homeMediaScenesArea = area;
  root.dataset.homeMediaScenesFilm = ids.film;
  root.dataset.homeMediaScenesRadio = ids.radio;
  createRoot(root).render(
    <StrictMode>
      <App services={services} history={history} />
    </StrictMode>,
  );
}

// A setup the made-up Home box refuses says why on the root, so the spec stops on the reason instead of waiting out
// its time for a page that never comes.
start().catch((error: unknown) => {
  const root = document.getElementById('root');
  const why = error instanceof Error ? error.message : String(error);
  if (root) root.dataset.homeMediaScenesFailed = `${area}: ${why}`;
  throw error;
});
