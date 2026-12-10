/**
 * BATTERY in React (Whombat battery-care.md): the section's model (`createBatteryModel`) over the app's `BatteryApi`,
 * read when the section shows, and its view in the person's words. The same on the web and the phone.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  type BatteryApi,
  type BatteryModel,
  type BatteryState,
  type BatteryView,
  batteryView,
  createBatteryModel,
} from '../host/battery';
import { useSessionProtocol } from './context';

const IDLE: BatteryState = { power: null, loading: true, saving: null, settling: false };
const noop = () => () => {};

export interface BatterySection {
  /** Null while it loads and where there is no section. */
  view: BatteryView | null;
  /** The level being saved, shown at once. */
  saving: number | null;
  /** Keeps a level; false when it didn't work. */
  choose(level: number): Promise<boolean>;
}

export function useBattery(api: BatteryApi | null, locale?: string | null): BatterySection {
  const protocol = useSessionProtocol();
  const [model, setModel] = useState<BatteryModel | null>(null);
  useEffect(() => {
    if (!api) return;
    const m = createBatteryModel(api);
    setModel(m);
    void m.refresh();
    return () => {
      m.dispose();
      setModel(null);
    };
  }, [api]);
  const state = useSyncExternalStore(
    model ? model.subscribe : noop,
    model ? model.getState : () => IDLE,
    model ? model.getState : () => IDLE,
  );
  const view = useMemo(
    () => batteryView(state.power, protocol, locale, state.settling),
    [state.power, state.settling, protocol, locale],
  );
  return {
    view,
    saving: state.saving,
    choose: (level) => (model ? model.choose(level) : Promise.resolve(false)),
  };
}
