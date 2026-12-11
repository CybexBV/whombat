import type { ReleaseCompatibility } from '../managed/release-compatibility';

/**
 * The first schema of a release that knows members: the release before it takes every device enrolled on the box for
 * the owner's, so a member would be let in as the owner.
 */
export const MEMBERS_SCHEMA = '0051_members_channels';

/**
 * The first schema of a release that knows who sees which channel: the release before it shows every channel to
 * everyone, so a channel for only some people would be open to all on the way back.
 */
export const CHANNEL_ACCESS_SCHEMA = '0055_channel_access';

/**
 * Whether people may be invited and join (and channels may be made): only while the release the box would go back to
 * after a failed update knows members (`MEMBERS_SCHEMA`), so no member ever exists on a database a release that would
 * let them in as the owner may run on again.
 */
export function membersReady(releases: ReleaseCompatibility): Promise<boolean> {
  return releases.schemaReady(MEMBERS_SCHEMA);
}

/**
 * Whether a channel may be for only some people (made or changed to that, who sees it set, an invitation naming such a
 * channel): only while the release the box would go back to knows who sees which channel (`CHANNEL_ACCESS_SCHEMA`), as
 * that release shows every channel to everyone.
 */
export function channelAccessReady(releases: ReleaseCompatibility): Promise<boolean> {
  return releases.schemaReady(CHANNEL_ACCESS_SCHEMA);
}
