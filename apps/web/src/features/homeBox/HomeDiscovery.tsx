/**
 * First-run and on-demand network discovery on the web (Home API 2.6, HOM-144): scans the home LAN passively (plus
 * bounded KNX search), highlights Home Assistant when spotted, groups supported devices by vendor logo with batch
 * "Add all", gives clear guidance for sleeping Shellys/KNX/Victron, and offers a single-IP "Add by IP address" test.
 */
import { Link } from '@tanstack/react-router';
import {
  formatHomeKind,
  formatHomeMaker,
  type HomeViewOptions,
  homeBoxErrorText,
  homeSince,
  type Maker,
  type PlainDeviceKind,
} from '@whombat/client/home-box';
import {
  type ConnectorDirectoryAction,
  calledWords,
  connectorDirectoryWords,
  type DiscoveredDevice,
  discoveryBulkAddable,
  discoveryNeedText,
  fillWords,
  groupDiscoveredForTeaching,
  type HomeTeaching,
  homeBrandLabel,
  homeChannelSetupMayAsk,
  homeChannelSetupOffered,
  homeChannelsWords,
  homeDeviceSetupSpoken,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  manualProbeProblemText,
  plainDeviceKind,
  readHomeDiscovery,
  type ShellyGeneration,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  useHomeDiscovery,
  useHomeDiscoveryAdd,
  useHomeDiscoveryAddManual,
  useHomeDiscoveryIgnore,
} from '@whombat/client/home-box-app/react';
import { Check, ChevronDown, ChevronRight, Copy, Plug, Plus, Radar, RefreshCw } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { AddDeviceCard, HomeWizardHelp } from './HomeAddDevice';
import { HomeBrandMark } from './HomeBrandMark';
import ds from './HomeDiscovery.module.css';
import hs from './HomeSection.module.css';
import { TeachingEntry } from './HomeTeaching';

export const SHELLY_KINDS: readonly PlainDeviceKind[] = [
  'power',
  'light',
  'sensor',
  'contact',
  'energy',
  'blind',
  'button',
];
/** A built-in family added by its address; a connector's device comes through a connector instead. */
type ManualMaker = Exclude<Maker, 'connector'>;

const MANUAL_MAKERS: readonly ManualMaker[] = [
  'menerga',
  'shelly',
  'victron',
  'charger',
  'knx',
  'homewizard',
];
const ADD_BATCH_MAX = 32;

type Rooms = readonly { id: string; name: string }[];
type Choose = (action: ConnectorDirectoryAction) => void;

// Identity and the expected step must still match when the person presses Add.
function sameDevice(a: DiscoveredDevice, b: DiscoveredDevice) {
  return (
    a.id === b.id &&
    a.category === b.category &&
    a.brand === b.brand &&
    a.via === b.via &&
    a.generation === b.generation &&
    a.deviceKind === b.deviceKind &&
    a.maker === b.maker &&
    a.name === b.name &&
    a.address === b.address &&
    a.hardwareId === b.hardwareId &&
    a.model === b.model &&
    a.port === b.port &&
    a.needs === b.needs &&
    a.state === b.state &&
    a.support === b.support &&
    !b.existingDevice
  );
}

/** Whether these are still what the person saw: true, why not in words, or null once they left the page. */
export function useAddReview(here: HomeBoxHere) {
  const { t } = useWebI18n();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return async (items: DiscoveredDevice[]) => {
    const valid = here.app.reviewSession?.();
    if (!active.current || !valid?.()) return null;
    const fresh = await readHomeDiscovery(here.app, false);
    if (!active.current || !valid()) return null;
    return items.every((item) => fresh.items.some((row) => sameDevice(item, row)))
      ? true
      : t('homeSettings.deviceChange');
  };
}

function formRoutes(d: ConnectorDirectory) {
  const choices: Parameters<typeof AddDeviceCard>[0]['choices'] = {};
  let knx = false;
  for (const action of [...d.shortcuts, ...d.families.flatMap((f) => f.actions)]) {
    if (action.kind === 'device') choices[action.maker] = action;
    if (action.kind === 'hue') choices.hue = action;
    if (action.kind === 'knx') knx = true;
  }
  return { choices, knx };
}

