import type { AssistantProjectsSection } from '../../app/shell/assistantSidebarModel';
import { cx } from '../../components/cx';
import { AppLink } from '../files/AppLink';
import { Dot } from './Dot';
import styles from './SidebarProjects.module.css';

/**
 * The busy projects under Projects in the sidebar, one step in on a quiet rail like Chat's rooms: each with its dot and
 * what is at work on it, then one row for the rest (“Three calm”) that opens All projects.
 */
export function SidebarProjects({ section }: { section: AssistantProjectsSection }) {
  if (!section.rows.length && !section.fold) return null;
  return (
    <div className={styles.rail} data-projects="">
      {section.rows.map((r) => (
        <AppLink
          key={r.id}
          href={r.href}
          className={cx(styles.row, r.selected && styles.on)}
          aria-current={r.selected ? 'page' : undefined}
          aria-label={r.ariaLabel}
          data-project={r.id}
        >
          <Dot dot={r.dot} />
          <span className={styles.name}>{r.label}</span>
          {r.count !== null ? (
            <span className={styles.count} aria-hidden="true">
              {r.count}
            </span>
          ) : null}
        </AppLink>
      ))}
      {section.fold ? (
        <AppLink href={section.fold.href} className={styles.row} data-projects-fold="">
          <Dot dot={section.fold.dot} />
          <span className={styles.name}>{section.fold.label}</span>
        </AppLink>
      ) : null}
    </div>
  );
}
