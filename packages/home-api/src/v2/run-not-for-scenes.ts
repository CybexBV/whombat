/**
 * Home API 2.17: a rule run says which steps the Home box left out because a scene Bring in made may not set them
 * (`docs/decisions/home.md`).
 *
 * A scene Bring in made from Home Assistant never opens or closes a door, gate, garage door or window, a lock or a valve
 * (whombat-home's scene rules): the Home box leaves such a step out, wherever the scene runs. When a rule runs such a
 * scene, `rules.runs` lists the step as sent and refused, and from 2.17 its reason is `not_for_scenes`
 * (`RunSent.refused`), so the apps say why instead of calling it read only. The run's outcome is as before: `partly`
 * when some of it was set, `failed` when nothing was.
 *
 * An asker below 2.17 hears the same step refused as `read_only`, the nearest reason its strict reader knows
 * (`answerForMinor`). No other call changes.
 */

/** The minor of major 2 whose `rules.runs` names a step left out of a scene from Home Assistant (`not_for_scenes`). */
export const HOME_RUN_NOT_FOR_SCENES_MINOR = 17;

/** Why a run's step was refused, as an asker below 2.17 may hear it. */
export const RUN_REFUSED_BEFORE_2_17 = ['out_of_range', 'read_only', 'unreachable'] as const;
