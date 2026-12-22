/**
 * Phone messages in a Home box's Settings on the web (Home API 2.8; docs/decisions/home.md), the person's own: this
 * browser on or off (only when they turn it on), their phones and browsers on the Home box with Remove, and what they
 * want to hear about. While the Home box's own Link is off the section says plainly that messages need it, and the
 * owner finds its switch on the same page. Beside the pages, `HomeNotifyBackground` gives the Home box this browser's
 * subscription again in each session and opens a tapped message where it belongs: from 2.30 an incident alert on its
 * own page. Quiet hours (2.30) sit with what the person hears about. Each phone or browser says which app gets the
 * messages when the Home box says so, and removing one other than this browser asks first, naming it and what stays.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  fillWords,
  type HomeNotifyDevice,
  type HomeNotifyHere,
  type HomeNotifyStopAsk,
  homeBoxPath,
  homeNotifyDeviceView,
  homeNotifyHereView,
  homeNotifyKinds,
  homeNotifyLinkLine,
  homeNotifyOffAsk,
  homeNotifyStopAsk,
  homeNotifyTestLine,
  homeNotifyTestSpoken,
  homeNotifyTwiceLine,
  homeNotifyWords,
  homePushArrived,
  homePushRest,
  homeQuietShown,
  type NotifySettings,
  resolveHomePushTap,
} from '@whombat/client/home-box-app';
import {
  seedHomeAlert,
  useHomeNotifyDevices,
  useHomeNotifyRemove,
  useHomeNotifySettings,
  useHomeNotifySettingsSet,
  useHomeNotifyTest,
  useHomePreviewChange,
} from '@whombat/client/home-box-app/react';
import { Bell } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import type { HomeBoxHere } from './context';
import n from './HomeNotify.module.css';
import { HomeQuietHoursRows } from './HomeQuietHours';
import {
  disableHomeWebPush,
  enableHomeWebPush,
  homeWebPushBlocked,
  homeWebPushOn,
  refreshHomeWebPush,
  takeHomePushTap,
} from './homeNotify';

/** Control's VAPID key, for a browser's messages from a Home box; absent where no control is behind the page. */
const HomePushKeyContext = createContext<(() => Promise<string | null>) | null>(null);
export const HomePushKeyProvider = HomePushKeyContext.Provider;

function useVapidKey(): string | null | undefined {
  const get = useContext(HomePushKeyContext);
  const [key, setKey] = useState<string | null | undefined>(get ? undefined : null);
  useEffect(() => {
    if (!get) return;
    let alive = true;
    get().then(
      (k) => alive && setKey(k),
      () => alive && setKey(null),
    );
    return () => {
      alive = false;
    };
  }, [get]);
  return key;
}