/** This is also the old /discover page. Opening it reads the last list and never starts a scan. */
export function DiscoveryPage({
  here,
  d,
  choose,
  teaching,
  rooms,
  o,
  back,
  banner,
}: {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  choose: Choose;
  teaching: HomeTeaching | null;
  rooms: Rooms;
  o: HomeViewOptions;
  back: ReactNode;
  banner: ReactNode;
}) {
  const { app: appApi, base } = here;
  const toast = useToast();
  const { t } = useWebI18n();
  const dw = homeDiscoveryWords(o.locale);
  const [showIgnored, setShowIgnored] = useState(false);
  const query = useHomeDiscovery(appApi, showIgnored);
  const add = useHomeDiscoveryAdd(appApi);
  const ignore = useHomeDiscoveryIgnore(appApi);
  const list = query.data ?? null;
  const { choices, knx } = formRoutes(d);
  const routes = new Map([...d.found, ...d.families.flatMap((f) => f.found)].map((f) => [f.item.id, f]));
  const route = (item: DiscoveredDevice) => {
    const found = routes.get(item.id);
    return found && sameDevice(item, found.item) && item.state !== 'ignored' ? found.action : null;
  };
  // A learnable device used to be grouped with unsupported brands. It needs a question of its own.
  const canTeach = teaching !== null;
  const { grouped, learnable: candidates } = useMemo(
    () => groupDiscoveredForTeaching(list?.items ?? [], canTeach),
    [list?.items, canTeach],
  );
  const learnable = candidates.filter((item) => route(item)?.kind === 'teach');
  const loadError = query.error;
  // Signed downloads still have the older 'unsupported' discovery category. The live action,
  // never the brand, determines whether there is an installation to review.
  const signed = grouped.unsupported.filter((item) => route(item)?.kind === 'install');
  const unsupported = grouped.unsupported.filter((item) => route(item)?.kind !== 'install');
  const found =
    grouped.supported.reduce((sum, g) => sum + g.items.length, 0) + learnable.length + signed.length;

  const [selection, setSelection] = useState<Record<string, DiscoveredDevice | undefined>>({});
  const checkReview = useAddReview(here);
  const [checking, setChecking] = useState(false);
  const [roomByItem, setRoomByItem] = useState<Record<string, string>>({});
  const [kindByItem, setKindByItem] = useState<Record<string, PlainDeviceKind>>({});
  const [passwordByItem, setPasswordByItem] = useState<
    Record<string, { item: DiscoveredDevice; password: string } | undefined>
  >({});
  // A refresh can give a device a different address. Never carry a password over to a changed row.
  const passwordFor = (item: DiscoveredDevice) => {
    const saved = passwordByItem[item.id];
    return saved && sameDevice(saved.item, item) ? saved.password : '';
  };
  const changePassword = (item: DiscoveredDevice, password: string) =>
    setPasswordByItem((prev) => ({ ...prev, [item.id]: password ? { item, password } : undefined }));
  const [copiedPush, setCopiedPush] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const canAdd = here?.state.phase === 'open' && homeDeviceSetupSpoken(here.state.api);
  // The owner's own MQTT and ESPHome devices (2.25) are added on their own page, previewed against each budget.
  const pushEntry =
    here.state.phase === 'open' &&
    homeChannelSetupOffered(here.version, here.role) &&
    homeChannelSetupMayAsk({ role: here.role, route: here.state.route, connected: true })
      ? homeChannelsWords(o.locale).entry
      : null;

  // The ordinary bulk endpoint must never stand in for guided pairing, installation or teaching.
  const selectable = (item: DiscoveredDevice) =>
    discoveryBulkAddable(item) &&
    (!item.support || item.support === 'built_in') &&
    !(knx && item.maker === 'knx') &&
    route(item)?.kind === 'discovery';
  const isSelected = (item: DiscoveredDevice) => {
    const selected = selection[item.id];
    return !!selected && sameDevice(selected, item);
  };
  const selectedItems = grouped.supported.flatMap((g) =>
    g.items.filter((item) => selectable(item) && isSelected(item)),
  );

  const toggleItem = (item: DiscoveredDevice) => {
    const next = !isSelected(item);
    setSelection((prev) => ({ ...prev, [item.id]: next ? item : undefined }));
    if (!next) changePassword(item, '');
  };

  const handleAddSelected = async () => {
    if (selectedItems.length === 0 || checking || add.isPending) return;
    setChecking(true);
    const valid = appApi.reviewSession?.();
    setPasswordByItem({});
    let totalAdded = 0;
    let knxTouched = false;
    const seenNeeds = new Set<string>();
    const attentionNeeds: DiscoveredDevice['needs'][] = [];
    try {
      const ok = await checkReview(selectedItems);
      if (ok !== true) {
        if (ok) {
          toast.show(ok);
          d.refresh();
          void query.refetch();
        }
        return;
      }
      for (let i = 0; i < selectedItems.length; i += ADD_BATCH_MAX) {
        if (!valid?.()) return;
        const chunk = selectedItems.slice(i, i + ADD_BATCH_MAX);
        if (chunk.some((c) => c.maker === 'knx')) knxTouched = true;
        const res = await add.mutateAsync({
          items: chunk.map((item) => ({
            id: item.id,
            ...(roomByItem[item.id] ? { room: roomByItem[item.id] } : {}),
            ...(kindByItem[item.id] ? { kind: kindByItem[item.id] } : {}),
            ...(passwordFor(item) ? { password: passwordFor(item) } : {}),
          })),
        });
        totalAdded += res.added.length;
        for (const note of res.needsAttention) {
          if (!seenNeeds.has(note.need)) {
            seenNeeds.add(note.need);
            attentionNeeds.push(note.need);
          }
        }
      }
      setSelection({});
      d.refresh();
      if (totalAdded > 0) {
        toast.show(dw.added(totalAdded));
      } else if (knxTouched && attentionNeeds.length === 0) {
        toast.show(dw.knxConfigured);
      }
      for (const need of attentionNeeds) {
        if (need) toast.show(discoveryNeedText(need, o.locale));
      }
    } catch (err) {
      toast.show(homeBoxErrorText(err, { locale: o.locale }));
    } finally {
      setChecking(false);
    }
  };

  const copyPushUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPush(true);
      setTimeout(() => setCopiedPush(false), 2000);
    } catch {
      // Clipboard unavailable.
    }
  };

  const actionFor = (item: DiscoveredDevice) => {
    // An imported KNX interface is already connected. It can still have no lights mapped.
    const action =
      item.maker === 'knx' && item.state === 'added'
        ? d.families.find((f) => f.maker === 'knx')?.actions.find((a) => a.kind === 'knx')
        : route(item);
    if (!action || action.kind === 'discovery' || action.kind === 'teach') return null;
    return {
      label: item.maker === 'hue' ? homeDeviceSetupWords(o.locale).hue.pair : action.label,
      guided: action.kind === 'knx',
      run: () => choose(action),
    };
  };

  const discovered = (item: DiscoveredDevice) => (
    <DiscoveredRow
      key={item.id}
      item={item}
      canSelect={selectable(item)}
      checked={isSelected(item)}
      onToggle={() => toggleItem(item)}
      rooms={rooms}
      room={roomByItem[item.id] ?? ''}
      onRoom={(r) => setRoomByItem((prev) => ({ ...prev, [item.id]: r }))}
      kind={kindByItem[item.id] ?? plainDeviceKind(item.deviceKind, 'power')}
      onKind={(k) => setKindByItem((prev) => ({ ...prev, [item.id]: k }))}
      password={passwordFor(item)}
      onPassword={(p) => changePassword(item, p)}
      onIgnore={() => {
        if (isSelected(item)) toggleItem(item);
        else changePassword(item, '');
        ignore.mutate(
          { id: item.id, ignored: item.state !== 'ignored' },
          {
            onSuccess: d.refresh,
            onError: (err) => toast.show(homeBoxErrorText(err, { locale: o.locale })),
          },
        );
      }}
      locale={o.locale}
      review={actionFor(item)}
    />
  );
  return (
    <>
      {back}
      <div className={hs.top}>
        <h1 className={cx(hs.title, hs.titleSmall)} tabIndex={-1}>
          {dw.foundTitle}
        </h1>
        <div className={hs.acts}>
          <Button
            variant="secondary"
            size="sm"
            disabled={!d.canScan || d.scanning || checking || add.isPending}
            onClick={() => void d.scan()}
            data-home-discovery-scan=""
          >
            <Icon icon={RefreshCw} size={15} />
            {d.scanning ? dw.scanning : dw.scanAgain}
          </Button>
          {selectedItems.length > 0 ? (
            <Button
              variant="primary"
              size="sm"
              disabled={checking || add.isPending || d.scanning}
              onClick={() => void handleAddSelected()}
              data-home-discovery-add-all=""
            >
              <Icon icon={Check} size={15} />
              {add.isPending ? dw.adding : dw.addSelected(selectedItems.length)}
            </Button>
          ) : null}
        </div>
      </div>
      <p className={hs.sub}>
        {dw.subtitle}{' '}
        {list?.lastScanAt
          ? fillWords(dw.lastScan, { when: homeSince(list.lastScanAt, o) })
          : t('homeSettings.noScan')}
      </p>
      {d.scanFailed && (
        <p role="alert" className={ds.feedbackWarn}>
          {dw.scanFailed}
        </p>
      )}

      <div className={cx(hs.body, ds.stack)} data-home-discovery="">
        {/* The look on the network and what it found, said as it happens: the cards below come without a word. */}
        <p className={ds.srOnly} role="status" data-home-discovery-said="">
          {d.scanning
            ? dw.scanning
            : !list || loadError
              ? ''
              : found > 0
                ? dw.groupCount(found)
                : grouped.homeAssistants.length === 0
                  ? dw.empty
                  : ''}
        </p>
        {banner}
        {teaching ? <TeachingEntry teaching={teaching} items={learnable} /> : null}

        {canAdd && Object.keys(choices).length > 0 && (
          <AddDeviceCard o={o} choices={choices} choose={choose} />
        )}

        {d.scanning && !list ? (
          <section className={cx(ds.card, ds.cardPad)}>
            <div className={ds.banner}>
              <span className={ds.brandTile} aria-hidden="true">
                <Icon icon={Radar} size={18} />
              </span>
              <div className={ds.bannerText}>
                <h2>{dw.scanning}</h2>
              </div>
            </div>
          </section>
        ) : null}

        {loadError ? (
          <section className={cx(ds.card, ds.cardPad)} role="alert">
            <p className={ds.feedbackWarn}>{homeBoxErrorText(loadError, { locale: o.locale })}</p>
          </section>
        ) : null}

        {pushEntry ? (
          <section className={ds.card} data-home-discovery-push="">
            <div className={ds.banner}>
              <span className={ds.brandTile} aria-hidden="true">
                <Icon icon={Plug} size={18} />
              </span>
              <div className={ds.bannerText}>
                <h2>{pushEntry.push}</h2>
                <p>{pushEntry.pushLine}</p>
              </div>
              <Link to={`${base}/channels` as never} search={{ push: true } as never} className={hs.btn}>
                {pushEntry.pushOpen}
              </Link>
            </div>
          </section>
        ) : null}

        {grouped.homeAssistants.map((ha) => (
          <section key={ha.id} className={ds.card} data-home-discovery-ha="">
            <div className={ds.banner}>
              <HomeBrandMark brand="home-assistant" size={20} tile />
              <div className={ds.bannerText}>
                <h2>{dw.haBannerTitle}</h2>
                <p>
                  {dw.haBannerBody} ({ha.address}
                  {ha.model ? ` · ${ha.model}` : ''})
                </p>
              </div>
              <Link to={`${base}/migrate` as never} className={hs.btn}>
                {dw.haBannerAction}
              </Link>
            </div>
          </section>
        ))}

        {signed.length > 0 && (
          <section className={ds.card} data-home-discovery-ready="">
            <div className={ds.groupHead}>
              <div>
                <h2 className={ds.groupTitle}>{connectorDirectoryWords(o.locale).origin.catalog}</h2>
                <p className={ds.groupMeta}>{connectorDirectoryWords(o.locale).note.ready}</p>
              </div>
            </div>
            {signed.map(discovered)}
          </section>
        )}

        {grouped.supported.map((group) => (
          <section key={group.brand} className={ds.card} data-home-discovery-group={group.brand}>
            <div className={ds.groupHead}>
              <HomeBrandMark
                brand={group.brand}
                maker={group.maker}
                called={calledWords(group.items)}
                size={20}
                tile
              />
              <div>
                <h2 className={ds.groupTitle}>{group.label}</h2>
                <span className={ds.groupMeta}>{dw.groupCount(group.items.length)}</span>
              </div>
            </div>
            {group.items.map(discovered)}
          </section>
        ))}

        {!d.scanning &&
        !loadError &&
        learnable.length === 0 &&
        signed.length === 0 &&
        grouped.supported.length === 0 &&
        grouped.homeAssistants.length === 0 ? (
          <section className={cx(ds.card, ds.cardPad)}>
            <p className={ds.muted}>{dw.empty}</p>
          </section>
        ) : null}

        {list?.shellyPushUrl ? (
          <section className={cx(ds.card, ds.cardPad)}>
            <div className={ds.bannerText}>
              <h3>{dw.sleepingTitle}</h3>
              <p>{dw.sleepingHint}</p>
              <div className={ds.codeRow}>
                <code className={ds.codePill}>{list.shellyPushUrl}</code>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void copyPushUrl(list.shellyPushUrl as string)}
                >
                  <Icon icon={copiedPush ? Check : Copy} size={14} />
                  {copiedPush ? dw.copied : dw.copyUrl}
                </Button>
              </div>
            </div>
          </section>
        ) : null}

        <section className={ds.card}>
          <button
            type="button"
            className={ds.foldBtn}
            aria-expanded={showManual}
            onClick={() => setShowManual((v) => !v)}
            data-home-discovery-manual-toggle=""
          >
            <span className={ds.fieldInline}>
              <Icon icon={Plus} size={16} />
              {dw.manualToggle}
            </span>
            <Icon icon={showManual ? ChevronDown : ChevronRight} size={16} />
          </button>
          {showManual ? (
            <ManualAddForm
              appApi={appApi}
              rooms={rooms}
              locale={o.locale}
              knxGuided={knx}
              homeWizard={canAdd}
              saved={d.refresh}
            />
          ) : null}
        </section>

        {unsupported.length > 0 ? (
          <section className={ds.card} data-home-discovery-unsupported="">
            <button
              type="button"
              className={ds.foldBtn}
              aria-expanded={showUnsupported}
              onClick={() => setShowUnsupported((v) => !v)}
            >
              <span>
                {dw.unsupportedTitle} · {dw.unsupportedCount(unsupported.length)}
              </span>
              <Icon icon={showUnsupported ? ChevronDown : ChevronRight} size={16} />
            </button>
            {showUnsupported
              ? unsupported.map((item) => (
                  <div key={item.id} className={ds.itemRow}>
                    <HomeBrandMark brand={item.brand} called={calledWords([item])} size={18} tile />
                    <div className={ds.itemInfo}>
                      <span className={ds.itemName}>{item.name}</span>
                      <span className={ds.itemSub}>
                        {homeBrandLabel(item.brand)} · {item.address}
                      </span>
                    </div>
                  </div>
                ))
              : null}
          </section>
        ) : null}

        <div className={ds.actionsBar}>
          <label className={ds.fieldInline}>
            <input type="checkbox" checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} />
            {dw.showIgnored}
          </label>
        </div>
      </div>
    </>
  );
}

