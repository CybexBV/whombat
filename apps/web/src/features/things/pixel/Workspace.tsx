/**
 * The Pixel workspace: the request (this browser asks, the owner taps Allow on the Pixel), then the screen and the
 * tools side by side, or one at a time on a phone. Hiding it stops the screen but keeps the session for the time it
 * has left; Stop ends it. While Link Gateway is stopped only its repair and its checks are offered.
 */
import { Smartphone, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Modal, ModalTitle } from '../../../components/Modal';
import { Tabs } from '../../../components/Tabs';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { AppsTool } from './AppsTool';
import { Note, Working } from './bits';
import type { OpenStep, PixelEngine, PixelKey } from './engine';
import { FilesTool } from './FilesTool';
import { HardwareTool } from './HardwareTool';
import { APPROVAL_MS, clockOf, fingerprintRows, PIXEL_TOOLS, type PixelTool, toolAllowed } from './model';
import { NetworkTool } from './NetworkTool';
import { PackagesTool } from './PackagesTool';
import { PermissionsTool } from './PermissionsTool';
import styles from './Pixel.module.css';
import { ScreenStage } from './ScreenStage';
import type { ToolProps } from './toolProps';
import { UpdateTool } from './UpdateTool';
import type { EndWhy, PixelController, PixelPageRead } from './usePixelSession';
import { errorKey } from './words';

export const TOOL_WORDS: Record<PixelTool, WebMessageKey> = {
  screen: 'px.tool.screen',
  apps: 'px.tool.apps',
  files: 'px.tool.files',
  packages: 'px.tool.packages',
  update: 'px.tool.update',
  network: 'px.tool.network',
  permissions: 'px.tool.permissions',
  hardware: 'px.tool.hardware',
};

const END_WORDS: Record<EndWhy, WebMessageKey> = {
  stopped: 'px.end.stopped',
  expired: 'px.end.expired',
  key_deleted: 'px.end.keyDeleted',
  remote_closed: 'px.end.remote',
  transport_error: 'px.end.connection',
  open_failed: 'px.end.openFailed',
  refused: 'px.end.refused',
  pairing_changed: 'px.end.pairing',
  rights_lost: 'px.end.rights',
  gone: 'px.end.gone',
};

const STEP_ORDER: readonly OpenStep[] = ['key', 'connecting', 'approval'];
const STEP_WORDS: Record<OpenStep, WebMessageKey> = {
  key: 'px.open.key',
  asking: 'px.open.asking',
  connecting: 'px.open.connecting',
  authenticating: 'px.open.connecting',
  approval: 'px.open.approval',
};

const NARROW = '(max-width: 900px)';

const narrowQuery = () =>
  typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(NARROW) : null;

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => narrowQuery()?.matches ?? false);
  useEffect(() => {
    const q = narrowQuery();
    if (!q) return;
    const change = () => setNarrow(q.matches);
    q.addEventListener('change', change);
    return () => q.removeEventListener('change', change);
  }, []);
  return narrow;
}

export interface WorkspaceProps {
  open: boolean;
  ctl: PixelController;
  read: () => PixelPageRead;
  /** Changes with every page read. */
  pageStamp: number;
  timeZone: string;
  /** The connection's name, as the page shows it. */
  name: string;
  /** Whether a new request may be made now (for “Connect again”). */
  canAsk: boolean;
  /** The tool to show first; changes when the launcher opens a tile. */
  tool: PixelTool;
  onTool: (tool: PixelTool) => void;
  onHide: () => void;
}

export function Workspace(props: WorkspaceProps) {
  const { open, ctl, onHide } = props;
  const { t } = useWebI18n();
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onHide()}
      width="console"
      className={styles.workspace}
      onEscapeKeyDown={(e) => {
        // The screen has the keyboard: Esc is the phone's (it gives the keyboard back first).
        if (e.target instanceof HTMLCanvasElement) e.preventDefault();
      }}
    >
      <header className={styles.wsHead}>
        <span className={styles.wsMark} aria-hidden="true">
          <Icon icon={Smartphone} size={18} />
        </span>
        <div className={styles.wsTitle}>
          <ModalTitle className={styles.wsName}>{t('px.ws.title')}</ModalTitle>
          <span className={styles.wsKind}>{props.name}</span>
        </div>
        <div className={styles.wsEnd}>
          <SessionLine ctl={ctl} />
          {ctl.phase.kind === 'ready' ? (
            <Button size="sm" variant="secondary" onClick={() => void ctl.close('stopped')}>
              {t('px.stop')}
            </Button>
          ) : null}
          <button type="button" className={styles.wsClose} onClick={onHide} aria-label={t('px.ws.hide')}>
            <Icon icon={X} size={18} />
          </button>
        </div>
      </header>
      <WorkspaceBody {...props} />
    </Modal>
  );
}

