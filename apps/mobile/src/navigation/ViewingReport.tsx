/**
 * Telling the Whombat what is on screen (`viewing.set`; `screenView.ts` decides what): one reporter around the app's
 * navigator, so only the Whombat whose screens are shown hears it (another Whombat on the phone switcher has no
 * navigator of its own). Screens that show a room or a thread say which conversation (`useShowsConversation`); the
 * screen in front is read from the navigation state, and the app counts only while it is in front.
 */
import { useRoute } from '@react-navigation/native';
import { useReportViewing } from '@whombat/client/react';
import { type ScreenView, sameView } from '@whombat/client/session';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { navigationRef } from './hooks';
import { createShownStore, type ShownKind, type ShownStore, screenViewOf } from './screenView';

const ShownContext = createContext<ShownStore | null>(null);

/** Around the navigation container: the screens' store, and the reporter. */
export function ViewingProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createShownStore);
  const [view, setView] = useState<ScreenView | null>(null);
  useEffect(() => {
    const read = () => {
      const route = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
      const next = screenViewOf(route, store.get, AppState.currentState === 'active');
      setView((before) => (sameView(before, next) ? before : next));
    };
    read();
    const offReady = navigationRef.addListener('ready', read);
    const offState = navigationRef.addListener('state', read);
    const offStore = store.subscribe(read);
    const app = AppState.addEventListener('change', read);
    return () => {
      offReady();
      offState();
      offStore();
      app.remove();
    };
  }, [store]);
  useReportViewing(view);
  return <ShownContext.Provider value={store}>{children}</ShownContext.Provider>;
}

/**
 * The conversation this screen shows (null while it doesn't know yet, or shows none), kept for its route until it
 * shows another or goes.
 */
export function useShowsConversation(conversationId: string | null, kind: ShownKind): void {
  const store = useContext(ShownContext);
  const { key } = useRoute();
  useEffect(() => {
    if (!store || !conversationId) return;
    store.set(key, { conversationId, kind });
    return () => store.set(key, null);
  }, [store, key, conversationId, kind]);
}
