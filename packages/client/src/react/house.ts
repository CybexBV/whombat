/**
 * React hooks for Whombat House presence (`house.presence`, `house.presence.set`) and camera stills
 * (`house.image`, streamed automatically through the session's export channel).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type HouseCameraImage,
  type HousePresenceResponse,
  type HousePresenceSetBody,
  type HousePresenceSetResponse,
} from '@whombat/core';
import {
  HOUSE_PRESENCE_ALERTS_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import type { CommitResult } from '../http/types';
import { clientTree } from '../i18n/catalog';
import { HOME_AREA_WORDS } from '../i18n/messages/chatWork/home';
import { queryKeys } from '../query/keys';
import { useWhombat } from './context';
import { queryHook } from './queries';

/** Whether the box supports House presence, alerts, and camera stills (provisional minor 48). */
export function housePresenceAlertsShown(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_PRESENCE_ALERTS_MINOR);
}

/** Reads the house geofence spot, the viewer's own presence state, and People presence. */
export const useHousePresence = queryHook(api.house.presence);

/** Reads a sized, briefly cached still for one camera capability (over the export stream). */
export const useHouseCameraImage = queryHook(api.house.image);

/** Builds a data URL for a `HouseCameraImage` returned by `house.image`. */
export function houseCameraDataUrl(image: Pick<HouseCameraImage, 'contentType' | 'data'>): string {
  return `data:${image.contentType};base64,${image.data}`;
}

function unwrapCommit<T>(result: CommitResult<T>, locale?: string | null): T {
  if (result.status === 'ok') return result.data;
  throw new Error(
    result.status === 'blocked' ? result.message : clientTree(locale, HOME_AREA_WORDS).notThrough,
  );
}

/** Updates the caller's own House presence sharing, background location status, or Home / Away state. */
export function useSetHousePresence(burrow: string, locale?: string | null) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HousePresenceSetResponse, Error, HousePresenceSetBody>({
    mutationFn: async (body) =>
      unwrapCommit(await client.request(api.house['presence.set'], { params: { burrow }, body }), locale),
    onSuccess: (res) => {
      const key = queryKeys.endpoint(api.house.presence, { params: { burrow } });
      qc.setQueryData<HousePresenceResponse>(key, (prev) => (prev ? { ...prev, me: res.me } : prev));
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.presence', { burrow }) });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.overview', { burrow }) });
    },
  });
}
