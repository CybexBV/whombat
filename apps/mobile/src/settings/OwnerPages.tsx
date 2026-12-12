import { problemText, projectsSwitch, projectsSwitchText } from '@whombat/client';
import { useFinanceChange } from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useMyRole, useSetProjects, useSetSoftwareOn, useSoftware } from '@whombat/client/react';
import { api } from '@whombat/core/contracts';
import { Alert } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { useWebUrl } from '../data/useWebUrl';
import { useI18n, useMobileT } from '../i18n';
import { openSignInPage } from '../managed/openSignInPage';
import { Card, LinkRow, Note } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { ErrorState, SkeletonRows } from '../ui/primitives';
import { SettingSwitch } from './SettingSwitch';
import { SettingsPage, usePageWords } from './SettingsPages';

function useFailure() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  return (error: unknown) =>
    Alert.alert(
      t('managed.that-didnt-go-through'),
      typeof error === 'string' ? error : problemText(error, undefined, rawLocale),
    );
}

/** Keep the selected box when opening a longer form, even with multiple Whombats signed in. */
function WebSettings({ page, refresh }: { page: 'finance' | 'software'; refresh: () => Promise<unknown> }) {
  const url = useWebUrl()(`/settings?tab=${page}`);
  const { t } = useMobileT();
  const fail = useFailure();
  const title = t('finance.q.openWeb');
  const body = t(page === 'finance' ? 'settings2.financeWeb' : 'settings2.softwareWeb');
  return url ? (
    <Card>
      <LinkRow
        first
        title={title}
        body={body}
        label={`${title}. ${body}`}
        onPress={() =>
          void openSignInPage(url)
            .then(() => refresh())
            .catch(fail)
        }
      />
    </Card>
  ) : null;
}

export function SettingsFinanceScreen() {
  const { slug, mode } = useBurrowBase();
  const status = useFinanceStatus(mode === 'managed' ? slug : null);
  const change = useFinanceChange(slug, api.finance.setEnabled);
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const fail = useFailure();
  const title = usePageWords().finance.title;
  return (
    <SettingsPage
      title={title}
      refreshing={status.isRefetching}
      onRefresh={() => {
        if (status.available) void status.refetch();
      }}
    >
      {status.data && status.available ? (
        <>
          <Card>
            <SettingSwitch
              first
              title={t('settings2.fin.set.switch')}
              body={t('settings2.fin.set.switchLine')}
              value={change.isPending ? change.variables.body.enabled : status.data.enabled}
              disabled={change.isPending || status.isFetching}
              onChange={(enabled) => change.mutate({ body: { enabled } }, { onError: fail })}
            />
          </Card>
          {status.data.diskEncrypted === false ? <Note text={t('settings2.fin.set.disk')} /> : null}
          <WebSettings page="finance" refresh={status.refetch} />
        </>
      ) : !status.available ? (
        <Note text={t('settings2.unavailable')} />
      ) : status.error ? (
        <ErrorState
          text={problemText(status.error, undefined, rawLocale)}
          onRetry={() => void status.refetch()}
        />
      ) : (
        <SkeletonRows count={2} lines={2} />
      )}
    </SettingsPage>
  );
}

export function SettingsSoftwareScreen() {
  const { slug: burrow, mode } = useBurrowBase();
  const role = useMyRole(burrow);
  const owner = mode === 'managed' && role.known && role.role === 'owner';
  const query = useSoftware(owner ? { params: { burrow } } : null, { retry: false });
  const software = useSetSoftwareOn(burrow);
  const projects = useSetProjects(burrow);
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const words = projectsSwitchText(useAgentWords().name, rawLocale);
  const title = usePageWords().software.title;
  const navigation = useAppNavigation();
  const fail = useFailure();
  const data = query.data;
  const busy = software.isPending || projects.isPending || query.isFetching;
  const state =
    data &&
    projectsSwitch({ software: data.on, projects: data.projects, projectsAllowed: data.projectsAllowed });
  const connect = t('settings2.sw.connectT3');
  const save = async (kind: 'software' | 'projects', on: boolean) => {
    try {
      const result =
        kind === 'software'
          ? await software.mutateAsync({ params: { burrow }, body: { on } })
          : await projects.mutateAsync({ params: { burrow }, body: { projects: on } });
      if (result.status !== 'ok') fail(result.status === 'blocked' ? result.message : result);
    } catch (error) {
      fail(error);
    }
  };
  return (
    <SettingsPage
      title={title}
      refreshing={query.isRefetching}
      onRefresh={() => {
        if (owner) void query.refetch();
      }}
    >
      {owner && data && state ? (
        <>
          <Card>
            <SettingSwitch
              first
              title={title}
              body={t('settings2.sw.switchLine')}
              value={software.isPending ? software.variables.body.on : data.on}
              disabled={busy || (!data.on && data.t3 === 'not_connected')}
              onChange={(on) => void save('software', on)}
            />
            {state.shown ? (
              <SettingSwitch
                title={words.label}
                body={state.allowed ? words.hint : t('settings2.sw.projectsNeedBeta')}
                value={projects.isPending ? projects.variables.body.projects : state.on}
                disabled={busy || !state.allowed}
                onChange={(on) => void save('projects', on)}
              />
            ) : null}
          </Card>
          {data.t3 === 'not_connected' ? (
            <Card>
              <LinkRow
                first
                title={connect}
                body={t('settings2.sw.needsT3')}
                label={connect}
                onPress={() => navigation.navigate('Connect', { catalogId: 't3code' })}
              />
            </Card>
          ) : data.t3 === 'unreachable' ? (
            <Note text={t('settings2.sw.unreachable')} />
          ) : null}
          {data.on ? <WebSettings page="software" refresh={query.refetch} /> : null}
        </>
      ) : !owner && role.known ? (
        <Note text={t('settings2.unavailable')} />
      ) : query.error ? (
        <ErrorState
          text={problemText(query.error, undefined, rawLocale)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SkeletonRows count={2} lines={2} />
      )}
    </SettingsPage>
  );
}
