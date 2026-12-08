/**
 * Screens of widgets over the session (3.6; Whombat docs/decisions/desk-display.md DK-126…DK-149).
 *
 * The person's, on the `app` channel behind feature `desk` (Settings → Screens and the editor):
 * - `desk.screens` → `DeskScreensList`: every screen, the box's own first.
 * - `desk.screens.update {inApp}` → `DeskScreensList` (minor `SCREENS_IN_APP_MINOR`): *Screens in the app*, the
 *   Whombat's one switch for the apps' Screens page; off until someone turns it on.
 * - `desk.screen.get {screen}` → `DeskScreenDetail`: one with its layout and choices.
 * - `desk.screen.update {screen, name?, popups?, doorbell?, layout?, show?}` → `DeskScreenDetail`: any of them; a
 *   layout whole (`deskLayoutProblem` must find nothing: `bad_layout`), `show` as `desk.update`'s (`applyDeskShowPatch`).
 *   The box's own screen keeps its name (the Whombat's). A layout from an app below `SCREEN_TIMES_MINOR` keeps each
 *   page's stored times (`DeskPage.show`), which that app can't read.
 * - `desk.screen.addPage {screen, name, widgets, show?, replace?}` → `DeskScreenAddPageOutput` (minor
 *   `SCREEN_TIMES_MINOR`; the assistant's “make me a page”, desk-display.md): a new page with these widgets in
 *   this order, each at its asked size within its limits, at the first free place on the screen's shape; what doesn't
 *   fit is left out and named. A seventh page is refused unless it replaces one (`replace`, a page id).
 * - `desk.screen.views {screen, widgets, scenario?}` → `DeskScreenViews`: the views of any widgets as that screen would
 *   draw them now (the editor's live preview, a draft's widgets included), with the calm glance and what needs the
 *   person; `scenario` as Settings' preview (`deskPreviewInput`). Unlocked, as the person at the screen sees it.
 * - `desk.screen.try {screen, layout}` → `{until}`: that screen shows the draft for `DESK_TRY_S`, then its own again.
 * - `desk.screen.add {code, name, popups, start}` (secret) → `DeskScreenDetail`: the device showing these six letters
 *   becomes a screen (DK-146); `copy` starts it with the box's layout, `empty` with one empty page.
 * - `desk.screen.remove {screen}` → `{ok}`: a device's screen ends at once (its endpoint is revoked); a monitor's forgets
 *   its layout. The box's own can't be removed.
 * - `desk.widgets {screen, thing?}` → `DeskCatalog`: *Add a widget* — Whombat's own, the servers, the things with
 *   their widgets; with `thing`, that thing's widgets only (its page read now).
 *
 * A device becoming a screen, on the `enroll` channel (unenrolled, rate- and size-bounded):
 * - `enroll.display.request {endpoint}` (ephemeral) → `{requestId, code, expiresAt}`: the six letters it shows.
 * - `enroll.display.status {requestId}` → `{state, enrolled?, screen?}`: `added` once the person typed the letters; the
 *   endpoint is then a screen's. Reconnect to get the `screen` channel.
 *
 * A screen elsewhere, on the `screen` channel (only a screen's endpoint; nothing else is open to it):
 * - `screen.state {size, known?}` → `ScreenState`, or `{same, etag}` when nothing changed since `known`. Its size keeps
 *   Settings' picture of it right; `timeZone` is the person's, for the clock and the pages by time of day.
 * - `screen.unlock {pin}` (secret) → `ScreenLock`; `screen.lock` → `ScreenLock`. Unlocked it shows what *A summary*
 *   hides; it never answers questions or takes a look's step (on the phone or the box's own screen).
 * - `screen.image {thing, ref}` → `ScreenImage`: a picture one of its views names.
 * - `screen.control {device, control, value, request}` → `ScreenControlOutput`: sends a Home box control as this
 *   screen (real screen id, name, lock state and the Home widgets its dashboard shows). Doors and gates need unlocking.
 * - `screen.scene {scene, request}` → `ScreenSceneOutput`: applies a room's scene pressed on its Scenes widget as this
 *   screen, the same way (Home API 2.1's `scenes.apply`); the Home box applies only the scenes of a room whose Room
 *   widget the screen shows, locked or not.
 *
 * Every change answers `desk.changed` (topic `me`), as the other `desk.*` ops.
 */
import {
  DESK_GRID_MAX,
  DESK_PAGE_WIDGETS_MAX,
  DESK_SCREEN_VIEWS_MAX,
  DeskAttention,
  DeskCalm,
  DeskDoorbell,
  DeskGrid,
  DeskLayout,
  DeskLockedView,
  DeskPage,
  DeskPageId,
  DeskPageShow,
  DeskPopups,
  DeskPreviewScenario,
  DeskScreenCode,
  DeskScreenId,
  DeskScreenSize,
  DeskShowPatch,
  DeskWidgetOpts,
  DeskWidgetRef,
  DeskWidgetSpec,
  DeskWidgetType,
  DeskWidgetView,
  displayLine,
  Timestamp,
} from '@whombat/core/domain';
import { z } from 'zod';
import { EnrolledOutput, NewEndpoint, PairingId } from './enrollment.js';
import {
  HomeErrorShape,
  HomeId,
  HomeReadingShape,
  HomeRequestId,
  HomeStateWordShape,
  HomeTimestamp,
  HomeValueId,
  HomeValueWordShape,
} from './home-box.js';

