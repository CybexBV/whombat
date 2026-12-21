import { useCallback, useEffect, useState } from 'react';
import { type PeopleMapPin, peopleMapView } from './dashPeopleMap';

export interface PeopleMapStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** Mount once per membership. Only the local opt-in survives a hidden card. */
export function usePeopleMap(pins: PeopleMapPin[], key: string, store: PeopleMapStore) {
  const [shown, setShown] = useState<boolean | null>(null);
  const [width, setWidth] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void store.get(key).then(
      (value) => {
        if (current) setShown(value === 'on');
      },
      () => {
        if (current) setShown(false);
      },
    );
    return () => {
      current = false;
    };
  }, [key, store]);
  const selected = pins.some((p) => p.person === focus) ? focus : null;
  const fit = useCallback(() => {
    setFocus(null);
    setZoom(null);
  }, []);
  useEffect(() => {
    if (focus && !selected) fit();
  }, [focus, selected, fit]);
  function display(next: boolean) {
    setShown(next);
    setFailed(false);
    fit();
    void store.set(key, next ? 'on' : 'off').catch(() => {});
  }
  const view =
    shown && !failed ? peopleMapView(pins, width, selected, focus && !selected ? null : zoom) : null;
  return {
    shown,
    display,
    setWidth,
    view,
    selected,
    failed,
    fit,
    fail: () => setFailed(true),
    retry: () => {
      setFailed(false);
    },
    zoomBy: (delta: number) => {
      if (view) setZoom(view.zoom + delta);
    },
    select: (id: string) => {
      setZoom(null);
      setFocus(id === focus ? null : id);
    },
  };
}
