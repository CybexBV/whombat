import { createRequire } from 'node:module';
import {
  BaseNavigationContainer,
  CommonActions,
  createNavigatorFactory,
  StackActions,
  StackRouter,
  useNavigationBuilder,
} from '@react-navigation/native';
import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import type { ReactNode } from 'react';
import { Alert } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchUnsent } from '../data/leaveUnsent';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { knownPushRefs, targetRefKey } from '../push/knownRefs';
import { usePushVisit } from '../push/usePushVisit';
import { navigationRef } from './appNavigation';
import { snapshotNavigation } from './persist';
import { PushVisitBack, usePushTaps } from './usePushTaps';

// Exercise the real stack and its beforeRemove events without loading the native view modules in Node.
vi.mock('@react-navigation/native', () =>
  createRequire(import.meta.resolve('@react-navigation/native'))('@react-navigation/core'),
);
vi.mock('./hooks', async () => ({ ...(await import('./appNavigation')), APP_ORIGINS: [] }));
vi.mock('../data/secureBoxNative', () => ({ deviceBox: () => ({ onWipe: () => () => {} }) }));
vi.mock('../managed/nativePush', () => ({ expoNativePush: { token: async () => 'phone' } }));
vi.mock('../data/role', () => ({ useIsOwner: () => false }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', currentBootstrap: () => ({ sidebar: {} }) }),
}));
vi.mock('../i18n', () => ({ useMobileT: () => ({ t: () => 'Back' }) }));

const Stack = createNavigatorFactory(function Stack({ children }: { children: ReactNode }) {
  const { render, descriptors, state } = useNavigationBuilder(StackRouter, {
    children,
    screenLayout: ({ route, children }) => (
      <>
        <PushVisitBack routeKey={route.key} />
        {children}
      </>
    ),
  });
  return render(state.routes.map(({ key }) => descriptors[key]?.render()));
})();
const Page = () => null;
const records: KnownAppliance[] = ['office', 'studio'].map((device) => ({
  device,
  peerId: device,
  orgId: 'company',
  accountId: 'viewer',
  name: device,
  enrolled: true,
  pinSource: 'add-link',
  kitPending: false,
}));
const cloud = {
  lastUsed: () => 'office',
  list: () => records,
  get: (device: string) => records.find((item) => item.device === device),
};
const joined = { ...cloud, list: () => [], get: () => undefined };
const ref = 'n'.repeat(22);
let visits: ReturnType<typeof usePushVisit>;

function Navigator({ device }: { device: string }) {
  const checkVisit = usePushTaps(true);
  return (
    <BaseNavigationContainer
      ref={navigationRef}
      initialState={{ routes: [{ name: 'Tabs' }, { name: 'Thread', params: { messageId: device } }] }}
      onStateChange={checkVisit}
    >
      <Stack.Navigator>
        <Stack.Screen name="Tabs" component={Page} />
        <Stack.Screen name="Thread" component={Page} />
        <Stack.Screen name="Approval" component={Page} />
      </Stack.Navigator>
    </BaseNavigationContainer>
  );
}

function App({ offline = false }: { offline?: boolean }) {
  visits = usePushVisit({
    cloud,
    joined,
    account: 'account',
    starting: false,
    endpoint: 'endpoint',
    inJoined: false,
    readAddress: async () => 'phone',
  });
  const device = visits.visit?.target.device ?? cloud.lastUsed();
  const connection = offline
    ? { status: 'reconnecting' }
    : { status: 'open', info: { appliance: { id: device }, account: { id: 'viewer' } } };
  const managed = {
    visit: visits.visit,
    connection,
    session: { state: () => connection },
    cacheScope: device,
  } as unknown as ManagedContextValue;
  return (
    <ManagedContext.Provider value={managed}>
      <Navigator key={device} device={device} />
    </ManagedContext.Provider>
  );
}

describe('Back from a notification with an unsent reply', () => {
  let screen: ReactTestRenderer;
  let unwatch: () => void;
  async function open(device: string) {
    knownPushRefs.set(targetRefKey(device, ref), {
      burrow: 'hq',
      link: { type: 'message', in: { type: 'chat', id: 'cnv_channel' }, messageId: 'msg_reply' },
    });
    await act(async () => {
      screen = create(<App />);
    });
    await act(async () => visits.receive({ kind: 'message', ref, from: pushFromCode('phone', device) }));
    expect(visits.visit?.phase).toBe('opened');
    expect(navigationRef.getCurrentRoute()?.params).toMatchObject({ messageId: 'msg_reply' });
    unwatch = watchUnsent({ count: () => 1, locale: () => 'en' });
    return vi.spyOn(Alert, 'alert');
  }
  afterEach(async () => {
    unwatch?.();
    await act(async () => screen?.unmount());
    knownPushRefs.clear();
    vi.restoreAllMocks();
  });

  it('keeps the target on Stay after hardware and header Back and asks again on a native pop', async () => {
    const alert = await open('studio');
    await act(async () => screen.update(<App offline />));
    const target = navigationRef.getRootState();
    const source = navigationRef.getCurrentRoute()?.key;
    expect(snapshotNavigation(target, 'hq', 0)?.state.routes).toEqual([
      { name: 'Tabs' },
      { name: 'Thread', params: { messageId: 'studio' } },
    ]);
    await act(async () => navigationRef.navigate('Approval', { number: 12 }));
    await act(async () => navigationRef.goBack());
    expect(alert).not.toHaveBeenCalled();
    // Hardware Back calls the container. A header's goBack includes the screen's key.
    for (const back of [
      () => navigationRef.goBack(),
      () => navigationRef.dispatch({ ...CommonActions.goBack(), source }),
    ]) {
      expect(navigationRef.canGoBack()).toBe(true);
      await act(async () => back());
      expect(alert).toHaveBeenCalledOnce();
      const stay = alert.mock.calls[0]?.[2]?.find((button) => button.style === 'cancel');
      expect(stay).toBeDefined();
      await act(async () => stay?.onPress?.());
      expect(visits.visit?.target.device).toBe('studio');
      expect(navigationRef.getRootState()).toEqual(target);
      alert.mockClear();
    }
    await act(async () => navigationRef.dispatch({ ...StackActions.pop(), source, target: target?.key }));
    expect(alert).toHaveBeenCalledOnce();
    expect(navigationRef.getRootState()).toEqual(target);
    await act(async () =>
      alert.mock.calls[0]?.[2]?.find((button) => button.style === 'destructive')?.onPress?.(),
    );
    expect(visits.visit).toBeNull();
    expect(navigationRef.getCurrentRoute()?.params).toEqual({ messageId: 'office' });
  });

  it('pops a notification on the selected Whombat without asking to drop its outbox', async () => {
    const alert = await open('office');
    const under = navigationRef.getRootState()?.routes.slice(0, -1);
    await act(async () => navigationRef.goBack());
    expect(alert).not.toHaveBeenCalled();
    expect(visits.visit).toBeNull();
    expect(navigationRef.getRootState()?.routes).toEqual(under);
  });

  it('also asks before another notification takes the person back to the selected Whombat', async () => {
    const alert = await open('studio');
    const target = navigationRef.getRootState();
    await act(async () => visits.receive({ kind: 'message', ref, from: pushFromCode('phone', 'office') }));
    expect(alert).toHaveBeenCalledOnce();
    expect(visits.visit?.target.device).toBe('studio');
    expect(navigationRef.getRootState()).toEqual(target);
  });
});
