/**
 * The setup a person opened on a connector's page: by login, by address, the Hue bridge, KNX, a code, joining, a found
 * device or the older forms. Each draws its own steps; this only knows which one it is and where it goes on.
 */
import { useHomeDevices, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type ConnectorDirectoryAction as Action,
  addressMovedTo,
  connectionScreens,
  connectorMove,
  type ConnectorDirectoryFamily as Family,
  homeChannelsWords,
  type KnxButtonStart,
} from '@whombat/client/home-box-app';
import type { ConnectorDirectory, useConnectorManage } from '@whombat/client/home-box-app/react';
import { AddDeviceFlow, type AddFlow } from '../screens/homeBox/HomeAddDevice';
import type { DirectoryControls } from './connectorControls';
import { HomeConnection } from './HomeConnection';
import { type ConnectionNext, HomeConnectionGuide } from './HomeConnectionGuide';
import { HomeConnectorAddress } from './HomeConnectorAddress';
import { AddByAddress, ReviewFound } from './HomeConnectorReview';
import { HomeConnectorSources } from './HomeConnectorSources';
import { HomeHueGuide } from './HomeHueGuide';
import { HomeKnxSetup } from './HomeKnxSetup';
import type { HomeBoxHere } from './here';
import { PushSetup } from './PushSetupParts';

export type SetupAction = Extract<
  Action,
  {
    kind: 'hue' | 'resume' | 'knx' | 'discovery' | 'sources' | 'device' | 'push' | 'connection' | 'address';
  }
>;

export interface SetupProps {
  here: HomeBoxHere;
  controls: DirectoryControls;
  action: SetupAction;
  /** As it was when the person chose: starting can take a find out of the directory. */
  family: Family | null;
  /** The person already said which one, so the first look needs no second press. */
  go: boolean;
  manager: ReturnType<typeof useConnectorManage>;
  button?: KnxButtonStart | undefined;
  toTop: () => void;
  settings: () => void;
  /** It is saved: coming back later starts nothing again. */
  onDone: () => void;
  close: () => void;
}

export function HomeConnectorSetup(props: SetupProps) {
  const { here, controls, action, family, go, button, toTop, close } = props;
  const { o, openDevice } = controls;
  switch (action.kind) {
    case 'hue':
    case 'resume':
      return family ? (
        <HomeHueGuide here={here} action={action} family={family} go={go} close={close} />
      ) : null;
    case 'knx':
      return (
        <HomeKnxSetup
          here={here}
          discovery={action.discovery}
          go={go}
          openDevice={openDevice}
          button={button}
          toTop={toTop}
        />
      );
    case 'device':
      return <AddDeviceFlow here={here} o={o} flow={flowOf(action)} close={close} />;
    case 'sources':
      return <HomeConnectorSources here={here} maker={action.maker} close={close} />;
    case 'push':
      return <PushSetup ctx={{ here, o, cw: homeChannelsWords(o.locale) }} family={action.family} />;
    case 'connection':
      return <Connect {...props} action={action} />;
    case 'address':
      return <Address {...props} action={action} />;
    case 'discovery':
      return action.item ? (
        <ReviewFound here={here} item={action.item} o={o} openDevice={openDevice} close={close} />
      ) : action.maker ? (
        <AddByAddress
          here={here}
          maker={action.maker}
          address={action.address}
          o={o}
          openDevice={openDevice}
          close={close}
        />
      ) : null;
  }
}

function flowOf({ maker, item }: Extract<Action, { kind: 'device' }>): AddFlow {
  if (maker !== 'hue') return { kind: maker };
  return {
    kind: maker,
    ...(item ? { address: item.address } : {}),
    ...(item?.hardwareId && /^[A-Fa-f0-9]{12,16}$/.test(item.hardwareId)
      ? { bridgeId: item.hardwareId }
      : {}),
  };
}

const roomsOf = (overview: ReturnType<typeof useHomeOverview>['data']) =>
  (overview?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name })));

/** A new connection opens its guide, a saved one its page. */
function Connect({
  here,
  controls,
  action,
  go,
  onDone,
  close,
}: SetupProps & { action: Extract<Action, { kind: 'connection' }> }) {
  const { d, o, choose } = controls;
  const { family, target } = action;
  const overview = useHomeOverview(here.api);
  const devices = useHomeDevices(here.api, { limit: 200 }, family === 'home_screen');
  const choices = {
    rooms: roomsOf(overview.data),
    screens: connectionScreens(devices.data?.rows ?? []),
    brokers: d.connections?.connections.filter((c) => c.family === 'mqtt') ?? [],
  };
  const of = (id: string) => d.families.find((f) => f.id === id);
  const next: ConnectionNext = {
    devices: (push) => choose({ kind: 'push', family: push, label: action.label }, of(push)),
    broker: () =>
      choose({ kind: 'connection', family: 'mqtt', target: null, label: action.label }, of('mqtt')),
  };
  if (target && 'connection' in target)
    return (
      <HomeConnection
        here={here}
        connection={target.connection}
        choices={choices}
        next={next}
        o={o}
        close={close}
      />
    );
  return (
    <HomeConnectionGuide
      here={here}
      family={family}
      start={{ kind: 'add', ...(target && { address: target.address }) }}
      go={go}
      choices={choices}
      next={next}
      o={o}
      onDone={onDone}
      close={close}
    />
  );
}

/** A device by its address. Every way on closes this form first, or opens another one in its place. */
function Address({
  here,
  controls,
  action,
  family,
  go,
  manager,
  settings,
  onDone,
  close,
}: SetupProps & { action: Extract<Action, { kind: 'address' }> }) {
  const { d, o, choose, openDevice }: DirectoryControls & { d: ConnectorDirectory } = controls;
  const overview = useHomeOverview(here.api);
  return (
    <HomeConnectorAddress
      here={here}
      target={action.target}
      where={action.where}
      go={go}
      rooms={roomsOf(overview.data)}
      o={o}
      onDone={onDone}
      close={close}
      next={{
        openDevice,
        settings,
        actions: (connector) => {
          close();
          choose({ kind: 'manage', connector, label: action.label }, family ?? undefined);
        },
        move: (device) => {
          const known = connectorMove(d.families, device, o.locale);
          const own = known?.action.target.device;
          return known && own
            ? (typed) => choose({ ...known.action, where: addressMovedTo(typed, own.at) }, known.family)
            : null;
        },
        setup: (setup, name, where) => {
          close();
          manager?.resume(setup, name, () => choose({ ...action, where }, family ?? undefined));
        },
      }}
    />
  );
}
