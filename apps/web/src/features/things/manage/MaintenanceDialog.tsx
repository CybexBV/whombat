import { type PowerTarget, usePowerImpact } from '@whombat/client/hosts/react';
import { type ComponentProps, useId } from 'react';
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

function OpenMaintenanceDialog({ burrow, targets, body, children, ...dialog }: Props) {
  const { checking, advice, notice, details } = usePowerImpact(burrow, targets);
  const detailsId = useId();
  return (
    <ConfirmDialog {...dialog} confirmDisabled={checking}>
      <div className={styles.dialogBody} style={{ display: 'grid', gap: 8, overflowWrap: 'anywhere' }}>
        <div role="status">
          {advice ? <strong>{advice}</strong> : null}
          {notice ? <div>{notice}</div> : null}
        </div>
        {body ? <div>{body}</div> : null}
        {details ? (
          <button
            type="button"
            className={styles.cardLink}
            style={{ marginLeft: 0, justifySelf: 'start', minHeight: 44 }}
            aria-expanded={details.expanded}
            aria-controls={details.expanded ? detailsId : undefined}
            onClick={details.toggle}
          >
            {details.label}
          </button>
        ) : null}
        {details?.expanded ? (
          <div id={detailsId} style={{ display: 'grid', gap: 8 }}>
            {details.lines.map(({ label, text }) => (
              <div key={label ?? text}>
                {label ? <strong>{label} · </strong> : null}
                {text}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {children}
    </ConfirmDialog>
  );
}
