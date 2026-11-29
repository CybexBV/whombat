import { problemText, withBurrow } from '@whombat/client';
import { holdGoogleConnect } from '@whombat/client/managed';
import {
  useCheckConnection,
  useRemoveConnection,
  useRemoveMicrosoftApp,
  useSetMicrosoftApp,
  useStartMicrosoftConnection,
} from '@whombat/client/react';
import {
  type ConnectorService,
  type ConnectorsStatus,
  MICROSOFT_SERVICES,
  serviceLabel,
} from '@whombat/core';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useManaged } from '../../app/providers';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import type { ConnectOutcome } from '../settings/ConnectionsTab';
import styles from '../settings/SettingsScreen.module.css';
import { AccountKeys } from './AccountKeys';
import c from './Connectors.module.css';
import { connectErrorText } from './copy';

export function MicrosoftConnection({
  burrow,
  status,
  outcome,
  onOutcomeSeen,
  navigate = (url) => window.location.assign(url),
}: {
  burrow: string;
  status: ConnectorsStatus;
  outcome?: ConnectOutcome;
  onOutcomeSeen?: () => void;
  navigate?: (url: string) => void;
}) {
  const { t } = useWebI18n();
  const ids = useId();
  const managed = useManaged();
  const toast = useToast();
  const seen = useRef(false);
  const save = useSetMicrosoftApp();
  const removeApp = useRemoveMicrosoftApp();
  const start = useStartMicrosoftConnection();
  const check = useCheckConnection();
  const disconnect = useRemoveConnection();
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [picked, setPicked] = useState<ConnectorService[]>([...MICROSOFT_SERVICES]);
  const [problem, setProblem] = useState<string | null>(null);
  const microsoft = status.microsoft;
  const connection = status.connections.find((item) => item.provider === 'microsoft');
  const busy =
    save.isPending || removeApp.isPending || start.isPending || check.isPending || disconnect.isPending;
  const report = (e: unknown) => setProblem(problemText(e, undefined, currentLocale()));
  useEffect(() => {
    if (seen.current || (!outcome?.connected && !outcome?.connectError)) return;
    seen.current = true;
    if (outcome.connectError)
      setProblem(connectErrorText(outcome.connectError).replaceAll('Google', 'Microsoft'));
    else
      toast.show(
        connection ? t('microsoft.connectedAs', { email: connection.email }) : t('microsoft.connected'),
      );
    onOutcomeSeen?.();
  }, [outcome, onOutcomeSeen, toast, connection, t]);
  function requireOk(result: { status: string }) {
    if (result.status !== 'ok')
      throw new Error('The change was not applied. Check your permissions and try again.');
  }
  async function onSave(e: FormEvent) {
    e.preventDefault();
    setProblem(null);
    try {
      const result = await save.mutateAsync({
        body: {
          ...(clientId ? { clientId } : {}),
          ...(secret ? { clientSecret: secret } : {}),
          userType: 'external',
        },
      });
      requireOk(result);
      setSecret('');
      setClientId('');
    } catch (error) {
      report(error);
    }
  }
  async function connect() {
    setProblem(null);
    const returnTo = withBurrow('/settings?tab=connections&connection=microsoft', burrow);
    if (managed && !holdGoogleConnect(() => sessionStorage, { device: managed.applianceId, returnTo }))
      return setProblem(t('microsoft.noSessionStorage'));
    try {
      const result = await start.mutateAsync({ body: { services: picked, returnTo } });
      if (result.status === 'ok') navigate(result.data.authorizeUrl);
      else requireOk(result);
    } catch (error) {
      report(error);
    }
  }
  if (!microsoft) return <p className={c.intro}>{t('microsoft.updateFirst')}</p>;
  return (
    <>
      {problem && (
        <p role="alert" className={c.intro}>
          {problem}
        </p>
      )}
      {microsoft.app.source !== 'config' && (
        <section className={styles.section} aria-labelledby={`${ids}-app`}>
          <SectionLabel as="h2" id={`${ids}-app`}>
            {t('microsoft.app')}
          </SectionLabel>
          <div className={styles.card}>
            <div className={styles.row}>
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>
                  {microsoft.app.configured ? t('microsoft.appConfigured') : t('microsoft.setUp')}
                </span>
                <span className={styles.rowMeta}>{t('microsoft.registerHint')}</span>
                <code>{microsoft.redirectUri}</code>
                <span className={styles.rowMeta}>{t('microsoft.permissionsHint')}</span>
              </span>
            </div>
            <form onSubmit={onSave}>
              <div className={styles.row}>
                <label className={styles.rowMain} htmlFor={`${ids}-client`}>
                  {t('microsoft.clientId')}
                  <Input
                    id={`${ids}-client`}
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder={microsoft.app.clientIdHint ?? ''}
                    autoComplete="off"
                  />
                </label>
              </div>
              <div className={styles.row}>
                <label className={styles.rowMain} htmlFor={`${ids}-secret`}>
                  {t('microsoft.secretValue')}
                  <Input
                    id={`${ids}-secret`}
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </div>
              <div className={styles.row}>
                <Button type="submit" disabled={busy || (!clientId && !secret)}>
                  {t('microsoft.saveApp')}
                </Button>
                {microsoft.app.configured && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void removeApp.mutateAsync({}).then(requireOk).catch(report)}
                  >
                    {t('microsoft.removeApp')}
                  </Button>
                )}
              </div>
            </form>
          </div>
        </section>
      )}
      <section className={styles.section} aria-labelledby={`${ids}-account`}>
        <SectionLabel as="h2" id={`${ids}-account`}>
          {t('connections.yourAccount')}
        </SectionLabel>
        <div className={styles.card}>
          {connection && (
            <div className={styles.row}>
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{connection.email}</span>
                <span className={styles.rowMeta}>
                  {connection.status === 'active'
                    ? t('connections.connected')
                    : t('settings.google.signInAgain')}
                </span>
                {connection.checks.map((item) => (
                  <span className={styles.rowMeta} key={item.service}>
                    {serviceLabel(item.service, 'microsoft')}:{' '}
                    {item.state === 'ok' ? t('srv.ready') : (item.message ?? t('connections.needsAttention'))}
                  </span>
                ))}
              </span>
            </div>
          )}
          {MICROSOFT_SERVICES.map((service) => (
            <label className={styles.row} key={service}>
              <input
                type="checkbox"
                className={c.checkbox}
                checked={picked.includes(service)}
                onChange={(e) =>
                  setPicked((old) =>
                    e.target.checked ? [...old, service] : old.filter((s) => s !== service),
                  )
                }
              />
              {serviceLabel(service, 'microsoft')}
            </label>
          ))}
          <div className={styles.row}>
            <Button
              disabled={busy || !picked.length || !microsoft.app.configured}
              onClick={() => void connect()}
            >
              {connection ? t('microsoft.reconnect') : t('microsoft.connect')}
            </Button>
            {connection && (
              <>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void check
                      .mutateAsync({ params: { connectionId: connection.id } })
                      .then(requireOk)
                      .catch(report)
                  }
                >
                  {t('common.checkAgain')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void disconnect
                      .mutateAsync({ params: { connectionId: connection.id } })
                      .then(requireOk)
                      .catch(report)
                  }
                >
                  {t('settings.google.disconnectShort')}
                </Button>
              </>
            )}
          </div>
          <p className={styles.empty}>{t('microsoft.disconnectNote')}</p>
        </div>
      </section>
      {connection && <AccountKeys burrow={burrow} account="Microsoft 365" services={connection.services} />}
    </>
  );
}
