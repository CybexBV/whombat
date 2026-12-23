/**
 * One connector: its top, one card with the next step or the step a setup is at, and beside it what you get, or help.
 * Every way of connecting happens in that card, so nothing here opens another page.
 */

import { useNavigate } from '@tanstack/react-router';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  type ConnectorDirectoryAction as Action,
  addressMovedTo,
  type ConnectorStory,
  connectionScreens,
  connectionsWords,
  connectorDirectoryWords,
  connectorLogo,
  connectorMove,
  connectorPage,
  connectorPageWords,
  connectorQuestions,
  connectorStory,
  type ConnectorDirectoryFamily as Family,
  homeBoxName,
  homeChannelsWords,
  type KnxButtonStart,
  type StoryQuestion,
} from '@whombat/client/home-box-app';
import { useBringForConnector, useConnectorHelp } from '@whombat/client/home-box-app/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeConnectorManage } from '../HomeConnectorManage';
import { HomeHueGuide } from '../HomeHueGuide';
import { HomeKnxSetup } from '../HomeKnxSetup';
import { PushSetup } from '../HomePushSetup';
import { useAskAgent } from '../HomeQuestion';
import { AddFound } from './AddFound';
import { AddManual } from './AddManual';
import { afterPlace } from './After';
import { ByAddress } from './ByAddress';
import { logoOfFamily, useBringWay, useWebBring } from './bring';
import s from './Connect.module.css';
import { type OpenAfter, OpenAfterProvider } from './Connected';
import { ConnectionSetup } from './ConnectionSetup';
import { actionOfPlace, type Connect } from './connect';
import { HuePair, MatterSetup, ZigbeeSetup } from './DeviceSetup';
import { type ConnectFrame, ConnectFrameProvider, type StepAt, StepCard } from './frame';
import { ConnectHelpProvider, HelpBeside } from './Help';
import { Hero } from './Hero';
import { NextStep } from './NextStep';
import type { ConnectRef } from './place';
import { SavedConnection } from './SavedConnection';
import { Side } from './Side';
import { SourceSettings } from './SourceSettings';
import { type ConnectWay, isChangeWay } from './search';

/** Wider than the others: many rows, or a table's worth of fields. */
const WIDE: ReadonlySet<ConnectWay> = new Set(['knx', 'push', 'sources', 'manage']);

/** Home's own answers for what the person is looking at. */
function questionsAt(story: ConnectorStory | null, now: StepAt, locale: string | null | undefined) {
  if (!now.mine) return connectorQuestions({ story }, now.step, locale);
  const { mine } = connectorPageWords(locale).common;
  return [{ key: '~mine', ...mine, link: null, copy: null, toAddress: false }] satisfies StoryQuestion[];
}

