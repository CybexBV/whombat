/**
 * Phone messages from a Home box in React (Home API 2.8; docs/decisions/home.md): the person's phones and browsers on
 * it, their own settings, and the changes to both. The Home box says `changed` with `notify` when either changes or its
 * own Link is switched (`live.ts`), so the reads stay current.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput, HomeCallOutput, NotifySettings } from '@whombat/home-api/v2';
import { useSyncExternalStore } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { homeNotifyTestOf, homeNotifyTests, sendHomeNotifyTest } from './notifyTest';
import { homeAppQueryKey } from './reactBase';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** The person's phones and browsers on the Home box, and whether its own Link is on. */
export function useHomeNotifyDevices(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('notify.devices'),
    queryFn: () => (api as HomeAppApi).call('notify.devices', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** The person's own choice of messages, and whether the Home box's own Link is on. */
export function useHomeNotifySettings(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('notify.settings'),
    queryFn: () => (api as HomeAppApi).call('notify.settings', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** One switch of the person's settings: it moves at once, and back when the Home box refuses. */
export function useHomeNotifySettingsSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  const key = homeAppQueryKey('notify.settings');
  return useMutation<
    HomeCallOutput<'notify.settings.set'>,
    unknown,
    HomeCallInput<'notify.settings.set'>,
    { before: NotifySettings | undefined }
  >({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('notify.settings.set', input);
    },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<NotifySettings>(key);
      if (before) qc.setQueryData<NotifySettings>(key, { ...before, ...input });
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(key, context.before);
    },
    onSuccess: (settings) => qc.setQueryData(key, settings),
  });
}

/** Takes one of the person's phones or browsers off (this one when `way` is left out), then reads the list again. */
export function useHomeNotifyRemove(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'notify.unregister'>, unknown, HomeCallInput<'notify.unregister'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('notify.unregister', input);
    },
    onSettled: () =>
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'notify.devices' }] }),
  });
}

/** Testing this phone or browser: what became of the last test, and one more. */
export function useHomeNotifyTest(api: HomeAppApi | null, box: string) {
  useSyncExternalStore(homeNotifyTests.subscribe, homeNotifyTests.version, homeNotifyTests.version);
  return {
    test: homeNotifyTestOf(box),
    send: () => (api ? sendHomeNotifyTest(api, box) : Promise.resolve()),
  };
}

/** One registration, never an optimistic change to the whole person's settings. */
export function useHomePreviewChange(api: HomeAppApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (devicePreview: NonNullable<HomeCallInput<'notify.settings.set'>['devicePreview']>) =>
      api.call('notify.settings.set', { devicePreview }),
    onSuccess: () => qc.invalidateQueries({ queryKey: homeAppQueryKey('notify.devices') }),
  });
}
