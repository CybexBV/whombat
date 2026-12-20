/** Only this stack entry may consume this tap, even if other pages for the same home are still mounted. */
import { StackActions, useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { type HomeApiVersion, type HomeAppApi, resolveHomePushTap } from '@whombat/client/home-box-app';
import { seedHomeAlert } from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import type { RootStackParamList } from '../navigation/routes';
import { useAppActive } from '../push/active';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { HomeConnectionLine } from './ConnectionLine';
import { type HomeDevice, useHomeDevice } from './device';
import type { HeldHomeBox } from './held';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { canOpenHomeTap, type HomePhoneTap, homePushRoute } from './notify';
import { HomeBoxScope } from './scope';

export function HomeNotificationScreen({
  route,
}: NativeStackScreenProps<RootStackParamList, 'HomeNotification'>) {
  return (
    <HomeBoxScope box={route.params.box}>
      <HomeNotification tap={route.params} />
    </HomeBoxScope>
  );
}

function HomeNotification({ tap }: { tap: HomePhoneTap }) {
  const here = useHomeBoxScope();
  const device = useHomeDevice();
  return here && device ? <Opening here={here} device={device} tap={tap} /> : null;
}

function Opening({ here, device, tap }: { here: HomeBoxHere; device: HomeDevice; tap: HomePhoneTap }) {
  const { t } = useMobileT();
  const queryClient = useQueryClient();
  useHomePhoneTaps(
    { box: here.box, connection: here.connection, queryClient },
    here.app,
    here.state.phase === 'open' ? here.state : null,
    tap,
    device,
  );
  return (
    <SettingsPage title={here.name} back={t('managed.back')}>
      <HomeConnectionLine here={here} />
    </SettingsPage>
  );
}

export function useHomePhoneTaps(
  held: Pick<HeldHomeBox, 'box' | 'connection' | 'queryClient'>,
  app: HomeAppApi,
  open: { api: HomeApiVersion; you: { person: string } } | null,
  tap: HomePhoneTap,
  device: Pick<HomeDevice, 'push' | 'own'>,
) {
  const { box, connection, queryClient } = held;
  const navigation = useAppNavigation();
  const active = useAppActive();
  const focused = useIsFocused();
  const latest = useRef({ navigation, app, open, active });
  latest.current = { navigation, app, open, active };
  const session = open ? connection.session() : null;
  const asked = useRef<{ session: object; shown: boolean; finish?: () => void } | null>(null);
  useEffect(() => {
    if (!session || box !== tap.box || !active || !focused) return;
    const existing = asked.current;
    // A redraw or Strict Mode's second setup keeps the same request. Never replay it in another session.
    if (existing) {
      if (existing.session !== session) {
        if (latest.current.navigation.isFocused()) latest.current.navigation.goBack();
        return;
      }
      existing.shown = true;
      existing.finish?.();
      return () => {
        existing.shown = false;
      };
    }
    const mine: NonNullable<typeof asked.current> = { session, shown: true };
    asked.current = mine;
    const current = () =>
      mine.shown && connection.session() === session && latest.current.navigation.isFocused();
    const finish = (run: () => void) => {
      if (connection.session() !== session) return;
      mine.finish = () => {
        if (!current() || !latest.current.active) return;
        delete mine.finish;
        run();
      };
      mine.finish();
    };
    const fail = () => finish(() => latest.current.navigation.goBack());
    const resolve = async () => {
      const { app: asker, open } = latest.current;
      if (!open || !(await canOpenHomeTap(device, tap, open.you.person))) {
        finish(() => latest.current.navigation.goBack());
        return;
      }
      if (!current()) {
        // A background handoff can finish reading the key before the app comes back.
        finish(() => void resolve().catch(fail));
        return;
      }
      const { place, opened } = await resolveHomePushTap(asker, tap, open.api);
      // The reply can wait behind another page. Check membership and permission when it actually opens.
      const present = async () => {
        if (
          !(await canOpenHomeTap(device, tap, open.you.person)) ||
          latest.current.open?.you.person !== open.you.person
        )
          return fail();
        if (!current() || !latest.current.active) return finish(resume);
        if (place.to === 'alert') seedHomeAlert(queryClient, place.ref, opened);
        const route = homePushRoute(box, place) ?? { name: 'HomeBox', params: { box } };
        latest.current.navigation.dispatch(StackActions.replace(route.name, route.params));
      };
      const resume = () => void present().catch(fail);
      finish(resume);
    };
    void resolve().catch(fail);
    return () => {
      mine.shown = false;
    };
  }, [box, session, connection, queryClient, device, tap, active, focused]);
}
