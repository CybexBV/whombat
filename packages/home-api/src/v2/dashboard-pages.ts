/**
 * Home API 2.15: a dashboard answered one page at a time (Whombat home.md HOM-267).
 *
 * 2.14's `dashboard` resolves every page at once, so a whole dashboard had to fit one message, and a whole house's
 * didn't. From 2.15 `dashboard` takes the page to open (`{id, page}`; the first without one) and answers the whole
 * dashboard as it is kept (every page and section, unresolved) with the values, rooms, lights and scenes of that one
 * page. The limits move with it: what one page resolves is capped (below), and the dashboard's pages together are
 * capped by size, so its structure and its largest page's answer fit in one message together.
 *
 * A dashboard within 2.14's whole-dashboard limits (`dashboardFitsWhole`) stays valid as it was, whatever its pages
 * hold, and is the only kind an asker below 2.15 opens: for a larger one it hears `too_big`, its list shows at most
 * 32 pages, its saves keep within 2.14's limits, and a dashboard the AI move suggests past them isn't shown to it.
 * From 2.16 a page holds more lights, each answered with its level on its row (`dashboard-lights.ts`).
 */

/** The minor of major 2 that answers a dashboard one page at a time. */
export const HOME_DASHBOARD_PAGES_MINOR = 15;

/*
 * What one page's answer resolves. The values, lights, rooms and scenes it names are checked on every save of a
 * dashboard past 2.14's whole-dashboard limits; the lights of the rooms it shows are listed after those it names, on
 * first, up to the cap.
 */

/** The most items one page's sections hold together, counted as `dashboardRefs` counts them. */
export const DASHBOARD_PAGE_ITEMS_MAX = 128;
/**
 * The most values one page's answer resolves. From 2.16 those it names outside its `lights` sections, each once; below
 * 2.16 each value it names once, and beside a light's switch or level the other.
 */
export const DASHBOARD_PAGE_VALUES_MAX = 64;
/** The most rooms one page names: its own, its tiles', and those of the pages it opens. */
export const DASHBOARD_PAGE_ROOMS_MAX = 24;
/** The most scenes one page names. */
export const DASHBOARD_PAGE_SCENES_MAX = 24;
/**
 * The most lights one page's `lights` sections name together, and the most its answer lists: from 2.16 those its
 * sections name, then others, on first (`dashboard-lights.ts`). Below 2.16, 48 (`DASHBOARD_PAGE_LIGHTS_MAX_2_15`).
 */
export const DASHBOARD_PAGE_LIGHTS_MAX = 96;

/**
 * The most bytes a dashboard's pages take together, as UTF-8 JSON (`homeJsonBytes`). With it, the whole structure and
 * the largest answer a page within 2.15's limits resolves fit in one message, with ids and names longer than most;
 * past those limits the Home box checks each page's answer on every save (`dashboard-lights.ts`).
 */
export const DASHBOARD_PAGES_MAX_BYTES = 25_000;