/** “Connected · 8:12 left”, or where the request is. */
function SessionLine({ ctl }: { ctl: PixelController }) {
  const { t } = useWebI18n();
  const p = ctl.phase;
  if (p.kind === 'ready')
    return (
      <span className={styles.wsState} role="timer" aria-live="off">
        <span className={cx(styles.dot, styles.dotOk)} aria-hidden="true" />
        {ctl.remainingMs === null
          ? t('px.ws.connected')
          : t('px.ws.connectedLeft', { time: clockOf(ctl.remainingMs) })}
      </span>
    );
  if (p.kind === 'opening')
    return (
      <span className={styles.wsState}>
        <span className={cx(styles.dot, styles.dotWarn)} aria-hidden="true" />
        {t('px.ws.connecting')}
      </span>
    );
  return null;
}

function WorkspaceBody(props: WorkspaceProps) {
  const { ctl } = props;
  const { t } = useWebI18n();
  const p = ctl.phase;
  if (p.kind === 'opening')
    return <Opening step={p.step} pixelKey={p.key} since={p.approvalSince} ctl={ctl} />;
  if (p.kind === 'closing') return <Working>{t('px.ws.closing')}</Working>;
  if (p.kind === 'ended' || p.kind === 'idle') return <Ended {...props} />;
  const engine = ctl.engine();
  if (!engine) return null;
  return <Ready {...props} engine={engine} />;
}