function DiscoveredRow({
  item,
  checked,
  onToggle,
  rooms,
  room,
  onRoom,
  kind,
  onKind,
  password,
  onPassword,
  onIgnore,
  canSelect,
  review,
  locale,
}: {
  item: DiscoveredDevice;
  checked: boolean;
  onToggle?: () => void;
  canSelect: boolean;
  rooms: readonly { id: string; name: string }[];
  room: string;
  onRoom: (room: string) => void;
  kind: PlainDeviceKind;
  onKind: (kind: PlainDeviceKind) => void;
  password: string;
  onPassword: (password: string) => void;
  onIgnore?: () => void;
  review?: { label: string; guided: boolean; run: () => void } | null;
  locale?: string | null;
}) {
  const dw = homeDiscoveryWords(locale);
  // Every row has the same fields and buttons: each is named after its device too, so a screen reader knows whose.
  const id = useId();
  const nameId = `${id}-name`;
  const named = (label: string) => `${id}-${label} ${nameId}`;
  const info = (
    <span className={ds.itemInfo}>
      <span id={nameId} className={ds.itemName}>
        {item.name}
      </span>
      <span className={ds.itemSub}>
        {[item.model, item.address, item.generation ? `Gen ${item.generation}` : null]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {item.needs && !review?.guided ? (
        <span className={ds.itemNeed}>{discoveryNeedText(item.needs, locale)}</span>
      ) : null}
      {item.needs === 'enable_local_api' ? <HomeWizardHelp o={{ locale }} /> : null}
    </span>
  );
  return (
    <div className={ds.itemRow} data-home-discovered={item.id}>
      {canSelect && onToggle ? (
        <label className={ds.itemCheck}>
          <input type="checkbox" checked={checked} onChange={onToggle} />
          {info}
        </label>
      ) : (
        <div className={ds.itemCheck}>{info}</div>
      )}
      <div className={ds.itemControls}>
        {canSelect && item.maker === 'shelly' ? (
          <>
            <span id={`${id}-kind`} hidden>
              {dw.manage.deviceKind}
            </span>
            <select
              className={ds.select}
              value={kind}
              aria-labelledby={named('kind')}
              onChange={(e) => onKind(e.target.value as PlainDeviceKind)}
            >
              {SHELLY_KINDS.map((k) => (
                <option key={k} value={k}>
                  {formatHomeKind(k, locale)}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {canSelect && rooms.length > 0 ? (
          <>
            <span id={`${id}-room`} hidden>
              {dw.manage.deviceRoom}
            </span>
            <select
              className={ds.select}
              value={room}
              aria-labelledby={named('room')}
              onChange={(e) => onRoom(e.target.value)}
            >
              <option value="">{dw.noRoomOption}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {canSelect && item.needs === 'auth_password' ? (
          <>
            <span id={`${id}-password`} hidden>
              {dw.passwordPlaceholder}
            </span>
            <input
              type="password"
              autoComplete="new-password"
              className={ds.input}
              placeholder={dw.passwordPlaceholder}
              aria-labelledby={named('password')}
              value={password}
              onChange={(e) => onPassword(e.target.value)}
            />
          </>
        ) : null}
        {/* A button's name is its own word, then the device's: “Pair Hue Bridge”, as it is said and spoken to. */}
        {review ? (
          <Button
            id={`${id}-pair`}
            variant="primary"
            size="sm"
            onClick={review.run}
            aria-labelledby={named('pair')}
            data-home-hue-pair={item.maker === 'hue' ? item.id : undefined}
          >
            {review.label}
          </Button>
        ) : null}
        {item.state === 'added' ? (
          <span className={ds.muted}>{dw.alreadyAdded}</span>
        ) : (
          onIgnore && (
            <Button
              id={`${id}-ignore`}
              variant="ghost"
              size="sm"
              onClick={onIgnore}
              aria-labelledby={named('ignore')}
              data-home-discovered-ignore=""
            >
              {item.state === 'ignored' ? dw.ignored : dw.ignore}
            </Button>
          )
        )}
      </div>
    </div>
  );
}

// One choice from the directory has no bulk selection state and cannot submit a second item.
export function DiscoveryReview({
  here,
  item,
  rooms,
  o,
  close,
}: {
  here: HomeBoxHere;
  item: DiscoveredDevice;
  rooms: Rooms;
  o: HomeViewOptions;
  close: () => void;
}) {
  const dw = homeDiscoveryWords(o.locale);
  const [kind, setKind] = useState<PlainDeviceKind>(plainDeviceKind(item.deviceKind, 'power'));
  const [room, setRoom] = useState('');
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = useHomeDiscoveryAdd(here.app);
  const checkReview = useAddReview(here);
  const toast = useToast();
  const busy = checking || add.isPending;
  async function submit() {
    if (busy) return;
    setChecking(true);
    setPassword('');
    setError(null);
    try {
      const ok = await checkReview([item]);
      if (ok !== true) {
        setError(ok);
        return;
      }
      const result = await add.mutateAsync({
        items: [
          {
            id: item.id,
            ...(room && { room }),
            ...(item.maker === 'shelly' && { kind }),
            ...(password && { password }),
          },
        ],
      });
      if (result.added.length) toast.show(dw.added(result.added.length));
      for (const note of result.needsAttention) toast.show(discoveryNeedText(note.need, o.locale));
      if (!result.added.length && item.maker === 'knx' && !result.needsAttention.length)
        toast.show(dw.knxConfigured);
      close();
    } catch (e) {
      setError(homeBoxErrorText(e, o));
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className={ds.card} data-home-discovery-review="">
      <DiscoveredRow
        item={item}
        checked
        canSelect
        rooms={rooms}
        room={room}
        onRoom={setRoom}
        kind={kind}
        onKind={setKind}
        password={password}
        onPassword={setPassword}
        locale={o.locale}
      />
      <div className={ds.cardPad}>
        {error && (
          <p role="alert" className={ds.feedbackWarn}>
            {error}
          </p>
        )}
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void submit()}>
          {busy ? dw.adding : dw.addSelected(1)}
        </Button>
      </div>
    </section>
  );
}

export function ManualAddForm({
  appApi,
  rooms,
  locale,
  knxGuided,
  homeWizard,
  only,
  saved,
}: {
  appApi: HomeBoxHere['app'];
  only?: ManualMaker;
  knxGuided: boolean;
  homeWizard: boolean;
  saved: () => void;
  rooms: readonly { id: string; name: string }[];
  locale?: string | null;
}) {
  const dw = homeDiscoveryWords(locale);
  const toast = useToast();
  const addManual = useHomeDiscoveryAddManual(appApi);
  const makers = MANUAL_MAKERS.filter(
    (m) => (m !== 'knx' || !knxGuided) && (m !== 'homewizard' || homeWizard),
  );
  const [maker, setMaker] = useState<ManualMaker>(only ?? 'menerga');
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [generation, setGeneration] = useState<ShellyGeneration>(2);
  const [sleeps, setSleeps] = useState(false);
  const [vebusUnit, setVebusUnit] = useState('');
  const [password, setPassword] = useState('');

  const buildInput = (testOnly: boolean) => ({
    maker,
    address: address.trim(),
    ...(name.trim() ? { name: name.trim() } : {}),
    ...(room ? { room } : {}),
    ...(maker === 'shelly' ? { generation, sleeps } : {}),
    ...(maker === 'victron' && vebusUnit.trim() !== '' ? { vebusUnit: Number(vebusUnit) } : {}),
    ...(maker === 'shelly' && password ? { password } : {}),
    testOnly,
  });

  const submit = (testOnly: boolean) => (e?: FormEvent) => {
    e?.preventDefault();
    if (!address.trim() || addManual.isPending || !makers.includes(maker)) return;
    setPassword('');
    addManual.mutate(buildInput(testOnly), {
      onSuccess: (res) => {
        if (!testOnly && res.reachable) {
          toast.show(res.device ? dw.added(1) : dw.knxConfigured);
          setAddress('');
          setName('');
          saved();
        }
      },
      onError: (err) => {
        toast.show(homeBoxErrorText(err, { locale }));
      },
    });
  };

  return (
    <form className={ds.cardPad} onSubmit={submit(false)} data-home-discovery-manual="">
      <p className={ds.muted}>{dw.manualLead}</p>
      {maker === 'homewizard' && <HomeWizardHelp o={{ locale }} />}
      <div className={ds.formGrid}>
        <label className={ds.field}>
          {dw.manualMaker}
          <select
            className={ds.select}
            value={maker}
            disabled={!!only || addManual.isPending}
            onChange={(e) => {
              setPassword('');
              addManual.reset();
              setMaker(e.target.value as ManualMaker);
            }}
          >
            {makers.map((m) => (
              <option key={m} value={m}>
                {formatHomeMaker(m, locale)}
              </option>
            ))}
          </select>
        </label>
        <label className={ds.field}>
          {dw.manualAddress}
          <input
            type="text"
            className={cx(ds.input, ds.inputMono)}
            placeholder="10.100.20.15"
            value={address}
            autoComplete="off"
            onChange={(e) => {
              addManual.reset();
              setPassword('');
              setAddress(e.target.value);
            }}
            disabled={addManual.isPending}
            required
          />
        </label>
        <label className={ds.field}>
          {dw.manualName}
          <input type="text" className={ds.input} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {rooms.length > 0 ? (
          <label className={ds.field}>
            {dw.manage.deviceRoom}
            <select className={ds.select} value={room} onChange={(e) => setRoom(e.target.value)}>
              <option value="">{dw.noRoomOption}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {maker === 'shelly' ? (
          <>
            <label className={ds.field}>
              {dw.manualGeneration}
              <select
                className={ds.select}
                value={generation}
                onChange={(e) => setGeneration(Number(e.target.value) as ShellyGeneration)}
              >
                {([1, 2, 3, 4] as const).map((g) => (
                  <option key={g} value={g}>
                    Gen {g}
                  </option>
                ))}
              </select>
            </label>
            <label className={ds.field}>
              {dw.passwordPlaceholder}
              <input
                type="password"
                autoComplete="new-password"
                className={ds.input}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className={ds.fieldInline}>
              <input type="checkbox" checked={sleeps} onChange={(e) => setSleeps(e.target.checked)} />
              {dw.manualSleeps}
            </label>
          </>
        ) : null}
        {maker === 'victron' ? (
          <label className={ds.field}>
            {dw.manualVebusUnit}
            <input
              type="number"
              min={0}
              max={247}
              className={cx(ds.input, ds.inputMono)}
              placeholder="227"
              value={vebusUnit}
              onChange={(e) => setVebusUnit(e.target.value)}
            />
          </label>
        ) : null}
      </div>
      {addManual.isError ? (
        <p className={ds.feedbackWarn} role="alert">
          {homeBoxErrorText(addManual.error, { locale })}
        </p>
      ) : null}
      {/* What the test found, said as it comes: the region is there before its words. */}
      <div role="status" data-home-discovery-manual-said="">
        {addManual.data ? (
          addManual.data.reachable ? (
            <p className={ds.feedbackOk}>
              {dw.manualReachable.replace(
                '{model}',
                addManual.data.detectedModel ? ` (${addManual.data.detectedModel})` : '',
              )}
            </p>
          ) : addManual.data.problem ? (
            <p className={ds.feedbackWarn}>
              {manualProbeProblemText(addManual.data.problem, locale)}
              {addManual.data.problem === 'local_api_disabled' ? <HomeWizardHelp o={{ locale }} /> : null}
            </p>
          ) : null
        ) : null}
      </div>
      <div className={ds.codeRow}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={addManual.isPending}
          onClick={submit(true)}
        >
          {addManual.isPending ? dw.manualTesting : dw.manualTest}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={addManual.isPending}>
          {dw.manualAdd}
        </Button>
      </div>
    </form>
  );
}
