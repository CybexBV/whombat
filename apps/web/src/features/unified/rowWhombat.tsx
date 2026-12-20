import { applianceLink } from '@whombat/client/managed';
import type { MouseEvent } from 'react';
import type { AllBox, AllWhombatsValue } from './allContext';
import styles from './rowWhombat.module.css';
import { WhombatTag } from './WhombatMark';

/** Bind a mixed row's mark, spoken name, actions and links (including new tabs) to the same Whombat. */
export function rowWhombat(box: AllBox, { unified, active }: AllWhombatsValue) {
  const { device, name, accent } = box;
  return {
    device,
    name,
    tag: (
      <span className={styles.source} title={name}>
        <WhombatTag device={device} name={name} accent={accent} />
      </span>
    ),
    label: (text: string) => `${text}, ${name}`,
    href: (path: string) => applianceLink('', device, path),
    open: (path: string) => unified.open(device, path),
    follow: (path: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      unified.open(device, path);
    },
    // The shared approval check opens its chat through the last active Whombat.
    activate: () => {
      active.current = device;
    },
  };
}

export type RowWhombat = ReturnType<typeof rowWhombat>;
