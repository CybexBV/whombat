import { QUERY_ROOT } from '../query/keys';

/** Where `voice.get` is kept: an endpoint-shaped key, so `queryKeys.scope('voice.get')` finds it. */
export const VOICE_QUERY_KEY = [QUERY_ROOT, 'voice.get', {}, {}] as const;