export function ConnectorScreen(
  props: Connect & {
    id: string;
    back: ReactNode;
    /** A device or setup a suggestion from Chat points at. */
    suggested: string | null;
    /** A wall button heard elsewhere in the app. */
    button: KnxButtonStart | null;
    learning: (() => void) | null;
  },
) {
  const { here, d, o, place, id } = props;
  const { way } = place.at;
  const family = d.families.find((f) => f.id === id) ?? null;
  const story = useMemo(() => connectorStory(id, o.locale), [id, o.locale]);
  const { props: sides, chats } = useWebBring(here);
  const bring = useBringForConnector({ ...sides, family: id });
  const openWay = useBringWay(here);
  const known = bring.offers.flatMap((offer) =>
    offer.use
      ? [{ id: `${offer.whombat.device}:${offer.line}`, name: offer.line, detail: offer.detail }]
      : [],
  );
  const page = family ? connectorPage({ view: d, family: id, known, ...o }) : null;
  // A download whose connector this box hasn't named: all there is to say is which device it is for.
  const only = !family && !story ? d.found.find((f) => f.item.id === place.ref.found)?.item : null;
  const seen = useRef(only);
  if (only) seen.current = only;
  const name = page?.name ?? story?.name ?? seen.current?.name ?? connectorDirectoryWords(o.locale).title;

  const [now, setNow] = useState<StepAt>({ step: 'page' });
  const at = useCallback(
    (next: StepAt) =>
      setNow((had) =>
        had.step === next.step &&
        had.problem === next.problem &&
        had.address === next.address &&
        had.mine === next.mine
          ? had
          : next,
      ),
    [],
  );
  const [field, setField] = useState<{ focus: () => void } | null>(null);
  const setAddressField = useCallback((focus: (() => void) | null) => setField(focus && { focus }), []);
  const own = page?.story ?? (family ? null : story);
  const frame: ConnectFrame = {
    family: id,
    name,
    page,
    story: own,
    now,
    at,
    toAddress: field?.focus ?? null,
    setAddressField,
  };

  const agent = useAskAgent(here, chats);
  const { step } = now;
  const help = useConnectorHelp<StoryQuestion>({
    connection: here.connection,
    homeName: homeBoxName(here.entry),
    sources: chats.sources(),
    agent,
    locale: o.locale ?? null,
    page: {
      familyId: id,
      title: name,
      builtForHome: family?.origin === 'this_home',
      step,
      found: page?.helpFound ?? null,
      problem: now.problem ?? null,
      answers: questionsAt(own, now, o.locale).map((q) => ({
        q: q.ask,
        a: q.answer,
        action: q,
      })),
    },
  });
  const { isOpen } = help;
  const { hold } = chats;
  const held = useRef(false);
  // A tab that only looks on opens its sessions with the person's Whombats when they ask for help.
  useEffect(() => {
    if (isOpen && !held.current) hold();
    held.current = isOpen;
  }, [isOpen, hold]);

  const navigate = useNavigate();
  const openAfter: OpenAfter = (one, camera) => {
    const to = afterPlace(one.door, here, camera);
    if (to) void navigate(to as never);
    else place.go({ connector: id, way: 'push' });
  };
  // Connected: the good news has the page to itself.
  const done = !!way && step === 'done';
  const after =
    !way && page?.next === 'connected' && page.after.length
      ? { list: page.after, open: (one: (typeof page.after)[number]) => openAfter(one) }
      : null;
  return (
    <ConnectFrameProvider value={frame}>
      <ConnectHelpProvider
        value={{
          ...help,
          // On a Whombat's own address its Chat is on this site. Elsewhere the address says whose thread it is.
          chatHref: ({ device, href }) =>
            chats.local ? href : `${href}${href.includes('?') ? '&' : '?'}box=${encodeURIComponent(device)}`,
        }}
      >
        <OpenAfterProvider value={openAfter}>
          <div className={s.page} data-home-connector-detail={family?.maker ?? id} data-connector={id}>
            {props.back}
            {done ? null : (
              <Hero
                name={name}
                line={page?.line ?? story?.line ?? null}
                logo={
                  page?.logo ??
                  (seen.current ? connectorLogo({ id, brand: seen.current.brand }) : logoOfFamily(id))
                }
                chips={page?.chips}
              />
            )}
            <div
              className={s.columns}
              data-wide={way && WIDE.has(way) ? '' : undefined}
              data-one={done && !isOpen ? '' : undefined}
            >
              {way ? (
                <Setup key={way} {...props} family={family} way={way} />
              ) : page && family ? (
                <NextStep {...props} family={family} page={page} bring={bring} openWay={openWay} />
              ) : (
                <NotHere {...props} />
              )}
              <HelpBeside>{page && !done ? <Side page={page} after={after} /> : null}</HelpBeside>
            </div>
          </div>
        </OpenAfterProvider>
      </ConnectHelpProvider>
    </ConnectFrameProvider>
  );
}

/** This box doesn't have the connector, such as one before an update: everything it does have is on the list. */
function NotHere({ place }: Connect) {
  const { go } = place;
  useEffect(() => go({ add: true }, {}, { replace: true }), [go]);
  return null;
}

interface SetupProps extends Connect {
  id: string;
  family: Family | null;
  way: ConnectWay;
  button: KnxButtonStart | null;
  learning: (() => void) | null;
}

