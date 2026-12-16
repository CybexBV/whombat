import { problemText } from '@whombat/client';
import { useFinanceChange } from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { api } from '@whombat/core/contracts';
import { Alert } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useWebUrl } from '../data/useWebUrl';
import { useI18n, useMobileT } from '../i18n';
import { openSignInPage } from '../managed/openSignInPage';
import { Card, LinkRow, Note } from '../managed/ui';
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
function WebSettings({ refresh }: { refresh: () => Promise<unknown> }) {
  const url = useWebUrl()('/settings?tab=finance');
  const { t } = useMobileT();
  const fail = useFailure();
  const title = t('finance.q.openWeb');
  const body = t('settings2.financeWeb');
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
          <WebSettings refresh={status.refetch} />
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
