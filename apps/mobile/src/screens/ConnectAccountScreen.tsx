/**
 * A builtin connection's screen on the phone (phone-connect.md PC-02, PC-05, PC-06; AP-2908…AP-2910): where Add a
 * connection's Accounts rows, the account rows of Connections and every link to `?tab=connections&connection=google`
 * (`microsoft`, `imap`, `github`, `feedback`) land, instead of the web page the managed app caught itself.
 * - **Google and Microsoft 365**: YOUR ACCOUNT — not connected, the services to tick and Connect {Name}; connected, the
 *   account and its services (or why it needs connecting again), Reconnect (the services stay; more can be ticked),
 *   Disconnect (asked first), each service's check and Check again. Signing in happens in the browser: on a managed
 *   Whombat started over the session and back through the `/connect/` App Link, on a self-hosted one on its web page.
 *   Setting up a provider's app stays on the web (once).
 * - **Email (IMAP)**: its form and account (`connect/Imap.tsx`).
 * - **GitHub and Website feedback**: what is connected, and that they are set up in Whombat on a computer.
 * The same screen is an account's Connection: its page opens it with its thing (`thingId`), and WHAT WHOMBAT WATCHES
 * for that page follows the account (`connect/AccountWatch.tsx`), as a connection's Connection screen lists it.
 * The web's words (`ACCOUNT_TEXT`, `REAUTH_TEXT`, `IMAP_COPY`).
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { imapAvailable, imapConnection, problemText, withBurrow } from '@whombat/client';
import { accountText, connectFormText } from '@whombat/client/connections';
import {
  useCheckConnection,
  useConnectors,
  useFeedbackIntegrations,
  useGitHubStatus,
  useRemoveConnection,
  useRepos,
  useStartGoogleConnection,
  useStartMicrosoftConnection,
} from '@whombat/client/react';
import { type ConnectorService, serviceLabel } from '@whombat/core';
import { formatAgo } from '@whombat/core/text';
import { type ReactNode, useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  type AccountProvider,
  accountErrorText,
  accountHead,
  accountLine,
  builtinText,
  checkLine,
  disconnectAsk,
  isAccountProvider,
  providerConnectable,
  providerConnection,
  providerServices,
  reconnectServices,
} from '../data/accountConnect';
import { useBurrow, useViewContext } from '../data/BurrowProvider';
import { connectScreenText } from '../data/connectForm';
import { connectionLogo, connectionsWebPath } from '../data/connections';
import { useWebUrl } from '../data/useWebUrl';
import { useI18n, useMobileT } from '../i18n';
import { holdPhoneConnect } from '../managed/connectReturn';
import { useManaged } from '../managed/context';
import { type AccountPage, connectErrorOf, isAccountPage } from '../navigation/connectionLinks';
import type { RootStackParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ConnectionLogo } from '../ui/ConnectionLogo';
import { FormMessage } from '../ui/formField';
import { BackBar, Screen } from '../ui/headers';
import { Check } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { Button, ErrorState, SkeletonRows, StatusDot, toneColor } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { AccountKeys } from './connect/AccountKeys';
import { AccountWatch } from './connect/AccountWatch';
import { ImapConnectForm, MailAccount } from './connect/Imap';
import { backUnder, Note, openOutside, Panel, Title } from './connect/parts';
import { showFailure, showNotice } from './feedback';

type Props = NativeStackScreenProps<RootStackParamList, 'ConnectAccount'>;

export function ConnectAccountScreen({ route, navigation }: Props) {
  const { rawLocale } = useI18n();
  const connectScreenTextHere = connectScreenText(rawLocale);

  const insets = useSafeAreaInsets();
  const { page, thingId } = route.params;
  const [back] = useState(() => route.params.back ?? backUnder(navigation.getState(), route.key, rawLocale));
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Connections'));
  // A sign-in's refusal (`connect_error=`), said once.
  const [error, setError] = useState(() => connectErrorOf(route.params.error));
  useEffect(() => {
    const code = connectErrorOf(route.params.error);
    if (code) {
      setError(code);
      navigation.setParams({ error: undefined });
    }
  }, [route.params.error, navigation]);

  if (!isAccountPage(page))
    return (
      <Screen>
        <BackBar label={back} onPress={goBack} />
        <ErrorState text={connectScreenTextHere.unknown} />
      </Screen>
    );
  const header = <Head page={page} />;
  // Opened from the account's page: what Whombat watches there, under the account.
  const below = thingId ? (
    <AccountWatch thingId={thingId} title={(text) => <SectionTitle>{text}</SectionTitle>} />
  ) : null;
  return (
    <Screen>
      <BackBar label={back} onPress={goBack} />
      <KeyboardAvoidingView style={{ flex: 1 }}>
        {isAccountProvider(page) ? (
          <ProviderAccount
            provider={page}
            header={header}
            below={below}
            error={accountErrorText(page, error, rawLocale)}
          />
        ) : page === 'imap' ? (
          <ImapPage
            header={header}
            below={below}
            bottomInset={insets.bottom}
            onOpenProvider={(provider) =>
              navigation.push('ConnectAccount', { page: provider, back: accountHead('imap').name })
            }
          />
        ) : page === 'github' ? (
          <GitHubPage header={header} below={below} />
        ) : (
          <FeedbackPage header={header} below={below} />
        )}
      </KeyboardAvoidingView>
    </Screen>
  );
}

function Head({ page }: { page: AccountPage }) {
  const theme = useTheme();
  const { name, description } = accountHead(page);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <ConnectionLogo logo={connectionLogo(page, name)} />
        <Title>{name}</Title>
      </View>
      {description ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {description}
        </Text>
      ) : null}
    </View>
  );
}

function SectionTitle({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut} accessibilityRole="header">
      {children}
    </Text>
  );
}

/* Google and Microsoft 365 -------------------------------------------------------------------------------------- */

