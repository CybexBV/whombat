/** The pickers both Home question forms share: a choice the person makes, and the private Chats they may ask in. */
import { useEffect, useRef, useState } from 'react';
import { type HomeChatSource, type HomeDestination, homeDestinations } from './homeQuestion';
import type { HomeAskOption } from './homeSnapshot';

export interface HomePicker {
  label: string;
  choices: readonly HomeAskOption[];
  selected: string;
  select: (id: string) => void;
}
/** `initial` is only a wish: it counts once it is among the choices, as any pick does. */
export function usePick(
  label: string,
  choices: readonly HomeAskOption[],
  auto = false,
  initial = '',
): HomePicker {
  const [picked, select] = useState(initial);
  return {
    label,
    choices,
    selected:
      choices.find((o) => o.id === picked)?.id ??
      (auto && !picked && choices.length === 1 ? (choices[0]?.id ?? '') : ''),
    select,
  };
}

/** Reachable assistants are read only while the person has the form open. */
export function useDestinations(sources: readonly HomeChatSource[]) {
  const [options, set] = useState<HomeDestination[] | null>(null);
  const stamp = JSON.stringify(sources.map((s) => [s.device, s.name, s.owner, s.session?.state().status]));
  const current = useRef(sources);
  current.current = sources;
  // biome-ignore lint/correctness/useExhaustiveDependencies: changes in the available boxes restart the read
  useEffect(() => {
    let live = true;
    set(null);
    void homeDestinations(current.current).then((list) => {
      if (live) set(list);
    });
    return () => {
      live = false;
    };
  }, [stamp]);
  return options;
}
