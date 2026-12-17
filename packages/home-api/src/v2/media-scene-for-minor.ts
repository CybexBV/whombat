/**
 * What an asker below Home API 2.39 hears of scenes' media steps: nothing.
 *
 * Such an app reads a scene with values and media steps as the scene of its values alone, and never sees a scene of
 * media steps only (`scenes` leaves it out and counts it out of `total`). A press it makes applies the values only and
 * hears no media outcome. None of this changes what the Home box keeps or does: the Home box refuses such an asker's
 * edit of a scene with media steps (`sceneEditRefusal`), its save of a draft that has them, its press of a scene of
 * media steps only (`sceneApplyRefusal`), and its rule draft that newly applies a scene with media steps
 * (`sceneMediaDraftRefusal`), so it never stores over a step or causes one it didn't show. A draft or save answer to it
 * never holds media steps for that reason; should one, it is answered without them.
 */
import type { HomeCallName, HomeCallOutput } from './calls.js';

/** A scene row, draft or press answer without what 2.39 added (`media`): the same object when it has none. */
function withoutMedia<T>(value: T): T {
  if (typeof value !== 'object' || value === null || !('media' in value)) return value;
  const { media: _media, ...rest } = value as T & { media?: unknown };
  return rest as T;
}

/** An answer as an asker below 2.39 hears it: no scene's media step or media outcome anywhere in it. */
export function withoutSceneMedia<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  switch (call) {
    case 'scenes': {
      const list = given as HomeCallOutput<'scenes'>;
      if (!list.scenes.some((s) => s.media !== undefined)) return given;
      // A scene of media steps only would be an empty scene to it, which no older reader takes: it isn't listed.
      const scenes = list.scenes.filter((s) => s.sets.length > 0).map(withoutMedia);
      const dropped = list.scenes.length - scenes.length;
      return { ...list, scenes, total: Math.max(0, list.total - dropped) } as HomeCallOutput<N>;
    }
    case 'scenes.draft':
    case 'scenes.save':
    case 'scenes.apply':
      return withoutMedia(given);
    default:
      return given;
  }
}
