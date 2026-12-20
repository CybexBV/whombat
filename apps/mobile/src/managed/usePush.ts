/**
 * The phone's push for the open managed Whombat (AP-29): registers once the session is open, follows token rotations,
 * records when a push arrives — natively, whether or not the app runs — and refreshes the inbox then. Its state is
 * separate from the session's (assignment §12). Notifications come on by themselves wherever the phone lets them
 * (`pushStart`): allowed already, it registers without a word; an iPhone never asked is allowed quietly (provisional,
 * no question) and registers; Android 13 and later never asked gets one sheet with the reason at this first open, and
 * Settings → Notifications keeps Turn on after Not now.
 */
import { useQueryClient } from '@tanstack/react-query';
import { DESK_QUERY_KEY } from '@whombat/client/desk/react';
import type { ControlApi, PushState } from '@whombat/client/managed';
import { queryKeys } from '@whombat/client/query';
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { pushStart } from '../push/autoOn';
import { phoneNotifications } from '../push/phoneNotifications';
import { pushPrompt } from '../push/promptStore';
import { codeFor, pushAddress } from '../push/useElsewhere';
import type { ManagedPush } from './context';
import { expoNativePush, onPushTokenChanged, readPushFacts } from './nativePush';
import { type PushAsk, registerBoxPush, registerManagedPush, savedPushState } from './push';
import { secureStore } from './secureStore';
import { secretPushStore } from './stores';

export { expoNativePush, onPushTokenChanged, readPushFacts };

export const pushStore = secretPushStore(secureStore);

