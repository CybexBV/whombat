import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { readReach } from '@whombat/client/managed';
import { queryKeys } from '@whombat/client/query';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import type { NotificationPreferences } from '@whombat/core';
import { View } from 'react-native';
import { useBurrow } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useAgentWords } from '../data/useAgent';
import { useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { Card, ErrorLine, Note } from '../managed/ui';
import { Text } from '../theme/Text';
import { FoldText, MoreFold } from '../ui/fold';
import { SectionLabel } from '../ui/primitives';
import { Segmented } from '../ui/Segmented';
import { SettingSwitch } from './SettingSwitch';

type Frequency = NotificationPreferences['email'];

export function NotificationEmail({
  value,
  busy,
  onChange,
}: {
  value: Frequency;
  busy: boolean;
  onChange: (email: Frequency) => void;
}) {
  const { bootstrap, slug } = useBurrow();
  const managed = useManaged();
  const owner = useIsOwner();
  const { t } = useMobileT();
  const agent = useAgentWords().name;
  const title = t('settings2.notify.emailTitle');
  return (
    <>
      {bootstrap.capabilities?.emailNotifications ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>{t('settings2.notify.emailLabel')}</SectionLabel>
          <Text size={15} weight={500}>
            {title}
          </Text>
          <Segmented<Frequency>
            label={title}
            value={value}
            disabled={busy}
            onChange={onChange}
            options={[
              { value: 'off', label: t('settings2.notify.emailOff') },
              { value: 'hourly', label: t('settings2.notify.emailHourly') },
              { value: 'daily', label: t('settings2.notify.emailDaily') },
            ]}
          />
          {value !== 'off' ? (
            <Note
              text={t(
                value === 'hourly' ? 'settings2.notify.emailHourlyMeta' : 'settings2.notify.emailDailyMeta',
                { agent },
              )}
            />
          ) : null}
        </View>
      ) : null}
      {owner && managed ? (
        <LinkEmail session={managed.session} burrow={slug} box={managed.applianceId} busy={busy} />
      ) : null}
    </>
  );
}

function LinkEmail({
  session,
  burrow,
  box,
  busy,
}: {
  session: ApplianceSession;
  burrow: string;
  box: string;
  busy: boolean;
}) {
  const { t } = useMobileT();
  const qc = useQueryClient();
  const queryKey = ['settings', 'link-mail', box];
  const reach = useQuery({
    queryKey,
    queryFn: async () => (await readReach(session))?.link ?? null,
    retry: false,
  });
  const change = useMutation({
    mutationFn: (input: { offline: boolean } | { notifications: boolean }) =>
      sessionOps.linkMailSet(session, input),
    onSuccess: async ({ link }, input) => {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData(queryKey, link);
      // The digest choices follow whether this Whombat can now send email.
      if ('notifications' in input)
        await qc.invalidateQueries({ queryKey: queryKeys.conversations.bootstrap({ params: { burrow } }) });
    },
  });
  const link = reach.data;
  if (!link?.mail || link.state === 'off') return null;
  const disabled = busy || change.isPending;
  return (
    <View style={{ gap: 8 }}>
      <Card label={t('settings2.notify.linkLabel')}>
        <SettingSwitch
          first
          title={t('settings2.notify.linkOfflineTitle')}
          body={t('settings2.notify.linkOfflineMeta', { to: link.email ?? t('settings2.notify.you') })}
          value={link.mail.offline}
          disabled={disabled}
          onChange={(offline) => change.mutate({ offline })}
        />
        <SettingSwitch
          title={t('settings2.notify.linkMailTitle')}
          body={t('settings2.notify.linkMailMeta')}
          value={link.mail.notifications}
          disabled={disabled}
          onChange={(notifications) => change.mutate({ notifications })}
        />
        <MoreFold inset={16} label={t('settings2.notify.linkExampleLabel')}>
          <FoldText>{t('settings2.notify.linkExampleSubject')}</FoldText>
          <FoldText>{t('settings2.notify.linkExampleBody')}</FoldText>
          <FoldText>{t('settings2.notify.linkExampleButton')}</FoldText>
          <FoldText>{t('settings2.notify.linkExampleFoot')}</FoldText>
        </MoreFold>
      </Card>
      {change.isError ? <ErrorLine text={t('managed.that-didnt-go-through')} /> : null}
    </View>
  );
}