/**
 * The step the address names. What it is about is taken once, as a setup that began takes its device off Home's list. When
 * that isn't there any more, the connector's own page says what is.
 */
function Setup(props: SetupProps) {
  const { d, place, family, way } = props;
  const { ref } = place;
  const key = JSON.stringify([ref.found, ref.saved, ref.setup, ref.address, ref.device, ref.together]);
  const taken = useRef<{ key: string; action: Action; family: Family | null } | null>(null);
  if (taken.current?.key !== key) {
    const action = family ? resolve(props, family, way, ref) : withoutDirectory(d, way, ref);
    taken.current = action && { key, action, family };
  }
  const got = taken.current;
  const { up } = place;
  const gone = !got;
  useEffect(() => {
    if (gone) up();
  }, [gone, up]);
  return got ? <Way key={key} {...props} action={got.action} family={got.family} /> : null;
}

function resolve({ d, o }: SetupProps, family: Family, way: ConnectWay, ref: ConnectRef): Action | null {
  if (way === 'address' && ref.device) {
    const name =
      family.connections.find((c) => c.deviceIds.includes(ref.device as string))?.name ?? family.title;
    const move = connectorMove(d.families, { id: ref.device, name }, o.locale);
    return (
      move &&
      (ref.address
        ? {
            ...move.action,
            where: addressMovedTo({ ...BLANK, address: ref.address }, move.action.target.device?.at ?? BLANK),
          }
        : move.action)
    );
  }
  if (isChangeWay(way)) return actionOfPlace('connection', family, ref);
  return actionOfPlace(way, family, ref);
}
const BLANK = { address: '', port: '', unit: '' };

/** A box from before the catalogue names no connector, and still pairs these. */
function withoutDirectory(d: Connect['d'], way: ConnectWay, ref: ConnectRef): Action | null {
  const found = [...d.found, ...d.maybe].find((f) => f.item.id === ref.found);
  if (ref.found) return found?.action ?? null;
  return d.shortcuts.find((a) => a.kind === way) ?? null;
}

function Way(props: SetupProps & { action: Action }) {
  const { here, d, o, place, rooms, family, action, manager, openDevice, openLink } = props;
  const { ref } = place;
  const close = () => place.up();
  // A key that didn't fit: the same address again, instead of leaving.
  const retry = useRef(false);
  const cw = connectionsWords(o.locale);
  const w = connectorDirectoryWords(o.locale);
  // A key or a button press that belongs to this setup has the card until it is done or the person leaves it. What was
  // under it is behind them then, and must not start again.
  const taken = useRef(false);
  if (manager?.panel) taken.current = true;
  if (taken.current)
    return (
      <Managed
        {...props}
        close={() => {
          if (retry.current) retry.current = false;
          else close();
        }}
      />
    );
  switch (action.kind) {
    case 'connection':
      return <Connection {...props} action={action} close={close} />;
    case 'address':
      return (
        <ByAddress
          here={here}
          place={place}
          target={action.target}
          where={ref.address ? action.where : undefined}
          rooms={rooms}
          close={close}
          next={{
            openDevice,
            settings: openLink,
            actions: (connector) => place.go({ connector, way: 'manage' }),
            move: (device) => {
              const known = connectorMove(d.families, device, o.locale);
              return known
                ? (typed) =>
                    place.go(
                      { connector: known.family.id, way: 'address' },
                      { device: device.id, address: typed.address.trim() },
                    )
                : null;
            },
            setup: (setup, name, where) =>
              manager?.resume(setup, name, () => {
                retry.current = true;
                taken.current = false;
                place.go(place.at, { ...ref, address: where.address }, { replace: true, keep: true });
              }),
          }}
        />
      );
    case 'hue':
    case 'resume':
      return family ? (
        <HomeHueGuide
          here={here}
          action={action}
          family={family}
          draft={props.draft}
          address={ref.address}
          go={!!(ref.found || ref.setup || ref.saved || ref.address)}
          close={close}
        />
      ) : null;
    case 'knx':
      return (
        <HomeKnxSetup
          here={here}
          discovery={action.discovery}
          button={props.button}
          openDevice={openDevice}
        />
      );
    case 'device': {
      const all = { here, rooms, o, item: action.item, close };
      if (action.maker === 'zigbee') return <ZigbeeSetup {...all} />;
      return action.maker === 'matter' ? <MatterSetup {...all} /> : <HuePair {...all} />;
    }
    case 'discovery':
      if (ref.together || action.item) {
        const items = ref.together
          ? (family?.found ?? []).flatMap((f) =>
              f.action?.kind === 'discovery' && f.action.item ? [f.item] : [],
            )
          : action.item
            ? [action.item]
            : [];
        return (
          <AddFound
            here={here}
            place={place}
            items={items}
            rooms={rooms}
            o={o}
            openDevice={openDevice}
            close={close}
          />
        );
      }
      return action.maker ? (
        <AddManual
          here={here}
          place={place}
          maker={action.maker}
          address={action.address}
          rooms={rooms}
          o={o}
          openDevice={openDevice}
          close={close}
        />
      ) : null;
    case 'push':
      return (
        <StepCard
          id="push"
          title={cw.next.devices}
          step="done"
          // For a broker or a node this is the last step of connecting it. For another maker it is a setting.
          steps={!!connectorStory(place.at.connector ?? '')?.steps.some((x) => x.key === 'devices')}
          lit={['devices']}
        >
          <PushSetup family={action.family} ctx={{ here, o, cw: homeChannelsWords(o.locale) }} />
        </StepCard>
      );
    case 'sources':
      return (
        <StepCard id="sources" title={w.action.sources} step="page" steps={false}>
          <SourceSettings here={here} maker={action.maker} refresh={d.refresh} />
        </StepCard>
      );
    case 'install':
    case 'manage':
      return <Managed {...props} close={close} />;
    default:
      return null;
  }
}