function ProviderAccount({
  provider,
  header,
  below,
  error,
}: {
  provider: AccountProvider;
  header: ReactNode;
  /** What follows the account (What Whombat watches, from its page). */
  below: ReactNode;
  error: string | null;
}) {
  const { rawLocale } = useI18n();
  const accountTextHere = accountText(rawLocale);
  const connectFormTextHere = connectFormText(rawLocale);
  const connectScreenTextHere = connectScreenText(rawLocale);

  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const { slug } = useBurrow();
  const { now, timeZone } = useViewContext();
  const managed = useManaged();
  const webUrl = useWebUrl();
  const status = useConnectors({}, { retry: false });
  const startGoogle = useStartGoogleConnection(openOutside);
  const startMicrosoft = useStartMicrosoftConnection();
  const check = useCheckConnection();
  const remove = useRemoveConnection();
  const name = accountHead(provider).name;
  const connection = providerConnection(status.data, provider);
  const connectable = providerConnectable(status.data, provider);
  const [picking, setPicking] = useState(false);
  const [services, setServices] = useState<ConnectorService[]>(() => [...providerServices(provider)]);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = startGoogle.isPending || startMicrosoft.isPending;

  if (!status.data)
    return (
      <Panel footer={null}>
        {header}
        {status.error ? (
          <ErrorState
            text={tMobile('screens.your-connections-didnt-load')}
            onRetry={() => void status.refetch()}
          />
        ) : (
          <SkeletonRows count={2} lines={2} label={connectScreenTextHere.loading} />
        )}
      </Panel>
    );
  if (provider === 'microsoft' && !status.data.microsoft)
    return (
      <Panel footer={null}>
        {header}
        <Note>{accountTextHere.microsoftUpdate}</Note>
      </Panel>
    );

  /** Starts the sign-in (PC-05): over the session on a managed Whombat, else on the Whombat's web page. */
  async function connect(picked: readonly ConnectorService[]) {
    setProblem(null);
    const returnTo = withBurrow(`/settings?tab=connections&connection=${provider}`, slug);
    if (!managed) {
      const url = webUrl(connectionsWebPath(slug, provider));
      if (url) openOutside(url);
      else setProblem(connectScreenTextHere.demo);
      return;
    }
    holdPhoneConnect({ device: managed.applianceId });
    try {
      if (provider === 'google') await startGoogle.mutateAsync({ body: { services: [...picked], returnTo } });
      else {
        const result = await startMicrosoft.mutateAsync({ body: { services: [...picked], returnTo } });
        if (result.status === 'ok') openOutside(result.data.authorizeUrl);
      }
    } catch (err) {
      setProblem(problemText(err, accountTextHere.couldNotStart(name), rawLocale));
    }
  }

  function disconnect() {
    if (!connection) return;
    Alert.alert(accountTextHere.disconnectNamed(name), disconnectAsk(provider, rawLocale), [
      { text: accountTextHere.cancel, style: 'cancel' },
      {
        text: accountTextHere.disconnectNamed(name),
        style: 'destructive',
        onPress: () =>
          void remove.mutateAsync({ params: { connectionId: connection.id } }).then(
            (result) => {
              if (result.status === 'ok') showNotice(accountTextHere.disconnected(name));
            },
            () => showFailure(connectFormTextHere.notThrough, rawLocale),
          ),
      },
    ]);
  }

  const active = connection?.status === 'active';
  const choosing = !connection || picking;
  return (
    <Panel footer={null}>
      {header}
      <FormMessage text={error ?? problem} />
      <SectionTitle>{accountTextHere.yourAccount}</SectionTitle>
      {status.data.mode === 'off' ? (
        <Note>{accountTextHere.off}</Note>
      ) : (
        <View style={{ gap: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ paddingTop: 6 }}>
              <StatusDot
                color={!connection ? theme.colors.mut : active ? theme.colors.ok : theme.colors.warn}
                label={
                  !connection
                    ? accountTextHere.notConnected
                    : active
                      ? accountTextHere.connected
                      : accountTextHere.needsConnecting
                }
              />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600}>
                {connection ? `${name} · ${connection.email}` : name}
              </Text>
              <Text
                size={13}
                lh={1.4}
                color={connection && !active ? theme.colors.warnText : theme.colors.mut}
              >
                {connection ? accountLine(connection, provider, rawLocale) : accountTextHere.pickServices}
              </Text>
            </View>
          </View>
          {active && connection && connection.checks.length > 0 && !picking ? (
            <View style={{ gap: 6 }}>
              {connection.checks.map((item) => {
                const line = checkLine(item, provider, rawLocale);
                return (
                  <View key={item.service} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <StatusDot color={toneColor(theme, line.tone)} label={line.text} size={7} />
                    <Text size={13.5} weight={500}>
                      {serviceLabel(item.service, provider, rawLocale)}
                    </Text>
                    <Text size={13} color={theme.colors.mut} style={{ flex: 1 }}>
                      {line.text}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          {choosing ? (
            <View style={{ gap: 12 }}>
              <ServicePicker
                provider={provider}
                value={services}
                onChange={setServices}
                locked={connection?.services ?? []}
                disabled={!connectable || busy}
              />
              {connection ? <Note>{accountTextHere.keepServices}</Note> : null}
              {!connectable ? <Note>{accountTextHere.setUpFirst(name)}</Note> : null}
              {connectable && services.length === 0 ? <Note>{accountTextHere.tickOne}</Note> : null}
              <Button
                label={connection ? accountTextHere.continueTo(name) : accountTextHere.connect(name)}
                busy={busy}
                disabled={!connectable || services.length === 0}
                onPress={() => void connect(services)}
              />
              {connection ? (
                <Button label={accountTextHere.cancel} variant="quiet" onPress={() => setPicking(false)} />
              ) : null}
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {!connectable ? <Note>{accountTextHere.setUpFirst(name)}</Note> : null}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button
                  label={accountTextHere.reconnect}
                  variant={active ? 'secondary' : 'primary'}
                  disabled={!connectable || busy}
                  onPress={() => {
                    setServices(reconnectServices(connection, provider));
                    setPicking(true);
                  }}
                  style={{ flex: 1 }}
                />
                <Button label={accountTextHere.disconnect} variant="secondary" onPress={disconnect} />
              </View>
              {active && connection ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <Text size={13} color={theme.colors.mut} style={{ flex: 1 }}>
                    {check.isPending
                      ? accountTextHere.checking
                      : connection.checkedAt
                        ? tMobile('screens2.connect.checked', {
                            when: formatAgo(connection.checkedAt, now, timeZone, rawLocale),
                          })
                        : accountTextHere.notChecked}
                  </Text>
                  <Button
                    label={accountTextHere.checkAgain}
                    variant="secondary"
                    disabled={check.isPending}
                    onPress={() => check.mutate({ params: { connectionId: connection.id } })}
                  />
                </View>
              ) : null}
            </View>
          )}
        </View>
      )}
      {connection && status.data.mode !== 'off' ? (
        <AccountKeys
          account={name}
          services={connection.services}
          title={(text) => <SectionTitle>{text}</SectionTitle>}
        />
      ) : null}
      {below}
    </Panel>
  );
}

/** The services as checkboxes (all ticked at first, CN-04); connected ones stay ticked and fixed. */
function ServicePicker({
  provider,
  value,
  onChange,
  locked,
  disabled,
}: {
  provider: AccountProvider;
  value: readonly ConnectorService[];
  onChange: (next: ConnectorService[]) => void;
  locked: readonly ConnectorService[];
  disabled: boolean;
}) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const all = providerServices(provider);
  return (
    <View
      accessibilityLabel={tMobile('screens.services-to-connect')}
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      {all.map((service, i) => {
        const fixed = locked.includes(service);
        const checked = fixed || value.includes(service);
        const label = serviceLabel(service, provider, rawLocale);
        return (
          <Touchable
            key={service}
            disabled={fixed || disabled}
            onPress={() => onChange(all.filter((s) => (s === service ? !checked : value.includes(s))))}
            feedback="wash"
            accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled: fixed || disabled }}
            accessibilityLabel={label}
            style={{
              minHeight: 48,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 12,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
              opacity: fixed ? 0.6 : 1,
            }}
          >
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                borderWidth: checked ? 0 : 1.5,
                borderColor: theme.colors.line2,
                backgroundColor: checked ? theme.colors.btn : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {checked ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
            </View>
            <Text size={15}>{label}</Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/* Email (IMAP) ------------------------------------------------------------------------------------------------- */

function ImapPage({
  header,
  below,
  bottomInset,
  onOpenProvider,
}: {
  header: ReactNode;
  below: ReactNode;
  bottomInset: number;
  onOpenProvider: (provider: 'google' | 'microsoft') => void;
}) {
  const { rawLocale } = useI18n();
  const accountTextHere = accountText(rawLocale);
  const connectScreenTextHere = connectScreenText(rawLocale);

  const { t: tMobile } = useMobileT();
  const status = useConnectors({}, { retry: false });
  if (!status.data)
    return (
      <Panel footer={null}>
        {header}
        {status.error ? (
          <ErrorState
            text={tMobile('screens.your-connections-didnt-load')}
            onRetry={() => void status.refetch()}
          />
        ) : (
          <SkeletonRows count={2} lines={2} label={connectScreenTextHere.loading} />
        )}
      </Panel>
    );
  const connection = imapConnection(status.data);
  if (!imapAvailable(status.data) && !connection)
    return (
      <Panel footer={null}>
        {header}
        <Note>{tMobile('screens.update-this-whombat-to-connect-other-email')}</Note>
      </Panel>
    );
  if (status.data.mode === 'off')
    return (
      <Panel footer={null}>
        {header}
        <Note>{accountTextHere.off}</Note>
      </Panel>
    );
  return connection ? (
    <MailAccount connection={connection} header={header} below={below} bottomInset={bottomInset} />
  ) : (
    <ImapConnectForm header={header} bottomInset={bottomInset} onOpenProvider={onOpenProvider} />
  );
}

/* GitHub and Website feedback ------------------------------------------------------------------------------------ */

function GitHubPage({ header, below }: { header: ReactNode; below: ReactNode }) {
  const { rawLocale } = useI18n();
  const accountTextHere = accountText(rawLocale);
  const connectScreenTextHere = connectScreenText(rawLocale);
  const builtinTextHere = builtinText(rawLocale);

  const theme = useTheme();
  const { slug } = useBurrow();
  const github = useGitHubStatus({ params: { burrow: slug } }, { retry: false });
  const repos = useRepos({ params: { burrow: slug } }, { retry: false });
  const gh = github.data;
  const connected = gh?.connected ?? repos.data?.githubConnected ?? false;
  const count = repos.data?.repos.length ?? 0;
  return (
    <Panel footer={null}>
      {header}
      {!gh && !github.error ? (
        <SkeletonRows count={1} lines={2} label={connectScreenTextHere.loading} />
      ) : gh?.mode === 'off' ? (
        <Note>{builtinTextHere.github.off}</Note>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
          <View style={{ paddingTop: 6 }}>
            <StatusDot
              color={connected ? (gh?.error ? theme.colors.warn : theme.colors.ok) : theme.colors.mut}
              label={connected ? accountTextHere.connected : accountTextHere.notConnected}
            />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={15} weight={600}>
              {connected ? accountTextHere.connected : builtinTextHere.github.notConnected}
            </Text>
            {connected ? (
              <Text size={13} lh={1.4} mono color={theme.colors.mut}>
                {builtinTextHere.github.connected(gh?.login ?? null, count)}
              </Text>
            ) : null}
          </View>
        </View>
      )}
      <Note>{builtinTextHere.github.elsewhere}</Note>
      {below}
    </Panel>
  );
}

function FeedbackPage({ header, below }: { header: ReactNode; below: ReactNode }) {
  const { rawLocale } = useI18n();
  const connectScreenTextHere = connectScreenText(rawLocale);
  const builtinTextHere = builtinText(rawLocale);

  const theme = useTheme();
  const { slug } = useBurrow();
  const list = useFeedbackIntegrations({ params: { burrow: slug } }, { retry: false });
  const items = list.data?.integrations ?? [];
  return (
    <Panel footer={null}>
      {header}
      {!list.data && !list.error ? (
        <SkeletonRows count={2} lines={1} label={connectScreenTextHere.loading} />
      ) : items.length === 0 ? (
        <Note>{builtinTextHere.feedback.none}</Note>
      ) : (
        <View style={{ gap: 8 }}>
          {items.map(({ integration: i }) => (
            <View key={i.id} style={{ gap: 2 }}>
              <Text size={15} weight={600}>
                {i.name}
              </Text>
              {i.allowedOrigins.length ? (
                <Text size={12.5} mono color={theme.colors.mut} numberOfLines={1}>
                  {i.allowedOrigins.join(' · ')}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {builtinTextHere.feedback.elsewhere}
      </Text>
      {below}
    </Panel>
  );
}