/** The person's own Phone messages section. */
export function HomeNotifySection({
  here,
  home,
  scope = 'alerts',
}: {
  here: HomeBoxHere;
  home: string;
  scope?: 'alerts' | 'web' | 'ios' | 'android';
}) {
  const { t, tag } = useWebI18n();
  const words = useMemo(() => homeNotifyWords(tag), [tag]);
  const toast = useToast();
  const ids = useId();
  const devices = useHomeNotifyDevices(here.app);
  const settings = useHomeNotifySettings(here.app);
  const setSettings = useHomeNotifySettingsSet(here.app);
  const remove = useHomeNotifyRemove(here.app);
  const browser = useBrowserHere(here);
  const link = settings.data?.link ?? devices.data?.link ?? true;
  const linkLine = homeNotifyLinkLine(link, { home, owner: here.role === 'owner' }, words);
  const view = homeNotifyHereView(browser.state, { device: 'browser', home }, words);
  const all = devices.data?.devices ?? [];
  const platform = { android: 'fcm', ios: 'apns', web: 'webpush', alerts: null }[scope];
  const rows = platform ? all.filter((device) => device.platform === platform) : all;
  const setPreview = useHomePreviewChange(here.app);
  const twice = homeNotifyTwiceLine(rows, words);
  // Another of the person's own listed rows, asked about before it stops; gone from the list, the question goes too and
  // never comes back by itself.
  const [asking, setAsking] = useState<string | null>(null);
  const [askFailed, setAskFailed] = useState(false);
  /** A switch asked about before it goes off. */
  const [turnOff, setTurnOff] = useState<ReturnType<typeof homeNotifyKinds>[number]['key'] | null>(null);
  const asked = rows.find((d) => d.way === asking && !d.thisOne) ?? null;
  useEffect(() => {
    if (asking && devices.data && !asked) setAsking(null);
  }, [asking, asked, devices.data]);
  const closeAsk = () => {
    setAsking(null);
    setAskFailed(false);
  };

  return (
    <section className={hb.card} aria-labelledby={`${ids}-title`} data-home-notify="">
      <div className={hb.head}>
        <span className={hb.tile} aria-hidden="true">
          <Icon icon={Bell} size={18} />
        </span>
        <span className={hb.headText}>
          <h2 id={`${ids}-title`} className={hb.headTitle}>
            {t('homeSettings.delivery')}
          </h2>
          {scope === 'alerts' ? (
            <small className={hb.headMeta}>{fillWords(words.lead, { home })}</small>
          ) : null}
        </span>
      </div>
      {linkLine ? (
        <p className={n.linkOff} data-home-notify-link-off="">
          {here.role === 'owner' ? (
            <>
              {t('homeSettings.linkOff')}{' '}
              <Link to="." search={{ section: 'connections' } as never}>
                {t('homeSettings.linked')}
              </Link>
            </>
          ) : (
            linkLine
          )}
        </p>
      ) : null}
      <dl className={hb.rows}>
        {scope === 'web' ? (
          <div className={cx(hb.row, hb.switchRow)} data-home-notify-row="here">
            <dt id={`${ids}-here`} className={hb.rowLabel}>
              {view.label}
            </dt>
            <dd className={hb.rowText} aria-live="polite">
              {view.line}
            </dd>
            <Toggle
              checked={view.on}
              disabled={browser.busy || browser.blocked !== null}
              aria-labelledby={`${ids}-here`}
              onCheckedChange={(next) => void browser.set(next).catch(() => toast.show(words.line.failed))}
              data-home-notify-here=""
            />
          </div>
        ) : null}
        {scope === 'web' && homeNotifyTestSpoken(here.version) ? (
          <TestRow here={here} words={words} browser={browser} />
        ) : null}
        <div className={hb.row} data-home-notify-row="devices">
          <dt className={hb.rowLabel} id={`${ids}-devices`}>
            {platform ? t('homeSettings.devicesLabel') : words.devices}
          </dt>
          <dd className={hb.rowText}>
            {rows.length === 0 ? (
              devices.isError ? (
                words.line.failed
              ) : !devices.data ? null : platform ? (
                t('homeSettings.empty')
              ) : (
                words.devicesNone
              )
            ) : (
              <ul className={n.devices} aria-labelledby={`${ids}-devices`}>
                {rows.map((d) => (
                  <DeviceRow
                    key={d.way}
                    device={d}
                    home={home}
                    tag={tag}
                    words={words}
                    busy={remove.isPending || setPreview.isPending}
                    onPreview={(enabled) =>
                      setPreview.mutate(
                        { way: d.way, enabled },
                        { onError: () => toast.show(words.setFailed) },
                      )
                    }
                    onRemove={() => {
                      if (!d.thisOne) {
                        setAskFailed(false);
                        setAsking(d.way);
                        return;
                      }
                      remove.mutate(
                        {},
                        {
                          onSuccess: () => void browser.forget(),
                          onError: () => toast.show(words.removeFailed),
                        },
                      );
                    }}
                  />
                ))}
              </ul>
            )}
            {rows.some((d) => d.previews !== undefined) ? (
              <p className={n.twice}>{t('homeSettings.previewHint')}</p>
            ) : null}
            {twice ? (
              <p className={n.twice} data-home-notify-twice="">
                {twice}
              </p>
            ) : null}
          </dd>
        </div>
        {scope === 'alerts' && settings.data
          ? homeNotifyKinds(home, words, settings.data).map((kind) => (
              <SettingRow
                key={kind.key}
                id={`${ids}-${kind.key}`}
                title={kind.title}
                line={kind.line}
                checked={(settings.data as NotifySettings)[kind.key] ?? false}
                onChange={(next) => {
                  if (homeNotifyOffAsk(kind.key, next, words)) setTurnOff(kind.key);
                  else
                    setSettings.mutate({ [kind.key]: next }, { onError: () => toast.show(words.setFailed) });
                }}
                name={kind.key}
              />
            ))
          : null}
        {/* Quiet hours, from 2.30: the person's own window, in their own time zone. */}
        {scope === 'alerts' && settings.data && homeQuietShown(here.version, settings.data) ? (
          <HomeQuietHoursRows here={here} home={home} quiet={settings.data.quiet ?? null} />
        ) : null}
      </dl>
      <StopDialog
        ask={asked ? homeNotifyStopAsk(asked, home, words) : null}
        busy={remove.isPending}
        error={askFailed ? words.removeFailed : null}
        onClose={closeAsk}
        onConfirm={() => {
          if (!asked) return;
          setAskFailed(false);
          remove.mutate({ way: asked.way }, { onSuccess: closeAsk, onError: () => setAskFailed(true) });
        }}
      />
      <StopDialog
        ask={turnOff ? homeNotifyOffAsk(turnOff, false, words) : null}
        busy={setSettings.isPending}
        error={null}
        onClose={() => setTurnOff(null)}
        onConfirm={() => {
          if (!turnOff) return;
          setSettings.mutate(
            { [turnOff]: false },
            { onSettled: () => setTurnOff(null), onError: () => toast.show(words.setFailed) },
          );
        }}
      />
    </section>
  );
}

