import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { noteHomeChannel } from '../managed/appChannel';
import { IS_HOME } from '../product';
import type { HomeBoxHere } from './here';

/** Observe the same settings that a successful channel change updates. Members never ask for them. */
export function HomeAppChannel({ here }: { here: Pick<HomeBoxHere, 'box' | 'api' | 'state' | 'powers'> }) {
  const { box, api } = here;
  const read = IS_HOME && Platform.OS === 'android' && here.state.phase === 'open' && here.powers.setUp;
  const channel = useHomeBoxSettings(api, read).data?.updates.channel;
  useEffect(() => {
    if (read && channel) noteHomeChannel(box, channel);
  }, [box, read, channel]);
  return null;
}
