import { type PowerTarget, usePowerImpact } from '@whombat/client/hosts/react';
import type { ComponentProps } from 'react';
import { ConfirmDialog } from '../parts';
import styles from '../Things.module.css';

type Props = Omit<ComponentProps<typeof ConfirmDialog>, 'confirmDisabled'> & {
  burrow: string;
  targets: readonly PowerTarget[];
};

/** A closed power menu must not read the map. Opening the question starts a new check. */
export function MaintenanceDialog(props: Props) {
  return props.open ? <OpenMaintenanceDialog {...props} /> : null;
}

function OpenMaintenanceDialog({ burrow, targets, children, ...dialog }: Props) {
  const { checking, lines } = usePowerImpact(burrow, targets);
  return (
    <ConfirmDialog {...dialog} confirmDisabled={checking}>
      <div
        role="status"
        className={styles.dialogBody}
        style={{ display: 'grid', gap: 8, overflowWrap: 'anywhere' }}
      >
        {lines.map(({ label, text }) => (
          <div key={label ?? text}>
            {label ? (
              <>
                <strong>{label}</strong> ·{' '}
              </>
            ) : null}
            {text}
          </div>
        ))}
      </div>
      {children}
    </ConfirmDialog>
  );
}