/** One message to this browser alone, to hear whether it rings; it arrived only once this browser showed it. */
function TestRow({
  here,
  words,
  browser,
}: {
  here: HomeBoxHere;
  words: ReturnType<typeof homeNotifyWords>;
  browser: ReturnType<typeof useBrowserHere>;
}) {
  const toast = useToast();
  const id = useId();
  const { test, send } = useHomeNotifyTest(here.app, here.box);
  const line = homeNotifyTestLine(test, 'browser', words);
  useEffect(() => {
    const worker = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    const heard = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; ref?: unknown } | null;
      if (data?.type === 'shown' && typeof data.ref === 'string') homePushArrived(data.ref);
    };
    worker?.addEventListener?.('message', heard);
    return () => worker?.removeEventListener?.('message', heard);
  }, []);
  return (
    <div className={hb.row} data-home-notify-row="test">
      <dt id={id} className={hb.rowLabel}>
        {words.test.title.browser}
      </dt>
      <dd className={hb.rowText}>
        {words.test.line}
        <p
          role={line?.bad ? 'alert' : 'status'}
          className={line ? n.twice : undefined}
          data-home-notify-test={test.status}
        >
          {line?.text}
        </p>
        <div className={n.testActions}>
          <Button
            size="lg"
            disabled={test.status === 'sending' || here.state.phase !== 'open'}
            onClick={() => void send()}
          >
            {test.status === 'idle' ? words.test.go : words.test.again}
          </Button>
          {line?.turnOn ? (
            <Button
              variant="primary"
              size="lg"
              disabled={browser.busy || browser.blocked !== null}
              onClick={() => void browser.set(true).catch(() => toast.show(words.line.failed))}
            >
              {words.test.turnOn}
            </Button>
          ) : null}
        </div>
      </dd>
    </div>
  );
}

