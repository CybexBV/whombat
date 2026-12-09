/**
 * What Settings → People offers about channels (Whombat members-channels.md): the owner and admins make, change,
 * archive and bring back channels; only the owner deletes an archived one for good, and only on a Whombat that knows
 * how (`useChannelDelete`). A member gets none of it. Pure, so its rules are unit-tested.
 */
export type PeopleViewer = 'owner' | 'admin' | 'member';

export interface ChannelsOffer {
  /** The Channels and Archived sections, each channel's settings, New channel and Bring back. */
  manages: boolean;
  /** Delete… on an archived channel. */
  deletes: boolean;
}

export function channelsOffer(viewer: PeopleViewer, boxDeletes: boolean): ChannelsOffer {
  return { manages: viewer !== 'member', deletes: viewer === 'owner' && boxDeletes };
}
