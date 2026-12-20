/**
 * First-run and on-demand network discovery on the web (Home API 2.6, HOM-144): scans the home LAN passively (plus
 * bounded KNX search), highlights Home Assistant when spotted, groups supported devices by vendor logo with batch
 * "Add all", gives clear guidance for sleeping Shellys/KNX/Victron, and offers a single-IP "Add by IP address" test.
 */
import { Link } from '@tanstack/react-router';
import {
  type DeviceKind,
  formatHomeKind,
  formatHomeMaker,
  type HomeViewOptions,
  homeBoxErrorText,
  type Maker,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DiscoveredDevice,
  discoveryBulkAddable,
  discoveryNeedText,
  groupDiscoveredForTeaching,
  homeBrandLabel,
  homeChannelSetupOffered,
  homeChannelsWords,
  homeDeviceSetupSpoken,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  manualProbeProblemText,
  type ShellyGeneration,
} from '@whombat/client/home-box-app';
import {
  useHomeDiscovery,
  useHomeDiscoveryAdd,
  useHomeDiscoveryAddManual,
  useHomeDiscoveryIgnore,
  useHomeDiscoveryScan,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { Check, ChevronDown, ChevronRight, Copy, Plug, Plus, Radar, RefreshCw } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { AddDeviceCard, HomeWizardHelp } from './HomeAddDevice';
import { HomeBrandMark } from './HomeBrandMark';
import ds from './HomeDiscovery.module.css';
import hs from './HomeSection.module.css';
import { TeachingEntry, TeachingStage } from './HomeTeaching';
import { BackLink, type Words } from './homeParts';

const SHELLY_KINDS: readonly DeviceKind[] = [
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

const MANUAL_MAKERS: readonly ManualMaker[] = ['menerga', 'shelly', 'victron', 'charger', 'knx'];
const ADD_BATCH_MAX = 32;

export function DiscoveryPage({
  owner,
  o,
  w,
  banner,
}: {
  owner: boolean;
  o: HomeViewOptions;
  w: Words;
  banner: ReactNode;
}) {
  const here = useHomeBoxHere();
  const homeBox = useHomeApi();
  const base = useHomeBase();
  const toast = useToast();
  const dw = homeDiscoveryWords(o.locale);
  const appApi = here?.app ?? null;
  const overview = useHomeOverview(homeBox);
  const teaching = useHomeTeaching(appApi, here?.state ?? null, o.locale, owner);
  const rooms = useMemo(
    () => (overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name }))),
    [overview.data],
  );

  const [showIgnored, setShowIgnored] = useState(false);
  const query = useHomeDiscovery(appApi, showIgnored, owner && appApi !== null);
  const scan = useHomeDiscoveryScan(appApi);
  const add = useHomeDiscoveryAdd(appApi);
  const ignore = useHomeDiscoveryIgnore(appApi);
  const scannedOnce = useRef(false);

  // Trigger a calm passive scan the first time an admin opens Discovery.
  useEffect(() => {
    if (!owner || !appApi || scannedOnce.current) return;
    scannedOnce.current = true;
    scan.mutate({});
  }, [owner, appApi, scan]);

  const list = query.data ?? scan.data ?? null;
  // A learnable device used to be grouped with unsupported brands. It needs a question of its own.
  const canTeach = teaching !== null;
  const { grouped, learnable } = useMemo(
    () => groupDiscoveredForTeaching(list?.items ?? [], canTeach),
    [list?.items, canTeach],
  );
  const loadError = scan.error ?? query.error ?? null;
  const found = grouped.supported.reduce((sum, g) => sum + g.items.length, 0) + learnable.length;

  const [selectionOverride, setSelectionOverride] = useState<Record<string, boolean>>({});
  const [roomByItem, setRoomByItem] = useState<Record<string, string>>({});
  const [kindByItem, setKindByItem] = useState<Record<string, DeviceKind>>({});
  const [passwordByItem, setPasswordByItem] = useState<Record<string, string>>({});
  const [copiedPush, setCopiedPush] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const [flow, setFlow] = useState<Parameters<typeof AddDeviceCard>[0]['flow']>(null);
  const canAdd = here?.state.phase === 'open' && homeDeviceSetupSpoken(here.state.api);
  // The owner's own MQTT and ESPHome devices (2.25) are added on their own page, previewed against each budget.
  const pushEntry =
    here && homeChannelSetupOffered(here.version, here.role) ? homeChannelsWords(o.locale).entry : null;

  const selectable = useMemo(
    () => grouped.supported.flatMap((g) => g.items.filter(discoveryBulkAddable)),
    [grouped.supported],
  );
  const firstSelectableKnxId = useMemo(
    () => selectable.find((item) => item.maker === 'knx' && item.needs !== 'knx_tunnel_full')?.id ?? null,
    [selectable],
  );
  const isSelected = (item: DiscoveredDevice): boolean => {
    if (Object.hasOwn(selectionOverride, item.id)) return selectionOverride[item.id] === true;
    if (item.needs === 'knx_tunnel_full') return false;
    if (item.maker === 'knx') return item.id === firstSelectableKnxId;
    return true;
  };
  const selectedItems = selectable.filter(isSelected);

  const toggleItem = (item: DiscoveredDevice) => {
    const next = !isSelected(item);
    setSelectionOverride((prev) => ({ ...prev, [item.id]: next }));
  };

  const handleAddSelected = async () => {
    if (selectedItems.length === 0) return;
    let totalAdded = 0;
    let knxTouched = false;
    const seenNeeds = new Set<string>();
    const attentionNeeds: DiscoveredDevice['needs'][] = [];
    try {
      for (let i = 0; i < selectedItems.length; i += ADD_BATCH_MAX) {
        const chunk = selectedItems.slice(i, i + ADD_BATCH_MAX);
        if (chunk.some((c) => c.maker === 'knx')) knxTouched = true;
        const res = await add.mutateAsync({
          items: chunk.map((item) => ({
            id: item.id,
            ...(roomByItem[item.id] ? { room: roomByItem[item.id] } : {}),
            ...(kindByItem[item.id] ? { kind: kindByItem[item.id] } : {}),
            ...(passwordByItem[item.id] ? { password: passwordByItem[item.id] } : {}),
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

  if (!owner || !appApi) {
    // Whether the person may add devices is known once the session opens: until then the page waits, not refuses.
    const waiting = here?.state.phase === 'connecting';
    return (
      <>
        <BackLink target={{ kind: 'tab', tab: 'devices' }} label={w.section.backToDevices} />
        {waiting ? null : <p className={ds.muted}>{w.page.loadError}</p>}
      </>
    );
  }

  return (
    <TeachingStage teaching={teaching} rooms={rooms} banner={banner}>
      <BackLink target={{ kind: 'tab', tab: 'devices' }} label={w.section.backToDevices} />
      <div className={hs.top}>
        <h1 className={cx(hs.title, hs.titleSmall)}>{dw.foundTitle}</h1>
        <div className={hs.acts}>
          <Button
            variant="secondary"
            size="sm"
            disabled={scan.isPending}
            onClick={() => scan.mutate({})}
            data-home-discovery-scan=""
          >
            <Icon icon={RefreshCw} size={15} />
            {scan.isPending ? dw.scanning : dw.scanAgain}
          </Button>
          {selectedItems.length > 0 ? (
            <Button
              variant="primary"
              size="sm"
              disabled={add.isPending}
              onClick={() => void handleAddSelected()}
              data-home-discovery-add-all=""
            >
              <Icon icon={Check} size={15} />
              {add.isPending ? dw.adding : dw.addSelected(selectedItems.length)}
            </Button>
          ) : null}
        </div>
      </div>
      <p className={hs.sub}>{dw.subtitle}</p>

      <div className={cx(hs.body, ds.stack)} data-home-discovery="">
        {/* The look on the network and what it found, said as it happens: the cards below come without a word. */}
        <p className={ds.srOnly} role="status" data-home-discovery-said="">
          {scan.isPending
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

        {canAdd && here ? (
          <AddDeviceCard here={here} rooms={rooms} o={o} flow={flow} onFlow={setFlow} />
        ) : null}

        {scan.isPending && !list ? (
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

        {grouped.supported.map((group) => (
          <section key={group.brand} className={ds.card} data-home-discovery-group={group.brand}>
            <div className={ds.groupHead}>
              <HomeBrandMark brand={group.brand} maker={group.maker} size={20} tile />
              <div>
                <h2 className={ds.groupTitle}>{group.label}</h2>
                <span className={ds.groupMeta}>{dw.groupCount(group.items.length)}</span>
              </div>
            </div>
            {group.items.map((item) => (
              <DiscoveredRow
                key={item.id}
                item={item}
                checked={isSelected(item)}
                onToggle={() => toggleItem(item)}
                rooms={rooms}
                room={roomByItem[item.id] ?? ''}
                onRoom={(r) => setRoomByItem((prev) => ({ ...prev, [item.id]: r }))}
                kind={kindByItem[item.id] ?? item.deviceKind ?? 'power'}
                onKind={(k) => setKindByItem((prev) => ({ ...prev, [item.id]: k }))}
                password={passwordByItem[item.id] ?? ''}
                onPassword={(p) => setPasswordByItem((prev) => ({ ...prev, [item.id]: p }))}
                onIgnore={() =>
                  ignore.mutate(
                    { id: item.id, ignored: item.state !== 'ignored' },
                    { onError: (err) => toast.show(homeBoxErrorText(err, { locale: o.locale })) },
                  )
                }
                locale={o.locale}
                {...(canAdd && item.maker === 'hue' && item.state !== 'added'
                  ? {
                      onPair: () =>
                        setFlow({
                          kind: 'hue',
                          address: item.address,
                          ...(item.hardwareId && /^[A-Fa-f0-9]{12,16}$/.test(item.hardwareId)
                            ? { bridgeId: item.hardwareId }
                            : {}),
                        }),
                    }
                  : {})}
              />
            ))}
          </section>
        ))}

        {!scan.isPending &&
        !loadError &&
        learnable.length === 0 &&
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
          {showManual ? <ManualAddForm appApi={appApi} rooms={rooms} locale={o.locale} /> : null}
        </section>

        {grouped.unsupported.length > 0 ? (
          <section className={ds.card} data-home-discovery-unsupported="">
            <button
              type="button"
              className={ds.foldBtn}
              aria-expanded={showUnsupported}
              onClick={() => setShowUnsupported((v) => !v)}
            >
              <span>
                {dw.unsupportedTitle} · {dw.unsupportedCount(grouped.unsupported.length)}
              </span>
              <Icon icon={showUnsupported ? ChevronDown : ChevronRight} size={16} />
            </button>
            {showUnsupported
              ? grouped.unsupported.map((item) => (
                  <div key={item.id} className={ds.itemRow}>
                    <HomeBrandMark brand={item.brand} size={18} tile />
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
    </TeachingStage>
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
  onPair,
  locale,
}: {
  item: DiscoveredDevice;
  checked: boolean;
  onToggle: () => void;
  rooms: readonly { id: string; name: string }[];
  room: string;
  onRoom: (room: string) => void;
  kind: DeviceKind;
  onKind: (kind: DeviceKind) => void;
  password: string;
  onPassword: (password: string) => void;
  onIgnore: () => void;
  /** A Hue Bridge on a Home box at 2.8: pair it here, its button pressed. */
  onPair?: () => void;
  locale?: string | null;
}) {
  const dw = homeDiscoveryWords(locale);
  const canSelect = discoveryBulkAddable(item);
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
      {item.needs ? <span className={ds.itemNeed}>{discoveryNeedText(item.needs, locale)}</span> : null}
      {item.needs === 'enable_local_api' ? <HomeWizardHelp o={{ locale }} /> : null}
    </span>
  );
  return (
    <div className={ds.itemRow} data-home-discovered={item.id}>
      {canSelect ? (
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
              onChange={(e) => onKind(e.target.value as DeviceKind)}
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
        {onPair ? (
          <Button
            id={`${id}-pair`}
            variant="primary"
            size="sm"
            onClick={onPair}
            aria-labelledby={named('pair')}
            data-home-hue-pair={item.id}
          >
            {homeDeviceSetupWords(locale).hue.pair}
          </Button>
        ) : null}
        {item.state === 'added' ? (
          <span className={ds.muted}>{dw.alreadyAdded}</span>
        ) : (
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
        )}
      </div>
    </div>
  );
}

function ManualAddForm({
  appApi,
  rooms,
  locale,
}: {
  appApi: NonNullable<ReturnType<typeof useHomeBoxHere>>['app'];
  rooms: readonly { id: string; name: string }[];
  locale?: string | null;
}) {
  const dw = homeDiscoveryWords(locale);
  const toast = useToast();
  const addManual = useHomeDiscoveryAddManual(appApi);
  const [maker, setMaker] = useState<ManualMaker>('menerga');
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
    ...(password ? { password } : {}),
    testOnly,
  });

  const submit = (testOnly: boolean) => (e?: FormEvent) => {
    e?.preventDefault();
    if (!address.trim()) return;
    addManual.mutate(buildInput(testOnly), {
      onSuccess: (res) => {
        if (!testOnly && res.reachable) {
          toast.show(res.device ? dw.added(1) : dw.knxConfigured);
          setAddress('');
          setName('');
          setPassword('');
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
      <div className={ds.formGrid}>
        <label className={ds.field}>
          {dw.manualMaker}
          <select
            className={ds.select}
            value={maker}
            onChange={(e) => setMaker(e.target.value as ManualMaker)}
          >
            {MANUAL_MAKERS.map((m) => (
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
            onChange={(e) => setAddress(e.target.value)}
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
