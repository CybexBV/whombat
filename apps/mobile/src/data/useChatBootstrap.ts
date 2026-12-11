import { useBootstrapSelect } from '@whombat/client/react';
import type { Bootstrap } from '@whombat/core';

const NO_PRINCIPALS: Bootstrap['principals'] = [];
const NO_BRANCH_ROOMS: Bootstrap['sidebar']['branchRooms'] = [];
const principalsOf = (b: Bootstrap) => b.principals;
const branchRoomsOf = (b: Bootstrap) => b.sidebar.branchRooms;

/**
 * The two parts of the bootstrap an open chat reads (who can be mentioned, the pull requests' rooms): it draws again
 * when those change, not when a message or a read mark arrives in another conversation.
 */
export function useChatBootstrap(slug: string) {
  return {
    principals: useBootstrapSelect(slug, principalsOf) ?? NO_PRINCIPALS,
    branchRooms: useBootstrapSelect(slug, branchRoomsOf) ?? NO_BRANCH_ROOMS,
  };
}
