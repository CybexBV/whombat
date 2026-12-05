import type { ReactNode } from 'react';
import styles from './managed.module.css';

/* Connection gate (terminal states) ----------------------------------------------------------------------- */

export function ConnectionGate({
  title,
  text,
  actions,
}: {
  title: string;
  text: string;
  actions: ReactNode;
}) {
  return (
    <main className={styles.gate}>
      <div className={styles.gateCard} role="alert">
        <h1 className={styles.gateTitle}>{title}</h1>
        <p className={styles.gateText}>{text}</p>
        <div className={styles.actions}>{actions}</div>
      </div>
    </main>
  );
}
