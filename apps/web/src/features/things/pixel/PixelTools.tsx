/**
 * The owner's Pixel tools at the top of the Pixel tab: open a session (the page's signed request, then Allow on the
 * Pixel itself), the tools as tiles, the workspace they open in, Link Gateway's settings as a file, and this
 * browser's key. Loaded only on the Pixel tab of a Link Gateway page; the phone engines load only when asked for.
 *
 * The page's pairing marker is used here only to compare and to send back on the signed presses that need it. It is
 * never shown, logged, stored or put in an address.
 */

import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useWhombat } from '@whombat/client/react';
import { api } from '@whombat/core/contracts';
import {
  Activity,
  AppWindow,
  Cpu,
  FolderOpen,
  KeyRound,
  type LucideIcon,
  MonitorSmartphone,
  RefreshCcw,
  ShieldCheck,
  Smartphone,
  Wifi,
  Wrench,
} from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useOptionalAppServices } from '../../../app/providers';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Modal, ModalTitle } from '../../../components/Modal';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { Note, Working } from './bits';
import type { PixelKey } from './engine';
import {
  browserReady,
  clockOf,
  fingerprintRows,
  type LaunchBlock,
  launchState,
  PIXEL_TOOLS,
  type PixelTool,
  toolAllowed,
} from './model';
import { type ActionReply, askForBrowser, pressSetting, type SendAction } from './ownerActions';
import styles from './Pixel.module.css';
import { type PageAct, SettingsCopy } from './SettingsCopy';
import type { PixelConsoleSocket, PixelConsoleTarget } from './transport';
import { type PixelPageRead, usePixelSession } from './usePixelSession';
import { TOOL_WORDS, Workspace } from './Workspace';

export interface PixelToolsProps {
  burrow: string;
  thing: string;
  name: string;
  timeZone: string;
  /** The page as shown now. */
  read: PixelPageRead;
  /** Reads the page again; null when that failed. */
  refresh: () => Promise<PixelPageRead | null>;
}

const TILE_ICON: Record<PixelTool, LucideIcon> = {
  screen: MonitorSmartphone,
  apps: AppWindow,
  files: FolderOpen,
  packages: Wrench,
  update: RefreshCcw,
  network: Wifi,
  permissions: ShieldCheck,
  hardware: Cpu,
};

const TILE_LEAD: Record<PixelTool, WebMessageKey> = {
  screen: 'px.tile.screen',
  apps: 'px.tile.apps',
  files: 'px.tile.files',
  packages: 'px.tile.packages',
  update: 'px.tile.update',
  network: 'px.tile.network',
  permissions: 'px.tile.permissions',
  hardware: 'px.tile.hardware',
};

const BLOCK_WORDS: Record<LaunchBlock, WebMessageKey> = {
  look_only: 'px.launch.lookOnly',
  checks_off: 'px.launch.checksOff',
  adb_unauthorized: 'px.launch.unauthorized',
  adb_absent: 'px.launch.absent',
  check_gateway: 'px.launch.checkGateway',
  adb_not_ready: 'px.launch.notReady',
  other_session: 'px.launch.otherSession',
  backup: 'px.launch.backup',
  busy: 'px.launch.busy',
  browser: 'px.launch.browser',
};

