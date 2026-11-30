import { Link } from '@tanstack/react-router';
import { ApiError, InvalidRequestError } from '@whombat/client';
import { useRemoveGoogleApp, useSetGoogleApp } from '@whombat/client/react';
import {
  type ConnectorsStatus,
  clientIdHint,
  GOOGLE_PERSONAL_SETUP_URL,
  type GoogleUserType,
  newClientNeedsSecretText,
} from '@whombat/core/domain';
import { formatAgo } from '@whombat/core/text';
import { type DragEvent, type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { CopyButton } from '../../components/CopyButton';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { type DotTone, StatusDot } from '../../components/StatusDot';
import { useToast } from '../../components/Toast';
import { currentLocale, useWebI18n, type WebMessageKey } from '../../i18n/provider';
import { GitHubNotice } from '../github/GitHubNotice';
import styles from '../settings/SettingsScreen.module.css';
import c from './Connectors.module.css';
import { parseClientSecretFile, redirectMismatchText } from './copy';

const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const AUDIENCE_LABEL: Record<GoogleUserType, WebMessageKey> = {
  personal: 'settings.google.audiencePersonal',
  external: 'settings.google.audienceExternal',
  internal: 'settings.google.audienceInternal',
};

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const { t } = useWebI18n();
  return (
    <a className={c.externalLink} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="external" size={13} />
      <span className={c.srOnly}> {t('settings.google.newTab')}</span>
    </a>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const { t } = useWebI18n();
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
      <CopyButton text={value} copied={t('settings.google.copied', { label })} className={c.copyButton}>
        {t('common.copy')}
        <span className={c.srOnly}> {label.toLowerCase()}</span>
      </CopyButton>
    </>
  );
}

function Step({
  n,
  title,
  done,
  pending,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  /** Done-able but not done yet (final step before a connection works). */
  pending?: boolean;
  children: ReactNode;
}) {
  const { t } = useWebI18n();
  const tone: DotTone = done ? 'ok' : pending ? 'warn' : 'mut';
  return (
    <li className={c.step}>
      <span className={c.stepMark}>
        <span className={c.stepNumber} data-done={done || undefined} aria-hidden="true">
          {n}
        </span>
      </span>
      <div className={c.stepMain}>
        <h3 className={c.stepTitle}>
          <span className={c.srOnly}>{t('settings.google.step', { n })} </span>
          {title}
          <StatusDot
            tone={tone}
            size={7}
            label={
              done
                ? t('settings.google.stepDone')
                : pending
                  ? t('settings.google.stepNotYet')
                  : t('settings.google.stepToDo')
            }
          />
        </h3>
        {children}
      </div>
    </li>
  );
}

/**
 * Guided Google app setup: defaults to Google Auth Platform's 3-step Personal mode (one Google account,
 * no verification screen and no 7-day expiry), with a switch to the 6-step External/Workspace Internal flow.
 */
