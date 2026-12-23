/**
 * The Servers place's own pages as the router takes them (`app/router.tsx`): Open to the internet (Whombat
 * internet-exposure.md) and Security (security-watch.md), each with the list beside it on a wide window.
 */
import { ExposureScreen, SecurityScreen, withScreens } from '../../app/routing/lazyScreens';
import { useOpenBurrow } from '../../app/routing/openBurrow';

export const internetPage = {
  path: 'internet',
  component: withScreens([ExposureScreen], function InternetRoute() {
    const burrow = useOpenBurrow();
    return <ExposureScreen burrow={burrow} />;
  }),
} as const;

export const securityPage = {
  path: 'security',
  component: withScreens([SecurityScreen], function SecurityRoute() {
    const burrow = useOpenBurrow();
    return <SecurityScreen burrow={burrow} />;
  }),
} as const;
