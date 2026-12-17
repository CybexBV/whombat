/**
 * A made-up Home box whose scenes play on players and screens (Home API 2.40), for the web's tests and its visual
 * harness only: the fake world's Home box with Film night and Morning radio seeded (`seedMediaScenes`), as one person,
 * at one minor, opened standalone. Nothing here is reached by the app's own pages; fixture mode's shared Home box
 * (`app/homeBoxAppFixtures.ts`) stays as it is.
 */

import type { HomeSeen } from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import type { HomeBoxHub } from '../homeBoxApp/hub';

export interface SceneMediaFakeOptions {
  as?: FakeHomePerson;
  /** The Home API 2 minor the Home box speaks; the current one by default. */
  minor?: number;
  now?: () => Date;
  /** The language the made-up home's own names and sentences are in. */
  lang?: 'en' | 'nl';
}

const NO_WHOMBATS: readonly never[] = [];

/** The hub of one made-up Home box with media scenes, and the box itself to grant, save and count calls on. */
export function sceneMediaHub(options: SceneMediaFakeOptions = {}): HomeBoxHub & { app: FakeHomeApp } {
  const app = createFakeHomeApp({
    as: options.as ?? 'owner',
    seedMediaScenes: true,
    ...(options.minor !== undefined && { minor: options.minor }),
    ...(options.now && { now: options.now }),
    ...(options.lang && { lang: options.lang }),
  });
  const now = options.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  let cache: readonly ReturnType<FakeHomeApp['entry']>[] | null = null;
  const changed = () => {
    cache = null;
    for (const l of [...listeners]) l();
  };
  // What the name menu's home row says, kept until the session changes, as fixture mode's hub keeps it.
  const seenListeners = new Set<() => void>();
  let seen: HomeSeen | null = null;
  let lastSeen: string | null = null;
  app.connection.subscribe(() => {
    seen = null;
    changed();
    for (const l of [...seenListeners]) l();
  });
  return {
    app,
    seen(box) {
      if (box !== app.box) return null;
      if (seen) return seen;
      const st = app.connection.state();
      if (st.phase === 'open') lastSeen = now().toISOString();
      seen = { phase: st.phase, route: st.phase === 'open' ? (st.reach?.route ?? null) : null, lastSeen };
      return seen;
    },
    subscribeSeen(listener) {
      seenListeners.add(listener);
      return () => {
        seenListeners.delete(listener);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries() {
      cache ??= [app.entry()];
      return cache;
    },
    look: () => {},
    connection: (box) => (box === app.box ? app.connection : null),
    inviteDirect: async () => ({ ok: false, error: { code: 'invite', problem: 'used' } }),
    heardOwnLink: () => {},
    joinCode: async () => 'ABCD-EFGH',
    remember: changed,
    rename: () => {},
    forget: () => {},
    refresh: changed,
    open: () => {},
    openWhombat: () => {},
    // The same empty list each time: the page reads it as a store, which must stay the same between changes.
    haWhombats: () => NO_WHOMBATS,
    haLooking: () => false,
    holdWhombats: () => {},
  };
}

/**
 * The seeded scenes' ids, as the made-up Home box keeps them; `''` for one it doesn't list. Below 2.40 it lists Film
 * night without its player steps and no Morning radio, whose steps are all it has.
 */
export async function sceneMediaIds(app: FakeHomeApp): Promise<{ film: string; radio: string }> {
  const out = (await app.session.call('scenes', {})) as { scenes: { scene: string; name: string }[] };
  const id = (name: string) => out.scenes.find((s) => s.name === name)?.scene ?? '';
  return { film: id('Film night'), radio: id('Morning radio') };
}

/** Grants a seeded scene's player steps as the owner does on its review: the review read now, until revoked. */
export async function grantSceneMedia(app: FakeHomeApp, scene: string): Promise<void> {
  const review = (await app.session.call('media.review', { subject: { scene } } as never)) as {
    status: string;
    review?: string;
  };
  if (review.status !== 'review') throw new Error(`no review for ${scene}: ${review.status}`);
  await app.session.call('media.grant', { subject: { scene }, reviewed: review.review, days: null } as never);
}

/** The seeded scenes this Home box lists, Film night first. */
async function listedSceneMedia(app: FakeHomeApp): Promise<string[]> {
  const { film, radio } = await sceneMediaIds(app);
  return [film, radio].filter((scene) => scene !== '');
}

/** Puts the seeded scenes this Home box lists among this person's favourites, first. */
export async function favouriteSceneMedia(app: FakeHomeApp): Promise<void> {
  const scenes = await listedSceneMedia(app);
  await app.session.call('favourites.set', {
    items: scenes.map((scene) => ({ kind: 'scene' as const, scene })),
  });
}

/** A personal dashboard with one page of the buttons of the seeded scenes this Home box lists; its id. */
export async function dashboardSceneMedia(app: FakeHomeApp): Promise<string> {
  const scenes = await listedSceneMedia(app);
  const out = (await app.session.call('dashboards.save', {
    dashboard: {
      name: 'Evenings',
      shared: false,
      pages: [
        {
          key: 'main',
          title: 'Evenings',
          icon: 'sofa',
          accent: 'violet',
          room: null,
          bar: true,
          sections: [{ kind: 'scenes', title: 'Quick', scenes }],
        },
      ],
    },
  } as never)) as { id: string };
  return out.id;
}

/**
 * Changes a scene's player steps on the Home box as another person's editor would: its first two steps swap places.
 * The Home box then tells the app its scenes changed, and the steps' digest is another.
 */
export async function reorderSceneMedia(app: FakeHomeApp, scene: string): Promise<void> {
  const out = (await app.session.call('scenes', { limit: 100 })) as {
    scenes: {
      scene: string;
      name: string;
      room: string | null;
      sets: unknown[];
      media?: { steps: unknown[] };
    }[];
  };
  const row = out.scenes.find((s) => s.scene === scene);
  const steps = row?.media?.steps ?? [];
  if (!row || steps.length < 2) throw new Error(`no steps to move in ${scene}`);
  const [first, second, ...rest] = steps;
  const draft = (await app.session.call('scenes.draft', {
    scene,
    name: row.name,
    room: row.room,
    sets: row.sets,
    media: [second, first, ...rest],
  } as never)) as { draft: string; review?: string };
  await app.session.call('scenes.save', { draft: draft.draft } as never);
}
