/**
 * Home API 2.16: a dashboard page for a whole house's lights, with an “All off” chip (Whombat home.md HOM-269).
 *
 * More lights on a page. Below 2.16 a `lights` section named at most 48 lights, and `dashboard` answered each light it
 * named as two values, its switch and its level, so a page held at most 64 values together and 32 lights that dim.
 * From 2.16 a page's `lights` sections name up to `DASHBOARD_PAGE_LIGHTS_MAX` lights together, and `dashboard` answers
 * each of them once, as a row of `lights` that carries what draws and controls it: whether it is switched here
 * (`control`) and its level (`level`). The answer's `values` hold only what the page names outside its `lights`
 * sections, each once (and a blind's Stop). After the lights its sections name, `lights` lists the lights of the rooms
 * the page shows, of the floors its chips name and, with `all_lights`, of the whole home, those on first, while the
 * answer still fits one message, up to `DASHBOARD_PAGE_LIGHTS_MAX` in all.
 *
 * A page within 2.15's limits fits one message at every limit at once, as it did. With 96 lights a page no longer can
 * at every limit at once (64 values with names as long as a large home's, 64 lights and 24 rooms beside the largest
 * structure come to about 62 KB), so the Home box checks on every save that each page's answer fits one message beside
 * the dashboard's structure, as it does since 2.15, and refuses one that doesn't (`too_big`). A page of 96 lights with
 * its rooms and scenes at their limits fits beside the largest structure.
 *
 * The “All off” chip (`lights_off`) stands for the lights of one place: the whole home, or the floor or the room it
 * names. The apps show it while any light there is on; a tap asks first, saying how many are on, then calls
 * `lights.off` for that place (`dashboardLightsOffWhere`). The answer has what it needs: a room's lights now in
 * `rooms`, a floor's in `floors`, the whole home's in the overview's lights tile, and the place's lights among
 * `lights` so a live change moves the count.
 *
 * An asker below 2.16 hears a dashboard as 2.15 said it. It never hears an “All off” chip (a chips section left
 * without one drops out), a row's `control` or `level`, `floors`, or a missing floor. It opens a dashboard only while
 * that keeps within 2.15's rules once its chips are left out (`dashboardFitsBefore216`), resolved as 2.15 resolved it,
 * each light's other half as a value and at most 48 lights listed; a larger one is `too_big` to it. It saves within
 * 2.15's rules, Bring in for it stays within them (listing the rest as `too_many`), and replacing a dashboard that
 * holds what 2.15 can't say (an “All off” chip, more lights) answers `unsupported_version`, so its app says to update
 * instead of saving the dashboard without what it never saw. It sees no suggestion of the AI move past those rules or
 * with an “All off” chip.
 */
import { z } from 'zod';
import { FloorId, Percent, RoomId, ValueId } from '../common.js';

/** The minor of major 2 that brings more lights on a page, each with its level on its row, and the “All off” chip. */
export const HOME_DASHBOARD_LIGHTS_MINOR = 16;

/**
 * 2.15's limit on lights: the most a `lights` section names, and the most lights one page's answer lists, to an asker
 * below 2.16.
 */
export const DASHBOARD_PAGE_LIGHTS_MAX_2_15 = 48;

/** The most floors one page's “All off” chips name. */
export const DASHBOARD_PAGE_FLOORS_MAX = 8;

/** The most rooms a floor of a page's answer lists (`DashboardFloor.rooms`), as many as a floor of Home has. */
export const DASHBOARD_FLOOR_ROOMS_MAX = 64;

/** Where an “All off” chip switches the lights off: a floor or a room; without one, the whole home. */
export const DashboardLightsPlace = z.union([
  z.strictObject({ floor: FloorId }),
  z.strictObject({ room: RoomId }),
]);
export type DashboardLightsPlace = z.infer<typeof DashboardLightsPlace>;

/** From 2.16, a light's level on its row: the value that sets it, its brightness now, and whether it is set here. */
export const DashboardLightLevel = z.object({
  value: ValueId,
  /** Its brightness now, 0 to 100; null when it hasn't said. The apps keep it current from `values`. */
  percent: Percent.nullable(),
  /** False: the level is only read here, so the light isn't dimmed from the dashboard. */
  control: z.boolean(),
});
export type DashboardLightLevel = z.infer<typeof DashboardLightLevel>;