export function GoogleSetupSteps({ status }: { status: ConnectorsStatus }) {
  const { t, tx } = useWebI18n();
  const toast = useToast();
  const { app, setup, tested } = status.google;
  const [audience, setAudience] = useState<GoogleUserType>(app.userType ?? 'personal');
  const setApp = useSetGoogleApp();
  const configured = app.configured;
  const audienceChanged = configured && app.userType !== null && app.userType !== audience;

  async function saveAudience() {
    const result = await setApp.mutateAsync({ body: { userType: audience } });
    if (result.status === 'ok') toast.show(t('settings.google.audienceSaved'));
  }

  const saveAudienceRow = audienceChanged && (
    <div className={c.formActions}>
      <Button variant="secondary" size="sm" onClick={() => void saveAudience()} disabled={setApp.isPending}>
        {t('settings.google.saveChoice')}
      </Button>
      <span className={c.hint}>
        {t('settings.google.savedSays', {
          audience: t(AUDIENCE_LABEL[app.userType as GoogleUserType]),
        })}
      </span>
    </div>
  );

  if (audience === 'personal') {
    const personalUrl = setup.links.personalSetup ?? GOOGLE_PERSONAL_SETUP_URL;
    return (
      <>
        <ol className={c.steps} aria-label={t('settings.google.stepsLabel')}>
          <Step n={1} title={t('settings.google.personalStep1')} done={configured}>
            <p className={c.stepText}>
              {tx('settings.google.personalStep1Text', {
                // i18n-ignore: Google Cloud's own section heading, as its console shows it
                uris: <strong>Authorized redirect URIs</strong>,
                // i18n-ignore: Google Cloud's own button name, as its console shows it
                cont: <strong>Continue</strong>,
              })}
            </p>
            <p className={c.stepText}>{t('settings.google.personalStep1Secret')}</p>
            <dl className={c.copyList}>
              <CopyRow label={t('settings.google.redirectUri')} value={setup.redirectUri} />
            </dl>
            <ExternalLink href={personalUrl}>{t('settings.google.openPersonal')}</ExternalLink>
            {saveAudienceRow}
          </Step>

          <Step n={2} title={t('settings.google.step5')} done={configured}>
            <AppForm status={status} audience="personal" />
          </Step>

          <Step n={3} title={t('settings.google.step6')} done={tested} pending={configured && !tested}>
            <p className={c.stepText}>
              {tested ? t('settings.google.tested') : t('settings.google.personalTestIt')}
            </p>
            {!tested && configured && (
              <div>
                <Button
                  variant="link"
                  onClick={() =>
                    document.getElementById('your-accounts')?.scrollIntoView({ behavior: 'smooth' })
                  }
                >
                  {t('settings.google.goToAccounts')}
                </Button>
              </div>
            )}
          </Step>
        </ol>
        <div className={c.block}>
          <div>
            <Button
              variant="link"
              onClick={() => setAudience(app.userType === 'internal' ? 'internal' : 'external')}
            >
              {t('settings.google.switchAdvanced')}
            </Button>
          </div>
          {!configured && status.imap?.available !== false && (
            <p className={c.hint}>
              {tx('settings.google.gmailOnlyHint', {
                link: (
                  <Link
                    to="/settings"
                    search={{ tab: 'connections', connection: 'imap' }}
                    className={c.externalLink}
                  >
                    {t('settings.google.gmailOnlyLink')}
                  </Link>
                ),
              })}
            </p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div className={c.block}>
        <div>
          <Button variant="link" onClick={() => setAudience('personal')}>
            {t('settings.google.switchPersonal')}
          </Button>
        </div>
      </div>
      <ol className={c.steps} aria-label={t('settings.google.stepsLabel')}>
        <Step n={1} title={t('settings.google.step1')} done={configured}>
          <p className={c.stepText}>{t('settings.google.step1Text')}</p>
          <ExternalLink href={setup.links.createProject}>{t('settings.google.step1')}</ExternalLink>
        </Step>

        <Step n={2} title={t('settings.google.step2')} done={configured}>
          <p className={c.stepText}>{t('settings.google.step2Text')}</p>
          <ExternalLink href={setup.enableApisUrl}>{t('settings.google.step2')}</ExternalLink>
        </Step>

        <Step n={3} title={t('settings.google.step3')} done={configured}>
          <p className={c.stepText}>{t('settings.google.step3Ask')}</p>
          <SegmentedControl<'external' | 'internal'>
            label={t('settings.google.whoConnects')}
            value={audience}
            onChange={setAudience}
            options={[
              { value: 'external', label: t('settings.google.personal') },
              { value: 'internal', label: t('settings.google.workspace') },
            ]}
          />
          {audience === 'external' ? (
            <p className={c.stepText}>
              {tx('settings.google.externalText', {
                // i18n-ignore: Google Cloud's own option and button names, as its console shows them
                external: <strong>External</strong>,
                // i18n-ignore: Google Cloud's own button name
                publish: <strong>Publish app</strong>,
              })}
            </p>
          ) : (
            <p className={c.stepText}>
              {tx('settings.google.internalText', {
                // i18n-ignore: Google Cloud's own option name, as its console shows it
                internal: <strong>Internal</strong>,
              })}
            </p>
          )}
          <dl className={c.copyList}>
            <CopyRow label={t('settings.google.appName')} value={setup.appName} />
            {setup.supportEmail && (
              <CopyRow label={t('settings.google.supportEmail')} value={setup.supportEmail} />
            )}
            {setup.authorizedDomain.includes('.') && (
              <CopyRow label={t('settings.google.authorizedDomain')} value={setup.authorizedDomain} />
            )}
          </dl>
          <div className={c.actions}>
            <ExternalLink href={setup.links.consentScreen}>{t('settings.google.openConsent')}</ExternalLink>
            {audience === 'external' && (
              <ExternalLink href={setup.links.audience}>{t('settings.google.openAudience')}</ExternalLink>
            )}
          </div>
          {saveAudienceRow}
        </Step>

        <Step n={4} title={t('settings.google.step4')} done={configured}>
          <p className={c.stepText}>
            {tx('settings.google.step4Text', {
              // i18n-ignore: Google Cloud's own application type, as its console shows it
              type: <strong>Web application</strong>,
            })}
          </p>
          <dl className={c.copyList}>
            <CopyRow label={t('settings.google.redirectUri')} value={setup.redirectUri} />
          </dl>
          <ExternalLink href={setup.links.createClient}>{t('settings.google.createClient')}</ExternalLink>
        </Step>

        <Step n={5} title={t('settings.google.step5')} done={configured}>
          <AppForm status={status} audience={audience} />
        </Step>

        <Step n={6} title={t('settings.google.step6')} done={tested} pending={configured && !tested}>
          <p className={c.stepText}>{tested ? t('settings.google.tested') : t('settings.google.testIt')}</p>
          {!tested && configured && (
            <div>
              <Button
                variant="link"
                onClick={() =>
                  document.getElementById('your-accounts')?.scrollIntoView({ behavior: 'smooth' })
                }
              >
                {t('settings.google.goToAccounts')}
              </Button>
            </div>
          )}
        </Step>
      </ol>
    </>
  );
}

function errorOf(err: unknown): { message: string; fields: Record<string, string[]> } | null {
  if (err instanceof ApiError || err instanceof InvalidRequestError)
    return { message: err.message, fields: err.fields };
  return null;
}

/** Paste the Client ID and secret, or drop the downloaded JSON (read in the browser only). */
function AppForm({ status, audience }: { status: ConnectorsStatus; audience: GoogleUserType }) {
  const { t, tx } = useWebI18n();
  const toast = useToast();
  const ids = useId();
  const { app, setup } = status.google;
  const setApp = useSetGoogleApp();
  const removeApp = useRemoveGoogleApp();
  const [editing, setEditing] = useState(!app.configured);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!app.configured) setEditing(true);
  }, [app.configured]);

  async function readFile(file: File | undefined) {
    if (!file) return;
    setWarning(null);
    const parsed = parseClientSecretFile(await file.text());
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setClientId(parsed.clientId);
    setSecret(parsed.clientSecret);
    if (!parsed.redirectUris.includes(setup.redirectUri)) setWarning(redirectMismatchText(setup.redirectUri));
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    void readFile(event.dataTransfer.files[0]);
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    const id = clientId.trim();
    const key = secret.trim();
    if (!id) {
      setError(t('settings.google.pasteId'));
      return;
    }
    if (!key && !app.configured) {
      setError(t('settings.google.pasteSecret'));
      return;
    }
    // The saved secret is the old client's (the server checks the whole id; the hint catches most).
    if (!key && app.clientIdHint && clientIdHint(id) !== app.clientIdHint) {
      setError(newClientNeedsSecretText(currentLocale()));
      return;
    }
    setError(null);
    try {
      const result = await setApp.mutateAsync({
        body: { clientId: id, userType: audience, ...(key ? { clientSecret: key } : {}) },
      });
      if (result.status === 'ok') {
        setClientId('');
        setSecret('');
        setWarning(null);
        setEditing(false);
        toast.show(t('settings.google.saved'));
      }
    } catch (err) {
      const problem = errorOf(err);
      if (!problem) throw err;
      setError(problem.fields.clientId?.[0] ?? problem.fields.clientSecret?.[0] ?? problem.message);
    }
  }

  async function onRemove() {
    const result = await removeApp.mutateAsync({});
    setConfirmRemove(false);
    if (result.status === 'ok') toast.show(t('settings.google.removed'));
  }

  if (!editing) {
    return (
      <>
        <p className={c.stepText}>
          {tx('settings.google.savedId', { id: <span className={c.code}>{app.clientIdHint}</span> })}
          {app.updatedAt ? ` · ${formatAgo(app.updatedAt, new Date(), LOCAL_TZ)}` : ''}
        </p>
        {confirmRemove ? (
          <div className={c.formActions}>
            <span className={c.hint}>{t('settings.google.removeAsk')}</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void onRemove()}
              disabled={removeApp.isPending}
            >
              {t('settings.google.removeApp')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        ) : (
          <div className={c.formActions}>
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              {t('settings.google.replace')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(true)}>
              {t('settings.google.remove')}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <form className={c.appForm} onSubmit={onSave} noValidate>
      <p className={c.stepText}>
        {tx('settings.google.pasteText', { file: <span className={c.code}>client_secret_….json</span> })}
      </p>
      <div className={c.fields}>
        <label className={c.field} htmlFor={`${ids}-id`}>
          <span className={c.fieldLabel}>{t('settings.google.clientIdLabel')}</span>
          <Input
            id={`${ids}-id`}
            size="lg"
            spellCheck={false}
            autoComplete="off"
            placeholder="1234567890-abc.apps.googleusercontent.com"
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
              if (error) setError(null);
            }}
            invalid={error !== null}
          />
        </label>
        <label className={c.field} htmlFor={`${ids}-secret`}>
          <span className={c.fieldLabel}>{t('settings.google.secretLabel')}</span>
          <Input
            id={`${ids}-secret`}
            size="lg"
            type="password"
            spellCheck={false}
            autoComplete="off"
            placeholder={app.configured ? t('settings.google.keepSecret') : 'GOCSPX-…'}
            value={secret}
            onChange={(e) => {
              setSecret(e.target.value);
              if (error) setError(null);
            }}
            invalid={error !== null}
          />
        </label>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the button inside is the keyboard way */}
      <div
        className={c.drop}
        data-over={over || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <button type="button" className={c.fileButton} onClick={() => fileInput.current?.click()}>
          {t('settings.google.chooseFile')}
        </button>
        <span>{t('settings.google.dropHere')}</span>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className={c.srOnly}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            void readFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {error && (
        <p className={c.error} role="alert">
          {error}
        </p>
      )}
      {warning && <GitHubNotice text={warning} command="redirect_uri_mismatch" />}
      <div className={c.formActions}>
        <Button type="submit" variant="primary" size="md" disabled={setApp.isPending}>
          {t('common.save')}
        </Button>
        {app.configured && (
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              setEditing(false);
              setError(null);
              setWarning(null);
            }}
          >
            {t('common.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}

/** Google's messages and their fixes. */
export function Troubleshooting({ status }: { status: ConnectorsStatus }) {
  const { t, tx } = useWebI18n();
  const uri = status.google.setup.redirectUri;
  return (
    <section className={styles.section}>
      <SectionLabel as="h2">{t('settings.google.troubleLabel')}</SectionLabel>
      <div className={styles.card}>
        <div className={c.trouble}>
          <span className={c.troubleWhat}>redirect_uri_mismatch</span>
          <p className={c.troubleFix}>
            {tx('settings.google.troubleRedirect', { uri: <span className={c.code}>{uri}</span> })}
          </p>
        </div>
        <div className={c.trouble}>
          <span className={c.troubleWhat}>client_user_mismatch</span>
          <p className={c.troubleFix}>{t('settings.google.troubleMismatch')}</p>
        </div>
        <div className={c.trouble}>
          <span className={c.troubleWhat}>
            {/* i18n-ignore: Google OAuth's own error text */}
            access_denied · “has not completed the Google verification process”
          </span>
          <p className={c.troubleFix}>{t('settings.google.troubleTesting')}</p>
        </div>
        <div className={c.trouble}>
          {/* i18n-ignore: Google Cloud's own error text */}
          <span className={c.troubleWhat}>“API has not been used in project … or it is disabled”</span>
          <p className={c.troubleFix}>{t('settings.google.troubleApi')}</p>
          <div>
            <ExternalLink href={status.google.setup.enableApisUrl}>{t('settings.google.step2')}</ExternalLink>
          </div>
        </div>
        <div className={c.trouble}>
          <span className={c.troubleWhat} data-plain="">
            {t('settings.google.troubleSignedOut')}
          </span>
          <p className={c.troubleFix}>{t('settings.google.troubleSignedOutFix')}</p>
        </div>
      </div>
    </section>
  );
}