const Name = displayLine(40);

export const DeskScreensInput = z.strictObject({});
export const DeskScreensUpdateInput = z.strictObject({ inApp: z.boolean() });
export type DeskScreensUpdateInput = z.infer<typeof DeskScreensUpdateInput>;
export const DeskScreenGetInput = z.strictObject({ screen: DeskScreenId });
export const DeskScreenUpdateInput = z.strictObject({
  screen: DeskScreenId,
  name: Name.optional(),
  popups: DeskPopups.optional(),
  doorbell: DeskDoorbell.optional(),
  layout: DeskLayout.optional(),
  show: DeskShowPatch.optional(),
});
export type DeskScreenUpdateInput = z.infer<typeof DeskScreenUpdateInput>;

/** A widget the assistant asks for on a new page: what it is and shows, and the size it would like (cells). */
export const DeskScreenPageWidget = z.strictObject({
  type: DeskWidgetType,
  ref: DeskWidgetRef.optional(),
  opts: DeskWidgetOpts.optional(),
  w: z.number().int().min(1).max(DESK_GRID_MAX).optional(),
  h: z.number().int().min(1).max(DESK_GRID_MAX).optional(),
});
export type DeskScreenPageWidget = z.infer<typeof DeskScreenPageWidget>;

export const DeskScreenAddPageInput = z.strictObject({
  screen: DeskScreenId,
  name: displayLine(24),
  widgets: z.array(DeskScreenPageWidget).min(1).max(DESK_PAGE_WIDGETS_MAX),
  show: DeskPageShow.optional(),
  /** The page it takes the place of (its id): the only way to a seventh. */
  replace: DeskPageId.optional(),
});
export type DeskScreenAddPageInput = z.infer<typeof DeskScreenAddPageInput>;

/** Why an asked widget isn't on the page: no room left, or not one this Whombat can show. */
export const DESK_PAGE_LEFT_WHY = ['no_room', 'unknown'] as const;
/** The page as made, and the widgets left out (in the order asked), each with its name where known. */
export const DeskScreenAddPageOutput = z.object({
  screen: DeskScreenId,
  page: DeskPage,
  left: z
    .array(
      z.object({
        type: DeskWidgetType,
        ref: DeskWidgetRef.optional(),
        name: displayLine(60).optional(),
        why: z.enum(DESK_PAGE_LEFT_WHY),
      }),
    )
    .max(DESK_PAGE_WIDGETS_MAX),
});
export type DeskScreenAddPageOutput = z.infer<typeof DeskScreenAddPageOutput>;

export const DeskScreenViewsInput = z.strictObject({
  screen: DeskScreenId,
  widgets: z.array(DeskWidgetSpec).max(DESK_SCREEN_VIEWS_MAX),
  scenario: DeskPreviewScenario.optional(),
});
export type DeskScreenViewsInput = z.infer<typeof DeskScreenViewsInput>;
/** The editor's live preview: the top bar's name, the calm glance, the views asked for, what needs the person. */
export const DeskScreenViews = z.object({
  name: Name,
  calm: DeskCalm,
  views: z.array(DeskWidgetView).max(DESK_SCREEN_VIEWS_MAX),
  attention: DeskAttention,
});
export type DeskScreenViews = z.infer<typeof DeskScreenViews>;

export const DeskScreenTryInput = z.strictObject({ screen: DeskScreenId, layout: DeskLayout });
export const DeskScreenTryOutput = z.object({ until: Timestamp });

export const DESK_SCREEN_STARTS = ['copy', 'empty'] as const;
export const DeskScreenAddInput = z.strictObject({
  code: DeskScreenCode,
  name: Name,
  popups: DeskPopups,
  start: z.enum(DESK_SCREEN_STARTS),
});
export type DeskScreenAddInput = z.infer<typeof DeskScreenAddInput>;
export const DeskScreenRemoveInput = z.strictObject({ screen: DeskScreenId });

export const DeskWidgetsInput = z.strictObject({ screen: DeskScreenId, thing: DeskWidgetRef.optional() });

/* A device becoming a screen ------------------------------------------------------------------------------------- */

export const EnrollDisplayRequestInput = z.strictObject({ endpoint: NewEndpoint });
export const EnrollDisplayRequestOutput = z.object({
  requestId: PairingId,
  code: DeskScreenCode,
  expiresAt: Timestamp,
});
export const EnrollDisplayStatusInput = z.strictObject({ requestId: PairingId });
export const EnrollDisplayStatusOutput = z.object({
  state: z.enum(['waiting', 'added', 'expired']),
  /** When added: the account this endpoint is bound to, as a screen's. Reconnect to get the `screen` channel. */
  enrolled: EnrolledOutput.optional(),
  screen: z
    .object({
      id: DeskScreenId,
      name: Name,
      /** What this display was added as: a desk screen. Absent on older boxes (`desk`). */
      kind: z.enum(['desk']).optional(),
    })
    .optional(),
});

