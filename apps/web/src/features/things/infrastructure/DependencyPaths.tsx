import { infrastructurePath } from '@whombat/client';
import type { InfrastructureNode } from '@whombat/core';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import styles from './Infrastructure.module.css';
import { type Page, Portion } from './shared';

/** Mount paths only when requested. A switch may have hundreds of indirect users. */
export function ShowWhy({ T, name, children }: { T: Page['T']; name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={styles.showWhy}
        aria-expanded={open}
        aria-label={`${T.showWhy} · ${name}`}
        onClick={() => setOpen(!open)}
      >
        {T.showWhy} <Icon icon={ChevronRight} />
      </button>
      {open ? <div className={styles.evidence}>{children}</div> : null}
    </>
  );
}

export function DependencyPaths({
  page,
  sources,
  target,
}: {
  page: Page;
  sources: InfrastructureNode[];
  target: string;
}) {
  return (
    <Portion items={sources} step={4} T={page.T}>
      {(shown) =>
        shown.map((source) => <DependencyPath key={source.id} page={page} from={source.id} to={target} />)
      }
    </Portion>
  );
}

function DependencyPath({ page: { view, T, choose }, from, to }: { page: Page; from: string; to: string }) {
  const steps = useMemo(() => {
    const path = infrastructurePath(view, from, to);
    return path.map((node, i) => ({
      node,
      edge: i
        ? view.edges.find((e) => e.from === path[i - 1]?.id && e.to === node.id && e.kind !== 'backs_up_to')
        : undefined,
    }));
  }, [view, from, to]);
  if (steps.length < 2) return null;
  return (
    <ol
      className={styles.path}
      aria-label={`${T.dependsOn} · ${steps[0]?.node.name} → ${steps.at(-1)?.node.name}`}
    >
      {steps.map(({ node, edge }) => (
        <li key={node.id}>
          {edge ? (
            <span className={styles.hop}>
              <span>
                {T.relation[edge.kind]}
                <span className={styles.meta}>{T.evidence[edge.evidence]}</span>
              </span>
              <Icon icon={ArrowRight} />
            </span>
          ) : null}
          <button type="button" className={styles.mapLink} onClick={() => choose(node.id)}>
            {node.name}
          </button>
        </li>
      ))}
    </ol>
  );
}
