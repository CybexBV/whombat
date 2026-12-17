/**
 * Repair Link Gateway from its signed APK, or update an app the owner installed, from a file on this computer. The
 * engine checks the file and the phone and makes a review that is good for five minutes; the owner reads it and
 * installs, once. Android checks the signature again. A result that can't be confirmed is never tried again by itself.
 * While Link Gateway is stopped, only its repair is offered.
 */
import { FileCheck2, RotateCcw, Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import { ErrorNote, Facts, Note, Progress, ToolHead, Working } from './bits';
import { clockOf, shortDigest, sizeOf } from './model';
import styles from './Pixel.module.css';
import type { PixelApkPhase, PixelApkPlan, PixelApkRunResult, PixelApkTarget } from './packages';
import type { ToolProps } from './toolProps';
import { INSTALL_FAILURE } from './words';

type Step =
  | { kind: 'idle' }
  | { kind: 'checking'; target: PixelApkTarget; phase: PixelApkPhase | null }
  | { kind: 'review'; plan: PixelApkPlan }
  | { kind: 'installing'; plan: PixelApkPlan; phase: PixelApkPhase | null; sent: number; total: number }
  | { kind: 'result'; plan: PixelApkPlan; result: PixelApkRunResult }
  | { kind: 'failed'; error: unknown };

const PHASE_WORDS = {
  reading_file: 'px.apk.phase.reading',
  checking_file: 'px.apk.phase.checkingFile',
  checking_phone: 'px.apk.phase.checkingPhone',
  sending: 'px.apk.phase.sending',
  installing: 'px.apk.phase.installing',
  verifying: 'px.apk.phase.verifying',
} as const satisfies Record<PixelApkPhase, string>;

export function PackagesTool({ ctl, session, engine, mode, app }: ToolProps & { app?: string | undefined }) {
  const { t, tag } = useWebI18n();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [now, setNow] = useState(() => Date.now());
  const gatewayInput = useRef<HTMLInputElement>(null);
  const appInput = useRef<HTMLInputElement>(null);
  const stepRef = useRef(step);
  stepRef.current = step;

  // A review left behind is wiped: its copy of the APK goes with it.
  useEffect(
    () => () => {
      const s = stepRef.current;
      if (s.kind === 'review') session.discardApk(s.plan);
    },
    [session],
  );

  useEffect(() => {
    if (step.kind !== 'review') return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [step.kind]);

  const check = async (file: File | null, target: PixelApkTarget) => {
    if (!file) return;
    if (file.size > engine.limits.apkBytes) {
      setStep({
        kind: 'failed',
        error: Object.assign(new Error('apk_too_large'), { name: 'PixelApkError', code: 'apk_too_large' }),
      });
      return;
    }
    setStep({ kind: 'checking', target, phase: null });
    try {
      const plan = await ctl.run('apk_plan', (s, signal) =>
        s.planApk({
          file,
          target,
          signal,
          safety: ctl.apkSafety,
          onProgress: (p) => setStep((s) => (s.kind === 'checking' ? { ...s, phase: p.phase } : s)),
        }),
      );
      setStep({ kind: 'review', plan });
    } catch (error) {
      setStep({ kind: 'failed', error });
    } finally {
      if (gatewayInput.current) gatewayInput.current.value = '';
      if (appInput.current) appInput.current.value = '';
    }
  };

  const install = async (plan: PixelApkPlan) => {
    setStep({ kind: 'installing', plan, phase: null, sent: 0, total: plan.apk.sizeBytes });
    try {
      const result = await ctl.run('apk_run', (s, signal) =>
        s.runApk({
          plan,
          signal,
          safety: ctl.apkSafety,
          onProgress: (p) =>
            setStep((s) =>
              s.kind === 'installing'
                ? { ...s, phase: p.phase, sent: p.sentBytes ?? s.sent, total: p.totalBytes ?? s.total }
                : s,
            ),
        }),
      );
      setStep({ kind: 'result', plan, result });
    } catch (error) {
      // Thrown: nothing was sent to Android.
      setStep({ kind: 'failed', error });
    }
  };

  const cancelReview = (plan: PixelApkPlan) => {
    session.discardApk(plan);
    setStep({ kind: 'idle' });
  };

  const busy = step.kind === 'checking' || step.kind === 'installing';
  const blocked = !!ctl.task && !busy;
  const pick = (
    <>
      <input
        ref={gatewayInput}
        type="file"
        accept=".apk,application/vnd.android.package-archive"
        className={styles.srOnly}
        aria-label={t('px.apk.gatewayPick')}
        onChange={(e) => void check(e.target.files?.[0] ?? null, { kind: 'gateway' })}
      />
      <input
        ref={appInput}
        type="file"
        accept=".apk,application/vnd.android.package-archive"
        className={styles.srOnly}
        aria-label={t('px.apk.appPick')}
        onChange={(e) =>
          void check(e.target.files?.[0] ?? null, app ? { kind: 'app', packageName: app } : { kind: 'app' })
        }
      />
    </>
  );

  return (
    <section className={styles.tool} aria-labelledby="px-apk-title">
      <ToolHead id="px-apk-title" title={t('px.apk.title')} meta={t('px.apk.meta')} />
      {pick}
      {step.kind === 'idle' || step.kind === 'failed' ? (
        <>
          {step.kind === 'failed' ? <ErrorNote error={step.error} /> : null}
          <div className={styles.choices}>
            <div className={styles.choice}>
              <span className={styles.choiceIcon}>
                <Icon icon={Wrench} size={18} />
              </span>
              <div className={styles.choiceText}>
                <b>{t('px.apk.gatewayTitle')}</b>
                <small>{t('px.apk.gatewayLead')}</small>
              </div>
              <Button onClick={() => gatewayInput.current?.click()} disabled={blocked}>
                {t('px.apk.chooseApk')}
              </Button>
            </div>
            {mode === 'normal' ? (
              <div className={styles.choice}>
                <span className={styles.choiceIcon}>
                  <Icon icon={FileCheck2} size={18} />
                </span>
                <div className={styles.choiceText}>
                  <b>{app ? t('px.apk.appTitleFor', { app }) : t('px.apk.appTitle')}</b>
                  <small>{t('px.apk.appLead')}</small>
                </div>
                <Button onClick={() => appInput.current?.click()} disabled={blocked}>
                  {t('px.apk.chooseApk')}
                </Button>
              </div>
            ) : (
              <p className={styles.quiet}>{t('px.apk.offlineOnly')}</p>
            )}
          </div>
        </>
      ) : null}

      {step.kind === 'checking' ? (
        <div className={styles.transfer}>
          <div className={styles.transferTop}>
            <Working>{t(step.phase ? PHASE_WORDS[step.phase] : 'px.apk.phase.reading')}</Working>
            <Button size="sm" variant="ghost" onClick={ctl.cancelTask}>
              {t('px.cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {step.kind === 'review' ? (
        <Review
          plan={step.plan}
          now={now}
          onInstall={() => void install(step.plan)}
          onCancel={() => cancelReview(step.plan)}
          disabled={!!ctl.task}
        />
      ) : null}

      {step.kind === 'installing' ? (
        <div className={styles.transfer}>
          <div className={styles.transferTop}>
            <span>{t(step.phase ? PHASE_WORDS[step.phase] : 'px.apk.phase.checkingPhone')}</span>
            {step.phase === 'checking_phone' || step.phase === 'sending' || step.phase === null ? (
              <Button size="sm" variant="ghost" onClick={ctl.cancelTask}>
                {t('px.cancel')}
              </Button>
            ) : null}
          </div>
          <Progress done={step.sent} total={step.total} label={t('px.apk.progress')} />
          <p className={styles.quiet}>{t('px.apk.stayHere')}</p>
        </div>
      ) : null}

      {step.kind === 'result' ? (
        <>
          <ResultNote plan={step.plan} result={step.result} />
          <Button iconStart={<Icon icon={RotateCcw} size={14} />} onClick={() => setStep({ kind: 'idle' })}>
            {t('px.apk.another')}
          </Button>
        </>
      ) : null}
      {step.kind === 'review' || step.kind === 'installing' ? null : (
        <p className={styles.stageNote}>
          {t('px.apk.never', { size: sizeOf(engine.limits.apkBytes, tag) ?? '' })}
        </p>
      )}
    </section>
  );
}

function versionOf(name: string | null, code: number): string {
  return name ? `${name} (${code})` : String(code);
}

function Review({
  plan,
  now,
  onInstall,
  onCancel,
  disabled,
}: {
  plan: PixelApkPlan;
  now: number;
  onInstall: () => void;
  onCancel: () => void;
  disabled: boolean;
}) {
  const { t, tag } = useWebI18n();
  const gateway = plan.mode === 'gateway_repair';
  const left = plan.expiresAt - now;
  const expired = left <= 0;
  const name = gateway ? t('px.apps.gateway') : (plan.packageName ?? '');
  const sameSigner = plan.apk.signerSha256 === plan.installed.signerSha256;
  return (
    <div className={styles.review} data-private="">
      <h4 className={styles.reviewTitle}>
        {gateway ? t('px.apk.reviewGateway') : t('px.apk.reviewApp', { app: name })}
      </h4>
      <Facts
        items={[
          {
            key: 'now',
            label: t('px.apk.installedNow'),
            value: versionOf(plan.installed.versionName, plan.installed.versionCode),
          },
          {
            key: 'after',
            label: t('px.apk.after'),
            value: (
              <>
                {versionOf(plan.apk.versionName, plan.apk.versionCode)}{' '}
                <small className={styles.quietInline}>
                  {plan.change === 'newer_version' ? t('px.apk.newer') : t('px.apk.same')}
                </small>
              </>
            ),
          },
          {
            key: 'signer',
            label: t('px.apk.signer'),
            value: (
              <>
                <span className={styles.mono}>{shortDigest(plan.apk.signerSha256)}</span>{' '}
                <small className={styles.quietInline}>{sameSigner ? t('px.apk.signerSame') : ''}</small>
              </>
            ),
            tone: sameSigner ? 'ok' : 'bad',
          },
          {
            key: 'file',
            label: t('px.apk.file'),
            value: (
              <>
                {sizeOf(plan.apk.sizeBytes, tag)} ·{' '}
                <span className={styles.mono}>{shortDigest(plan.apk.sha256)}</span>
              </>
            ),
          },
        ]}
      />
      <ul className={styles.ticks}>
        <li>{t('px.apk.keepsData')}</li>
        <li>{t('px.apk.noPermissions')}</li>
        <li>{gateway ? t('px.apk.restartsGateway') : t('px.apk.restartsApp')}</li>
      </ul>
      <div className={styles.reviewActs}>
        <span className={cx(styles.quietInline, expired && styles.warnText)}>
          {expired ? t('px.apk.expired') : t('px.apk.goodFor', { time: clockOf(left) })}
        </span>
        <Button variant="secondary" onClick={onCancel}>
          {t('px.cancel')}
        </Button>
        <Button variant="primary" onClick={onInstall} disabled={disabled || expired}>
          {gateway ? t('px.apk.installGateway') : t('px.apk.installApp')}
        </Button>
      </div>
    </div>
  );
}

function ResultNote({ plan, result }: { plan: PixelApkPlan; result: PixelApkRunResult }) {
  const { t } = useWebI18n();
  const gateway = plan.mode === 'gateway_repair';
  const version = versionOf(plan.apk.versionName, plan.apk.versionCode);
  if (result.outcome === 'installed')
    return (
      <Note tone="ok">
        {gateway
          ? result.after.gatewayRunning
            ? t('px.apk.doneGatewayRunning', { version })
            : t('px.apk.doneGateway', { version })
          : t('px.apk.doneApp', { app: plan.packageName ?? '', version })}
      </Note>
    );
  if (result.outcome === 'failed')
    return (
      <Note tone="bad">
        {t(INSTALL_FAILURE[result.failure ?? 'unknown'] ?? 'px.apk.fail.unknown')}{' '}
        {result.after.unchanged ? t('px.apk.oldStays') : ''}
      </Note>
    );
  return <Note tone="warn">{t('px.apk.unconfirmed')}</Note>;
}