function Opening({
  step,
  pixelKey,
  since,
  ctl,
}: {
  step: OpenStep;
  pixelKey: PixelKey | null;
  since: number | null;
  ctl: PixelController;
}) {
  const { t } = useWebI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [since]);
  const at = STEP_ORDER.indexOf(step === 'asking' ? 'key' : step === 'authenticating' ? 'connecting' : step);
  return (
    <div className={styles.opening}>
      <ol className={styles.openSteps} aria-label={t('px.open.steps')}>
        {STEP_ORDER.map((s, i) => (
          <li key={s} className={cx(styles.openStep, i < at && styles.openDone, i === at && styles.openNow)}>
            <span className={styles.openNum} aria-hidden="true">
              {i + 1}
            </span>
            <span>{t(STEP_WORDS[s])}</span>
            {i === at ? <span className={styles.srOnly}>{t('px.open.now')}</span> : null}
          </li>
        ))}
      </ol>
      {step === 'approval' ? (
        <div className={styles.approval} role="status">
          <h3>{t('px.open.tapTitle')}</h3>
          <p>{t('px.open.tapLead')}</p>
          {pixelKey ? (
            <div className={styles.fingerprint}>
              <span className={styles.fpLabel}>{t('px.open.fingerprint')}</span>
              <code className={styles.fpRows}>
                {fingerprintRows(pixelKey.fingerprint).map((row) => (
                  <span key={row}>{row}</span>
                ))}
              </code>
            </div>
          ) : null}
          <p className={styles.quiet}>{t('px.open.alwaysAllow')}</p>
          <div className={styles.approvalFoot}>
            <span className={styles.quietInline}>
              {since === null ? null : t('px.open.waits', { time: clockOf(since + APPROVAL_MS - now) })}
            </span>
            <Button variant="secondary" onClick={() => void ctl.close('stopped')}>
              {t('px.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.openWait}>
          <Working>{t(STEP_WORDS[step])}</Working>
          <Button variant="secondary" onClick={() => void ctl.close('stopped')}>
            {t('px.cancel')}
          </Button>
        </div>
      )}
    </div>
  );
}

function Ended({ ctl, canAsk, onHide }: WorkspaceProps) {
  const { t } = useWebI18n();
  const p = ctl.phase;
  const why: EndWhy = p.kind === 'ended' ? p.why : 'stopped';
  const code = p.kind === 'ended' ? p.code : null;
  const said = p.kind === 'ended' ? p.said : null;
  const detail =
    why === 'refused' && said
      ? said
      : (why === 'open_failed' || why === 'transport_error') && code
        ? t(errorKey(Object.assign(new Error(code), { name: 'PixelTransportError', code })))
        : null;
  const tone = why === 'stopped' || why === 'expired' ? 'info' : 'bad';
  return (
    <div className={styles.ended}>
      <Note tone={tone}>
        {t(END_WORDS[why])}
        {detail && detail !== t(END_WORDS[why]) ? <span className={styles.endDetail}>{detail}</span> : null}
      </Note>
      <div className={styles.actRow}>
        {canAsk ? (
          <Button variant="primary" onClick={() => void ctl.open()}>
            {t('px.connectAgain')}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onHide}>
          {t('px.close')}
        </Button>
      </div>
    </div>
  );
}

function Ready(props: WorkspaceProps & { engine: PixelEngine }) {
  const { ctl, engine, read, pageStamp, timeZone, tool, onTool } = props;
  const { t } = useWebI18n();
  const narrow = useNarrow();
  const p = ctl.phase;
  const [app, setApp] = useState<string | undefined>(undefined);
  const [showAsked, setShowAsked] = useState(0);
  if (p.kind !== 'ready') return null;
  const mode = p.mode;
  const screenOn = mode === 'normal';
  // The screen sits beside the tools on a wide window; on a phone it is one of the tabs.
  const tabs = PIXEL_TOOLS.filter((k) => toolAllowed(mode, k) && (narrow || k !== 'screen'));
  const fallback = tabs[0] ?? 'packages';
  const current: PixelTool = tabs.includes(tool) ? tool : fallback;

  const tp: ToolProps = {
    ctl,
    session: p.session,
    engine,
    mode,
    read,
    timeZone,
    go: (next, forApp) => {
      setApp(forApp);
      onTool(next);
    },
    showScreen: () => {
      if (narrow) onTool('screen');
      setShowAsked((n) => n + 1);
    },
  };

  let body: ReactNode = null;
  switch (current) {
    case 'apps':
      body = <AppsTool {...tp} />;
      break;
    case 'files':
      body = <FilesTool {...tp} />;
      break;
    case 'packages':
      body = <PackagesTool {...tp} app={app} />;
      break;
    case 'update':
      body = <UpdateTool {...tp} />;
      break;
    case 'network':
      body = <NetworkTool {...tp} />;
      break;
    case 'permissions':
      body = <PermissionsTool {...tp} />;
      break;
    case 'hardware':
      body = <HardwareTool {...tp} />;
      break;
    case 'screen':
      body = null;
  }

  const stage = screenOn ? (
    <ScreenStage session={p.session} read={read} pageStamp={pageStamp} showAsked={showAsked} />
  ) : null;

  return (
    <>
      {mode === 'offline' ? <Note tone="warn">{t('px.ws.offline')}</Note> : null}
      <div className={cx(styles.wsBody, screenOn && !narrow && styles.wsSplit)}>
        {!narrow && stage ? <div className={styles.wsScreen}>{stage}</div> : null}
        <div className={styles.wsTools}>
          <Tabs<PixelTool>
            tabs={tabs.map((k) => ({ key: k, label: t(TOOL_WORDS[k]) }))}
            value={current}
            onChange={(k) => {
              if (k !== 'packages') setApp(undefined);
              onTool(k);
            }}
            label={t('px.ws.tools')}
            idPrefix="px-tool"
            panelId="px-tool-panel"
            className={styles.wsTabs}
          />
          <div
            id="px-tool-panel"
            role="tabpanel"
            aria-labelledby={`px-tool-${current}`}
            className={styles.wsPanel}
          >
            {/* The screen stays mounted on a phone while a tool is in front, so it keeps streaming. */}
            {narrow && stage ? <div hidden={current !== 'screen'}>{stage}</div> : null}
            {body ? <div key={current}>{body}</div> : null}
          </div>
        </div>
      </div>
    </>
  );
}
