/**
 * Home's routes (docs/decisions/home.md): Rooms, a tab, Bring in, Set up Compare, a room's page and a device's page.
 * Everyone on the Whombat sees Home while a Home box is paired; the screen says so when none is. The screen itself
 * loads lazily (`HomeSectionScreen`), so this file only names its types.
 */

import { type AnyRoute, createRoute, useSearch } from '@tanstack/react-router';
import { HomeSectionScreen, withScreens } from '../../app/routing/lazyScreens';
import { useSearchUpdate } from '../../app/routing/navigation';
import { useOpenBurrow } from '../../app/routing/openBurrow';
import type { HomeSearch, HomeView } from './homeParts';
import { guardHomeTab, homeTabOf, validateHomeSearch } from './search';

function HomePage({ view }: { view: HomeView }) {
  const burrow = useOpenBurrow();
  const search = useSearch({ strict: false }) as HomeSearch;
  const updateSearch = useSearchUpdate();
  return (
    <HomeSectionScreen
      burrow={burrow}
      view={view}
      devicesSearch={search}
      onDevicesSearch={(next) =>
        updateSearch(
          (prev) => ({
            ...prev,
            maker: next.maker,
            differs: next.differs ? true : undefined,
            find: next.find,
          }),
          { replace: true },
        )
      }
      compareDay={search.day}
      onCompareDay={(day) => updateSearch((prev) => ({ ...prev, day }))}
    />
  );
}

/** Home's routes under the open Whombat's (`burrowRoute`). */
export function homeRoutes<P extends AnyRoute>(parent: () => P) {
  const home = createRoute({
    getParentRoute: parent,
    path: 'home',
    component: withScreens([HomeSectionScreen], function HomeRoute() {
      return <HomePage view={{ kind: 'tab', tab: 'rooms' }} />;
    }),
  });

  // Static paths win over `home/$tab`, so `bring-in` is never taken for a tab.
  const bringIn = createRoute({
    getParentRoute: parent,
    path: 'home/bring-in',
    component: withScreens([HomeSectionScreen], function HomeBringInRoute() {
      return <HomePage view={{ kind: 'bringIn' }} />;
    }),
  });

  const compareSetup = createRoute({
    getParentRoute: parent,
    path: 'home/compare/setup',
    component: withScreens([HomeSectionScreen], function HomeCompareSetupRoute() {
      return <HomePage view={{ kind: 'compareSetup' }} />;
    }),
  });

  const tab = createRoute({
    getParentRoute: parent,
    path: 'home/$tab',
    validateSearch: validateHomeSearch,
    beforeLoad: ({ params }) => guardHomeTab((params as { tab: string }).tab),
    component: withScreens([HomeSectionScreen], function HomeTabRoute() {
      const { tab: name } = tab.useParams() as { tab: string };
      return <HomePage view={{ kind: 'tab', tab: homeTabOf(name) }} />;
    }),
  });

  const room = createRoute({
    getParentRoute: parent,
    path: 'home/rooms/$room',
    component: withScreens([HomeSectionScreen], function HomeRoomRoute() {
      const { room: id } = room.useParams() as { room: string };
      return <HomePage key={id} view={{ kind: 'room', room: id }} />;
    }),
  });

  const device = createRoute({
    getParentRoute: parent,
    path: 'home/devices/$device',
    component: withScreens([HomeSectionScreen], function HomeDeviceRoute() {
      const { device: id } = device.useParams() as { device: string };
      return <HomePage key={id} view={{ kind: 'device', device: id }} />;
    }),
  });

  return [home, bringIn, compareSetup, tab, room, device] as const;
}
