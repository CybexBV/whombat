/**
 * Whether Home is a place in the sidebar (docs/decisions/home.md): for everyone on a Whombat that speaks Whombat Home,
 * while a Home box is paired. The status is the Home request's `box.status`, kept current by the pairing messages, so
 * the row comes the moment a Home box is paired and goes the moment it is unpaired.
 */
import { homeBoxSpoken, homePlaceShown } from '@whombat/client/home-box/api';
import { useHomeBoxStatus } from '@whombat/client/home-box/react';
import { useSessionProtocol } from '@whombat/client/react';
import { useAppServices } from '../../app/providers';

export function useHomePlace(): boolean {
  const { homeBox } = useAppServices();
  const protocol = useSessionProtocol();
  const status = useHomeBoxStatus(homeBox, homeBoxSpoken(protocol));
  return homePlaceShown({ protocol, status: status.data });
}
