import { NavigationContext } from '@react-navigation/native';
import { createContext, type ReactNode, useContext, useLayoutEffect } from 'react';
import { BesideContext } from '../navigation/panes';
import { PageSideContext } from '../ui/screenShape';

export interface Drawer {
  content: ReactNode;
  onDismiss(): void;
  onShown(): void;
}

export const DrawerHost = createContext<(drawer: Drawer | null) => void>(() => {});

/** Draw above the tabs while keeping the Chat tab's navigation, selection and side of the fold. */
export function ChannelDrawer({
  onDismiss,
  onShown,
  children,
}: {
  onDismiss(): void;
  onShown(): void;
  children(close: () => void): ReactNode;
}) {
  const present = useContext(DrawerHost);
  const navigation = useContext(NavigationContext);
  const beside = useContext(BesideContext);
  const side = useContext(PageSideContext);
  useLayoutEffect(() => {
    present({
      onDismiss,
      onShown,
      content: (
        <NavigationContext.Provider value={navigation}>
          <BesideContext.Provider value={beside}>
            <PageSideContext.Provider value={side}>{children(onDismiss)}</PageSideContext.Provider>
          </BesideContext.Provider>
        </NavigationContext.Provider>
      ),
    });
  }, [present, onDismiss, onShown, navigation, beside, side, children]);
  useLayoutEffect(() => () => present(null), [present]);
  return null;
}
