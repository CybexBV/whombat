/** The Servers place's own pages, each with the list beside it on a wide window. */
import {
  ExposureScreen,
  InfrastructureScreen,
  SecurityScreen,
  withScreens,
} from '../../app/routing/lazyScreens';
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

export const infrastructurePage = {
  path: 'infrastructure',
  component: withScreens([InfrastructureScreen], function InfrastructureRoute() {
    const burrow = useOpenBurrow();
    return <InfrastructureScreen burrow={burrow} />;
  }),
} as const;
