import { StackActions, useIsFocused, useRoute } from '@react-navigation/native';
import { useEffect } from 'react';
import { notePhoneLastBox } from '../managed/lastBox';
import { useAppNavigation } from '../navigation/appNavigation';
import type { HomeDevice } from './device';
import { homePlace } from './places';
import { loadHomePlace, saveHomePlace } from './startCache';

export function HomePlace({
  box,
  device,
  person,
}: {
  box: string;
  device: HomeDevice;
  person: string | null;
}) {
  const navigation = useAppNavigation();
  const route = useRoute();
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused || device.demo) return;
    const safe = homePlace(box, route);
    if (!safe) return;
    notePhoneLastBox({ kind: 'home', box });
    if (!person) return;
    const membership = device.own.list().find((record) => record.box === box);
    if (!membership) return;
    let live = true;
    const current = () =>
      live &&
      navigation.isFocused() &&
      device.own.list().some((record) => record.box === box && record.joined === membership.joined);
    const apply = async () => {
      const endpoint = await device.identity.get();
      if (!current()) return;
      const viewer = JSON.stringify([endpoint.peerId, membership.joined, person]);
      const start = route.params as { resume?: boolean; page?: string; tab?: string } | undefined;
      // Only a switch or a cold start asks to resume. A link or a tab chosen in the meantime already has a target.
      if (route.name === 'HomeBox' && start?.resume && !start.tab && !start.page) {
        const previous = await loadHomePlace(box, viewer);
        if (!current()) return;
        navigation.setParams({ resume: false } as never);
        if (previous?.name === 'HomeBox') navigation.setParams(previous.params as never);
        else if (previous) navigation.dispatch(StackActions.push(previous.name, previous.params));
      } else {
        await saveHomePlace(box, viewer, safe);
      }
    };
    void apply().catch(() => {});
    return () => {
      live = false;
    };
  }, [box, device, person, focused, route, navigation]);
  return null;
}