export function useManagedPush(input: {
  control: ControlApi;
  session: ApplianceSession;
  device: string;
  connection: ConnectionState;
  /**
   * `control` (a phone signed in through the cloud): the token goes to control, the handle to the box. `box` (a phone
   * that joined without a cloud account, whombat-link.md LNK-36): the token goes to the box, which registers it with
   * Whombat Link.
   */
  via?: 'control' | 'box';
  onSender?: (device: string, account: string, code: string) => void;
}): ManagedPush {
  const { control, session, device, connection, via = 'control' } = input;
  const sender = useRef(input.onSender);
  sender.current = input.onSender;
  const qc = useQueryClient();
  const [state, setState] = useState<PushState>({ status: 'off' });
  // An iPhone allowed quietly (provisional): on, without alerts; Settings offers to turn alerts on.
  const [quiet, setQuiet] = useState(false);
  const current = useRef(state);
  current.current = state;
  const [lastReceivedAt, setLastReceivedAt] = useState<number | null>(() => WhombatLive.lastGenericPushAt());
  // Android knows natively when the last push came; iOS from the notifications still on screen (never later than one
  // this app saw arrive).
  const noteLastPush = useCallback(() => {
    void phoneNotifications.lastPushAt().then((at) => {
      if (at !== null) setLastReceivedAt((cur) => (Platform.OS === 'ios' ? Math.max(cur ?? 0, at) : at));
    });
  }, []);
  useEffect(() => noteLastPush(), [noteLastPush]);
  const running = useRef(false);
  const pendingAsk = useRef<PushAsk | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const registeredOnce = useRef(false);

  const register = useCallback(
    async (ask: PushAsk) => {
      if (running.current) {
        // Keep the strongest pending request (e.g. a token rotation arriving mid-registration) so it runs next.
        pendingAsk.current =
          pendingAsk.current === 'ask' || ask === 'ask'
            ? 'ask'
            : pendingAsk.current === 'quietly' || ask === 'quietly'
              ? 'quietly'
              : ask;
        return;
      }
      running.current = true;
      setState((s) => (s.status === 'registered' ? s : { status: 'registering' }));
      try {
        const started = via === 'box' ? session.state() : null;
        const next =
          via === 'box'
            ? await registerBoxPush({
                native: expoNativePush,
                session,
                ask,
                onSender: (id, code) => {
                  const state = session.state();
                  if (
                    mounted.current &&
                    started?.status === 'open' &&
                    state.status === 'open' &&
                    state.info.endpointId === started.info.endpointId &&
                    state.info.account &&
                    state.info.account.id === started.info.account?.id &&
                    state.info.authzGeneration === started.info.authzGeneration
                  )
                    sender.current?.(id, state.info.account.id, code);
                },
              })
            : await registerManagedPush({
                native: expoNativePush,
                control,
                store: pushStore,
                session,
                device,
                ask,
              });
        if (!mounted.current) return;
        setState(next);
        // Allow retry on the next open connection if registration failed.
        if (next.status === 'failed') registeredOnce.current = false;
        // Decided (or nothing to decide): the sheet's question is answered.
        if (next.status !== 'off') pushPrompt.withdraw();
        if (next.status === 'registered')
          void readPushFacts(false).then(
            (f) => mounted.current && setQuiet(f.provisional),
            () => {},
          );
      } catch {
        registeredOnce.current = false;
      } finally {
        running.current = false;
        const followUp = pendingAsk.current;
        if (followUp && mounted.current) {
          pendingAsk.current = null;
          void register(followUp);
        }
      }
    },
    [control, session, device, via],
  );

  // The first open of this session: on by themselves where the phone lets them be, else the sheet's one question.
  const start = useCallback(async () => {
    const notNow = await pushPrompt.notNowKept();
    const plan = await readPushFacts(notNow).then(pushStart, () => 'register' as const);
    if (plan === 'sheet') {
      setState((s) => (s.status === 'registered' ? s : { status: 'off' }));
      pushPrompt.offer(() => register('ask'));
      return;
    }
    await register(plan === 'quietly' ? 'quietly' : 'look');
  }, [register]);

  useEffect(() => {
    // The box keeps a box-registered phone's token itself: nothing saved here to show first.
    if (via === 'box') return;
    void savedPushState(pushStore, device).then((s) => setState((cur) => (cur.status === 'off' ? s : cur)));
  }, [device, via]);

  // Once per open session of this appliance: on by themselves where the phone lets them be.
  const opened = connection.status === 'open';
  useEffect(() => {
    if (!opened || registeredOnce.current) return;
    registeredOnce.current = true;
    void start().catch(() => {
      registeredOnce.current = false;
    });
  }, [opened, start]);
  useEffect(() => () => pushPrompt.withdraw(), []);

  useEffect(() => {
    const offs = [
      phoneNotifications.onPush((push) => {
        const here = codeFor(pushAddress.get(), device);
        if (push.from && here && push.from !== here) return;
        setLastReceivedAt(Date.now());
        for (const id of [
          'notifications.inbox',
          'home.overview',
          'chats.list',
          'chats.threads',
          'chats.unread',
          'channels.threads',
        ]) {
          void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
        }
        // The desk screen asking to unlock comes as `security`: its card shows at once.
        if (push.kind === 'security') void qc.invalidateQueries({ queryKey: DESK_QUERY_KEY });
      }),
      WhombatLive.onPushToken(() => void register('look')),
    ];
    const tokenOff = onPushTokenChanged(() => void register('look'));
    // Pushes that arrived while the app was in the background, and a permission changed in the settings.
    const appState = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      noteLastPush();
      if (!registeredOnce.current && current.current.status !== 'failed') return;
      // Allowed in the settings since (or a failed registration): try again, without asking.
      if (current.current.status !== 'registered') {
        void register('look');
        return;
      }
      // Kept or turned off on an iPhone (iOS's Keep and Turn off on a quiet notification, or its settings). Android
      // says what it holds back on the row itself (`useDelivery`).
      void readPushFacts(false).then(
        (f) => {
          setQuiet(f.provisional);
          if (Platform.OS === 'ios' && f.status === 'denied') setState({ status: 'denied' });
        },
        () => {},
      );
    });
    return () => {
      for (const off of offs) off();
      tokenOff();
      appState.remove();
    };
  }, [qc, register, noteLastPush, device]);

  return useMemo(
    () => ({
      state,
      quiet: state.status === 'registered' && quiet,
      lastReceivedAt,
      enable: () => void register('ask'),
      openSettings: () => void Linking.openSettings(),
    }),
    [state, quiet, lastReceivedAt, register],
  );
}
