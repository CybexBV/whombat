/** The address guide in React, the same for the web and the phone. What it holds lives in this screen's memory. */
import { useQueryClient } from '@tanstack/react-query';
import type { ConnectorSetup } from '@whombat/home-api/v2';
import { useEffect, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import { type AddressTarget, type AddressWhere, createAddressGuide } from './connectorAddress';
import { invalidateConnectors } from './connectorManageReact';

/** One guide a mount; the screen is keyed by what it is for. */
export function useAddressGuide(
  app: HomeAppApi | null,
  target: AddressTarget,
  options: {
    where?: AddressWhere | undefined;
    /** The connector asks more, such as a key: the ready-made connector's own steps go on from here. */
    onSetup: (setup: ConnectorSetup, name: string, where: AddressWhere) => void;
  },
) {
  const qc = useQueryClient();
  const [, redraw] = useState(0);
  const now = useRef({ app, qc, onSetup: options.onSetup, tell: () => {} });
  now.current = { app, qc, onSetup: options.onSetup, tell: () => redraw((n) => n + 1) };
  const make = () => {
    const mine = createAddressGuide(target, {
      api: () => now.current.app,
      onState: () => now.current.tell(),
      onSaved: () => invalidateConnectors(now.current.qc),
      onSetup: (setup, name) => now.current.onSetup(setup, name, mine.state().where),
      where: options.where ?? null,
    });
    return mine;
  };
  const [guide, setGuide] = useState(make);
  const closed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once for this mount
  useEffect(() => {
    let mine = guide;
    // StrictMode mounts twice, so a closed one is made anew.
    if (closed.current) {
      mine = make();
      closed.current = false;
      setGuide(mine);
    }
    return () => {
      closed.current = true;
      mine.close();
    };
  }, []);
  return { ...guide.state(), guide };
}
export type AddressGuideHook = ReturnType<typeof useAddressGuide>;