export function PixelTools({ burrow, thing, name, timeZone, read, refresh }: PixelToolsProps) {
  const { t, tag } = useWebI18n();
  const services = useOptionalAppServices();
  const { client } = useWhombat();
  const qc = useQueryClient();
  const fixtures = !!services?.fixtures && !services.managed;
  const box = services?.managed?.appliancePeerId ?? burrow;
  const readRef = useRef(read);
  readRef.current = read;
  const readNow = useCallback(() => readRef.current, []);
  const [wsOpen, setWsOpen] = useState(false);
  const [tool, setTool] = useState<PixelTool>('apps');
  const [keyOpen, setKeyOpen] = useState(false);

  const invalidate = useCallback(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.scope('things.page', { burrow, thing }) });
    void qc.invalidateQueries({ queryKey: queryKeys.scope('changes.list', { burrow }) });
  }, [qc, burrow, thing]);

  // The page's signed presses, sent as this owner.
  const send = useCallback<SendAction>(
    (body) => client.request(api.things.action, { params: { burrow, thing }, body }) as Promise<ActionReply>,
    [client, burrow, thing],
  );

  // The request for this browser: recorded, without doubt, or it throws.
  const ask = useCallback(
    async (target: string, pairing: string) => {
      try {
        await askForBrowser(send, target, pairing, tag);
      } finally {
        void qc.invalidateQueries({ queryKey: queryKeys.scope('changes.list', { burrow }) });
      }
    },
    [send, qc, burrow, tag],
  );

  // One of the page's own presses, for restoring settings: under the reviewed pairing only.
  const act = useCallback<PageAct>(
    async (change, pairing) => {
      try {
        return await pressSetting(send, change, pairing, tag);
      } finally {
        invalidate();
      }
    },
    [send, tag, invalidate],
  );

  const openConsole = useMemo(
    () =>
      services
        ? (target: PixelConsoleTarget) =>
            services.session.openConsole(target) as unknown as PixelConsoleSocket | null
        : null,
    [services],
  );

  const ctl = usePixelSession({
    burrow,
    thing,
    box,
    fixtures,
    read: readNow,
    refresh,
    ask,
    openConsole,
  });

  const pixel = read.pixel;
  if (!pixel) return null;
  const phase = ctl.phase;
  const live = phase.kind === 'ready' || phase.kind === 'opening' || phase.kind === 'closing';
  // The fixture world's stand-in Pixel keeps no key, so any browser will do there.
  const ready = fixtures || browserReady(typeof window === 'undefined' ? {} : window);
  const launch = launchState(pixel, ready, live);
  const mode = phase.kind === 'ready' ? phase.mode : launch.mode;

  const start = (next: PixelTool) => {
    setTool(next);
    setWsOpen(true);
    if (!live && launch.mode) void ctl.open();
  };

  return (
    <section className={styles.launcher} aria-labelledby="px-launch-title">
      <header className={styles.launchHead}>
        <span className={styles.launchMark} aria-hidden="true">
          <Icon icon={Smartphone} size={20} />
        </span>
        <div className={styles.launchText}>
          <h2 id="px-launch-title">{t('px.launch.title')}</h2>
          <p>{t('px.launch.lead')}</p>
        </div>
        <div className={styles.launchActs}>
          {phase.kind === 'ready' ? (
            <>
              <span className={styles.wsState}>
                <span className={cx(styles.dot, styles.dotOk)} aria-hidden="true" />
                {ctl.remainingMs === null
                  ? t('px.ws.connected')
                  : t('px.ws.connectedLeft', { time: clockOf(ctl.remainingMs) })}
              </span>
              <Button variant="secondary" onClick={() => void ctl.close('stopped')}>
                {t('px.stop')}
              </Button>
              <Button variant="primary" onClick={() => setWsOpen(true)}>
                {t('px.launch.back')}
              </Button>
            </>
          ) : phase.kind === 'opening' || phase.kind === 'closing' ? (
            <Button variant="primary" onClick={() => setWsOpen(true)}>
              {t('px.launch.showRequest')}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => start(launch.mode === 'offline' ? 'packages' : 'apps')}
              disabled={!launch.mode}
            >
              {launch.mode === 'offline' ? t('px.launch.repairOpen') : t('px.launch.open')}
            </Button>
          )}
        </div>
      </header>

      {launch.block && !live ? (
        <p className={styles.launchBlock} role="status">
          {t(BLOCK_WORDS[launch.block])}
        </p>
      ) : mode === 'offline' ? (
        <Note tone="warn">{t('px.launch.offline')}</Note>
      ) : null}

      <ul className={styles.tiles} aria-label={t('px.ws.tools')}>
        {PIXEL_TOOLS.map((k) => {
          const allowed = !!mode && toolAllowed(mode, k) && (live || !!launch.mode);
          return (
            <li key={k}>
              <button type="button" className={styles.tile} onClick={() => start(k)} disabled={!allowed}>
                <span className={styles.tileIcon} aria-hidden="true">
                  <Icon icon={TILE_ICON[k]} size={18} />
                </span>
                <span className={styles.tileText}>
                  <b>{t(TOOL_WORDS[k])}</b>
                  <small>{t(TILE_LEAD[k])}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className={styles.foot}>
        <SettingsCopy read={readNow} refresh={refresh} act={act} sessionOpen={live} />
        <div className={styles.footRow}>
          <div className={styles.footText}>
            <b>{t('px.key.title')}</b>
            <small>{t('px.key.lead')}</small>
          </div>
          <div className={styles.footActs}>
            <Button
              size="sm"
              iconStart={<Icon icon={KeyRound} size={14} />}
              onClick={() => setKeyOpen(true)}
              disabled={!ready}
            >
              {t('px.key.show')}
            </Button>
          </div>
        </div>
      </div>

      <Workspace
        open={wsOpen}
        ctl={ctl}
        read={readNow}
        pageStamp={read.readAt}
        timeZone={timeZone}
        name={name}
        canAsk={!!launchState(pixel, ready).mode}
        tool={tool}
        onTool={setTool}
        onHide={() => {
          setWsOpen(false);
          ctl.reset();
        }}
      />
      {keyOpen ? <KeyDialog ctl={ctl} onClose={() => setKeyOpen(false)} /> : null}
      {/* Something happens with the phone even with the workspace hidden. */}
      {!wsOpen && phase.kind === 'ready' && ctl.task ? (
        <p className={styles.launchBlock} role="status">
          <Icon icon={Activity} size={14} /> {t('px.launch.working')}
        </p>
      ) : null}
    </section>
  );
}

function KeyDialog({ ctl, onClose }: { ctl: ReturnType<typeof usePixelSession>; onClose: () => void }) {
  const { t } = useWebI18n();
  const [key, setKey] = useState<PixelKey | null | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'forgetting' | 'forgotten' | 'failed'>('idle');
  const asked = useRef(false);
  if (!asked.current) {
    asked.current = true;
    void ctl.keyInfo().then(
      (k) => setKey(k),
      () => setKey(null),
    );
  }
  const forget = async () => {
    setState('forgetting');
    try {
      await ctl.forgetKey();
      setKey(null);
      setState('forgotten');
    } catch {
      setState('failed');
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && state !== 'forgetting' && onClose()} width="md">
      <ModalTitle className={styles.dialogTitle}>{t('px.key.title')}</ModalTitle>
      {key === undefined ? (
        <Working>{t('px.key.reading')}</Working>
      ) : key ? (
        <>
          <p className={styles.dialogBody}>{t('px.key.has')}</p>
          <div className={styles.fingerprint}>
            <span className={styles.fpLabel}>{t('px.open.fingerprint')}</span>
            <code className={styles.fpRows}>
              {fingerprintRows(key.fingerprint).map((row) => (
                <span key={row}>{row}</span>
              ))}
            </code>
          </div>
          <p className={styles.quiet}>{t('px.key.forgetLead')}</p>
        </>
      ) : (
        <p className={styles.dialogBody}>
          {state === 'forgotten' ? t('px.key.forgotten') : t('px.key.none')}
        </p>
      )}
      {state === 'failed' ? <Note tone="bad">{t('px.err.generic')}</Note> : null}
      <div className={styles.dialogActs}>
        <Button variant="secondary" onClick={onClose} disabled={state === 'forgetting'}>
          {t('px.close')}
        </Button>
        {key ? (
          <Button
            variant="primary"
            className={styles.dangerBtn}
            onClick={() => void forget()}
            disabled={state === 'forgetting'}
            aria-busy={state === 'forgetting' || undefined}
          >
            {t('px.key.forget')}
          </Button>
        ) : null}
      </div>
    </Modal>
  );
}
