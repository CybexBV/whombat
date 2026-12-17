/**
 * A network test from the Pixel itself, at the owner's press: how Android is connected now and whether a few fixed,
 * public addresses answer. It sends a handful of small requests; calls and texts are never touched, and the test
 * stops when the line gets busy.
 */
import { Play } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { Badge, ErrorNote, Facts, Note, type Tone, ToolHead, Working } from './bits';
import type {
  PixelDefaultTransport,
  PixelNetworkProbeId,
  PixelNetworkProbeStatus,
  PixelNetworkTestResult,
  PixelNetworkTestSummary,
  PixelPrivateDnsMode,
} from './maintenance';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';

const PROBE: Record<PixelNetworkProbeId, WebMessageKey> = {
  android_connectivity: 'px.net.p.android',
  dns_cloudflare: 'px.net.p.dnsCloudflare',
  dns_google: 'px.net.p.dnsGoogle',
  ip_cloudflare: 'px.net.p.ipCloudflare',
  ip_google: 'px.net.p.ipGoogle',
};

const STATUS: Record<PixelNetworkProbeStatus, [Tone, WebMessageKey]> = {
  ok: ['ok', 'px.net.s.ok'],
  dns_failed: ['bad', 'px.net.s.dns'],
  unreachable: ['bad', 'px.net.s.unreachable'],
  permission_denied: ['warn', 'px.net.s.denied'],
  timeout: ['warn', 'px.net.s.timeout'],
  unsupported: ['mut', 'px.net.s.unsupported'],
};

const SUMMARY: Record<PixelNetworkTestSummary, ['ok' | 'warn' | 'bad' | 'info', WebMessageKey]> = {
  healthy: ['ok', 'px.net.sum.healthy'],
  dns_issue: ['warn', 'px.net.sum.dns'],
  no_internet: ['bad', 'px.net.sum.none'],
  partial: ['warn', 'px.net.sum.partial'],
  inconclusive: ['info', 'px.net.sum.unsure'],
};

const TRANSPORT: Record<PixelDefaultTransport, WebMessageKey> = {
  wifi: 'px.net.t.wifi',
  cellular: 'px.net.t.mobile',
  ethernet: 'px.net.t.ethernet',
  vpn: 'px.net.t.vpn',
  none: 'px.net.t.none',
  unknown: 'px.unknown',
};

const DNS: Record<PixelPrivateDnsMode, WebMessageKey> = {
  off: 'px.off',
  opportunistic: 'px.net.dnsAuto',
  strict: 'px.net.dnsStrict',
  unknown: 'px.unknown',
};

export function NetworkTool({ ctl, engine }: ToolProps) {
  const { t, locale } = useWebI18n();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(engine.defaultProbes));
  const [result, setResult] = useState<PixelNetworkTestResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const busy = ctl.task?.kind === 'network';

  const runTest = async () => {
    setError(null);
    const probes = engine.probes.filter((p) => picked.has(p.id)).map((p) => p.id);
    try {
      setResult(
        await ctl.run('network', (s, signal) =>
          s.maintenance.runNetworkTest({ confirmed: true, probes, signal }),
        ),
      );
    } catch (e) {
      setError(e);
    }
  };

  const yesNo = (v: boolean | null) => (v === null ? null : v ? t('px.yes') : t('px.no'));
  const n = result?.network;
  const [sumTone, sumKey]: ['ok' | 'warn' | 'bad' | 'info', WebMessageKey] = result
    ? SUMMARY[result.summary]
    : ['info', 'px.unknown'];

  return (
    <section className={styles.tool} aria-labelledby="px-net-title">
      <ToolHead id="px-net-title" title={t('px.net.title')} meta={t('px.net.meta')} />
      <fieldset className={styles.probeSet} disabled={busy}>
        <legend>{t('px.net.which')}</legend>
        {engine.probes.map((p) => (
          <label key={p.id} className={styles.probe}>
            <input
              type="checkbox"
              checked={picked.has(p.id)}
              onChange={(e) =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  return next;
                })
              }
            />
            <span>{t(PROBE[p.id])}</span>
            <span className={styles.mono}>{p.host}</span>
          </label>
        ))}
      </fieldset>
      <div className={styles.actRow}>
        <Button
          variant="primary"
          iconStart={<Icon icon={Play} size={14} />}
          onClick={() => void runTest()}
          disabled={!!ctl.task || picked.size === 0}
        >
          {result ? t('px.net.again') : t('px.net.run')}
        </Button>
        <span className={styles.quietInline}>{t('px.net.safe')}</span>
      </div>
      {busy ? <Working>{t('px.net.running')}</Working> : null}
      <ErrorNote error={error} />
      {result && !busy ? (
        <>
          <Note tone={sumTone}>{t(sumKey)}</Note>
          {n ? (
            <Facts
              label={t('px.net.now')}
              items={[
                { key: 'via', label: t('px.net.via'), value: t(TRANSPORT[n.defaultTransport]) },
                {
                  key: 'internet',
                  label: t('px.net.internet'),
                  value: yesNo(n.validated),
                  tone: n.validated === false ? 'bad' : n.validated ? 'ok' : undefined,
                },
                { key: 'dns', label: t('px.net.privateDns'), value: t(DNS[n.privateDnsMode]) },
                { key: 'vpn', label: t('px.net.vpn'), value: yesNo(n.vpnActive) },
                {
                  key: 'plane',
                  label: t('px.net.airplane'),
                  value: yesNo(n.airplaneMode),
                  tone: n.airplaneMode ? 'bad' : undefined,
                },
                { key: 'portal', label: t('px.net.portal'), value: yesNo(n.captivePortal) },
              ]}
            />
          ) : null}
          <ul className={styles.checks} aria-label={t('px.net.results')}>
            {result.probes.map((p) => {
              const [tone, word] = STATUS[p.status];
              return (
                <li key={p.id} className={styles.checkRow}>
                  <span className={styles.checkName}>{t(PROBE[p.id])}</span>
                  {p.avgLatencyMs !== null ? (
                    <span className={styles.checkDetail}>
                      {t('px.net.ms', { ms: Math.round(p.avgLatencyMs).toLocaleString(locale) })}
                    </span>
                  ) : null}
                  <Badge tone={tone}>{t(word)}</Badge>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}