/** Asked before another of the person's phones or browsers stops getting the Home box's messages. */
function StopDialog({
  ask,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  ask: HomeNotifyStopAsk | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={ask !== null}
      onOpenChange={(next) => !next && !busy && onClose()}
      padded={false}
      className={n.dialog}
    >
      {ask ? (
        <div data-home-notify-stop="">
          <ModalTitle className={n.dialogTitle}>{ask.title}</ModalTitle>
          <ModalDescription className={n.dialogLine}>{ask.line}</ModalDescription>
          {error ? (
            <p className={n.dialogError} role="alert">
              {error}
            </p>
          ) : null}
          <div className={n.dialogActions}>
            <ModalClose asChild>
              <Button size="lg" className={n.dialogButton} disabled={busy}>
                {ask.cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              className={cx(n.dialogButton, n.dangerFill)}
              disabled={busy}
              onClick={onConfirm}
              data-home-notify-stop-go=""
            >
              {ask.go}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

function DeviceRow({
  device,
  home,
  tag,
  words,
  busy,
  onRemove,
  onPreview,
}: {
  device: HomeNotifyDevice;
  home: string;
  tag: string | undefined;
  words: ReturnType<typeof homeNotifyWords>;
  busy: boolean;
  onRemove: () => void;
  onPreview: (enabled: boolean) => void;
}) {
  const { t } = useWebI18n();
  const nameId = useId();
  const date = new Date(device.since).toLocaleDateString(tag, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const view = homeNotifyDeviceView(device, { home, date }, words);
  return (
    <li
      className={n.device}
      data-home-notify-device={device.way}
      data-home-notify-app={view.app ?? undefined}
    >
      <span className={n.deviceMain}>
        <span className={n.deviceName} id={nameId}>
          {device.name}
          {view.here ? <span className={hb.chip}>{view.here}</span> : null}
        </span>
        <span className={n.deviceMeta}>{view.meta}</span>
        {device.previews !== undefined ? (
          <span className={n.preview}>
            <Toggle
              aria-labelledby={`${nameId} ${nameId}-preview`}
              checked={device.previews}
              disabled={busy}
              onCheckedChange={onPreview}
            />
            <span id={`${nameId}-preview`}>{t('homeSettings.preview')}</span>
          </span>
        ) : null}
      </span>
      <Button
        size="sm"
        disabled={busy}
        aria-label={view.removeLabel}
        onClick={onRemove}
        data-home-notify-remove=""
      >
        {words.remove}
      </Button>
    </li>
  );
}

function SettingRow({
  id,
  title,
  line,
  checked,
  onChange,
  name,
}: {
  id: string;
  title: string;
  line: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  name: string;
}) {
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-notify-row={name}>
      <dt id={id} className={hb.rowLabel}>
        {title}
      </dt>
      <dd className={hb.rowText}>{line}</dd>
      <Toggle
        checked={checked}
        aria-labelledby={id}
        onCheckedChange={onChange}
        data-home-notify-setting={name}
      />
    </div>
  );
}

/** This browser with the Home box: whether it is on, and turning it on (the browser's question) or off. */
function useBrowserHere(here: HomeBoxHere) {
  const vapid = useVapidKey();
  const blocked = vapid === undefined ? null : homeWebPushBlocked(vapid !== null);
  const [state, setState] = useState<HomeNotifyHere>({ status: 'off' });
  const [busy, setBusy] = useState(false);
  const devices = useHomeNotifyDevices(here.app);
  const thisOne = devices.data?.devices.find((d) => d.thisOne);
  useEffect(() => {
    let alive = true;
    void homeWebPushOn(here.box).then((on) => {
      if (!alive) return;
      setState(on ? { status: 'on', registered: thisOne?.registered ?? false } : { status: 'off' });
    });
    return () => {
      alive = false;
    };
  }, [here.box, thisOne?.registered]);
  const shown: HomeNotifyHere = blocked && state.status !== 'on' ? { status: blocked } : state;
  return {
    state: busy && state.status !== 'on' ? ({ status: 'registering' } as const) : shown,
    busy,
    blocked: state.status === 'on' ? null : blocked,
    async set(on: boolean) {
      setBusy(true);
      try {
        if (on) {
          if (!vapid) throw new Error('no key');
          const out = await enableHomeWebPush({ app: here.app, box: here.box, vapidKey: vapid });
          setState({ status: 'on', registered: out.registered });
        } else {
          await disableHomeWebPush(here.app, here.box);
          setState({ status: 'off' });
        }
      } catch (error) {
        const denied = typeof Notification !== 'undefined' && Notification.permission === 'denied';
        setState(denied ? { status: 'denied' } : { status: 'failed' });
        throw error;
      } finally {
        setBusy(false);
        void devices.refetch();
      }
    },
    /** Removed from the list as this one: the browser forgets it too. */
    async forget() {
      await disableHomeWebPush(null, here.box);
      setState({ status: 'off' });
    },
  };
}

/**
 * While a Home box's pages are open: this browser's subscription goes to the Home box again in each session (a new
 * endpoint, or its own Link turned on since), and a tapped message waiting for this Home box opens where it belongs.
 */
export function HomeNotifyBackground({ here }: { here: HomeBoxHere }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { app, box, connection } = here;
  const api = here.state.phase === 'open' ? here.state.api : null;
  const session = api ? connection.session() : null;
  const latest = useRef({ navigate, qc });
  latest.current = { navigate, qc };
  // The session the subscription and the tap were given in, and whether these pages still show it. React running the
  // effect again for that session (Strict Mode, or new props) keeps it, so the tap is taken and opened only once.
  const given = useRef<{ session: object; box: string; shown: boolean } | null>(null);
  useEffect(() => {
    if (!session || connection.session() !== session) return;
    const known = given.current;
    const mine = known?.session === session && known.box === box ? known : { session, box, shown: true };
    mine.shown = true;
    if (mine !== known) {
      given.current = mine;
      void refreshHomeWebPush(app, box).catch(() => {});
      const tap = takeHomePushTap(box);
      // From 2.30 an automation's message may be an incident alert: opened once here, and its page reads what it said.
      const address = window.location.href;
      if (tap)
        void resolveHomePushTap(app, tap, api).then(({ place, opened }) => {
          // A late answer opens nothing once the person left these pages or the session it was asked in ended.
          if (!mine.shown || connection.session() !== session || window.location.href !== address) return;
          if (place.to === 'alert') seedHomeAlert(latest.current.qc, place.ref, opened);
          // The alarm's and the detectors' cards are on Home, below the rooms: the page scrolls to the one it is about.
          const hash = place.to === 'alarm' || place.to === 'safety' ? { hash: `home-${place.to}` } : {};
          void latest.current.navigate({
            to: homeBoxPath(box, homePushRest(place)),
            ...hash,
            replace: true,
          } as never);
        });
    }
    return () => {
      mine.shown = false;
    };
  }, [session, api, app, box, connection]);
  return null;
}