/* A screen elsewhere --------------------------------------------------------------------------------------------- */

export const ScreenStateInput = z.strictObject({
  size: DeskScreenSize,
  /** The `etag` of the state it has: nothing changed, `{same: true}`. */
  known: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
});

/**
 * A screen's lock (DK-138): `locked` shows what `view` lets show, `unlocked` (with the PIN, until `until` unless
 * touched) shows everything, `backoff` after too many wrong PINs until `retryAt`. `hasPin` false: the person chose no
 * PIN, so it can't be unlocked here.
 */
export const ScreenLock = z.object({
  state: z.enum(['locked', 'unlocked', 'backoff']),
  view: DeskLockedView,
  hasPin: z.boolean(),
  until: Timestamp.optional(),
  retryAt: Timestamp.optional(),
  triesLeft: z.number().int().min(0).max(5).optional(),
});
export type ScreenLock = z.infer<typeof ScreenLock>;

/**
 * What a screen elsewhere draws: its own name and pop-ups, the Whombat's name for the top bar, its lock, the calm glance
 * and its grid (both null while the lock shows *Only the time*).
 */
export const ScreenState = z.object({
  etag: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  now: Timestamp,
  screen: z.object({ id: DeskScreenId, name: Name, popups: DeskPopups }),
  whombat: Name,
  /** The assistant's name, for Whombat's own widgets' words (“Dusty’s work”); absent: “Your assistant”. */
  assistant: Name.optional(),
  /** The person's time zone (IANA), for the clock and the pages by time of day; absent: the device's own. */
  timeZone: z.string().min(1).max(64).optional(),
  lock: ScreenLock,
  calm: DeskCalm.nullable(),
  grid: DeskGrid.nullable(),
});
export type ScreenState = z.infer<typeof ScreenState>;
export const ScreenStateOutput = z.union([
  ScreenState,
  z.object({ same: z.literal(true), etag: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
]);
export type ScreenStateOutput = z.infer<typeof ScreenStateOutput>;

export const ScreenUnlockInput = z.strictObject({ pin: z.string().regex(/^[0-9]{4,6}$/) });
export const ScreenLockInput = z.strictObject({});

export const ScreenImageInput = z.strictObject({
  thing: DeskWidgetRef,
  ref: z
    .string()
    .min(16)
    .max(600)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
/** A picture, base64; pictures are 480 px on their longest side at most, so this stays small. */
export const ScreenImage = z.object({
  type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  data: z
    .string()
    .max(4_500_000)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});
export type ScreenImage = z.infer<typeof ScreenImage>;

/**
 * A screen's Home box control (`screen.control`): strict input carrying the device id, the value's control word, the
 * wanted value and the tap's request id. Whombat supplies the screen's own id, name, lock state and shown Home widgets.
 */
export const ScreenControlInput = z.strictObject({
  device: HomeId,
  control: HomeValueWordShape,
  value: z.union([z.boolean(), z.number().finite(), HomeStateWordShape]),
  request: HomeRequestId,
});
export type ScreenControlInput = z.infer<typeof ScreenControlInput>;

/** What the Home box answered for `screen.control`: confirmed / on its way, or a structured Home error. */
export const ScreenControlOutput = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    request: HomeRequestId,
    value: HomeValueId,
    outcome: z.enum(['confirmed', 'on_its_way']),
    reading: HomeReadingShape.nullable(),
    at: HomeTimestamp,
    again: z.boolean(),
  }),
  z.object({
    ok: z.literal(false),
    error: HomeErrorShape,
  }),
]);
export type ScreenControlOutput = z.infer<typeof ScreenControlOutput>;

/** A scene pressed on a screen (`screen.scene`): the Home box's scene id and the press's request id. */
export const ScreenSceneInput = z.strictObject({
  scene: z.string().regex(/^hs_[a-z2-7]{16}$/),
  request: HomeRequestId,
});
export type ScreenSceneInput = z.infer<typeof ScreenSceneInput>;

/**
 * What the Home box answered for `screen.scene`: everything set, some of it on its way, or partly set, with what each
 * value did; or a structured Home error (`paused` while an owner paused control).
 */
export const ScreenSceneOutput = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    scene: ScreenSceneInput.shape.scene,
    request: HomeRequestId,
    outcome: z.enum(['confirmed', 'on_its_way', 'partly']),
    values: z
      .array(
        z.object({
          value: HomeValueId,
          outcome: z.enum(['confirmed', 'on_its_way', 'not_confirmed', 'refused']),
          reading: HomeReadingShape.nullable(),
        }),
      )
      .min(1)
      .max(32),
    at: HomeTimestamp,
    again: z.boolean(),
  }),
  z.object({
    ok: z.literal(false),
    error: HomeErrorShape,
  }),
]);
export type ScreenSceneOutput = z.infer<typeof ScreenSceneOutput>;