/** A download's own steps, and what an installed one may do. They live with the session, so leaving here ends them. */
function Managed({
  manager,
  action,
  openDevice,
  openLink,
  learning,
  close,
}: SetupProps & { action: Action; close: () => void }) {
  const now = useRef({ manager, close });
  now.current = { manager, close };
  const shown = useRef(false);
  const begun = useRef(false);
  const open = !!manager?.panel;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for what was chosen
  useEffect(() => {
    if (open || begun.current) return;
    begun.current = true;
    if (action.kind === 'install') manager?.install(action.item);
    else if (action.kind === 'manage') void manager?.manage(action.connector);
  }, []);
  useEffect(() => {
    if (shown.current && !open) now.current.close();
    shown.current = open;
  }, [open]);
  // Leaving the step closes it, a moment later: React opens a page twice in development, and that is no leaving.
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(leaving.current);
    return () => {
      leaving.current = setTimeout(() => now.current.manager?.close());
    };
  }, []);
  return manager ? (
    <HomeConnectorManage manager={manager} openDevice={openDevice} learning={learning} settings={openLink} />
  ) : null;
}

/** A new connection opens its steps, a saved one its page. */
function Connection({
  here,
  d,
  place,
  rooms,
  way,
  action,
  close,
  id,
}: SetupProps & { action: Extract<Action, { kind: 'connection' }>; close: () => void }) {
  const { family, target } = action;
  const devices = useHomeDevices(here.api, { limit: 200 }, family === 'home_screen');
  const choices = {
    rooms,
    screens: connectionScreens(devices.data?.rows ?? []),
    brokers: d.connections?.connections.filter((c) => c.family === 'mqtt') ?? [],
  };
  const addBroker = () => place.go({ connector: 'mqtt' });
  if (target && 'connection' in target)
    return (
      <SavedConnection
        here={here}
        place={place}
        connection={target.connection}
        choices={choices}
        devices={() => place.go({ connector: id, way: 'push' })}
        addBroker={addBroker}
        change={isChangeWay(way) ? way : null}
      />
    );
  return (
    <ConnectionSetup
      here={here}
      place={place}
      family={family}
      start={START}
      address={target?.address}
      choices={choices}
      addBroker={addBroker}
      close={close}
    />
  );
}
const START = { kind: 'add' } as const;
