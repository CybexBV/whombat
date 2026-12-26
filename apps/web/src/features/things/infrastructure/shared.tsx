import { isBrandMark, type MarkLike } from '@whombat/brand';
import { BrandMark, WhombatLogo } from '@whombat/brand/react';
import { infrastructureHref, type infrastructureText } from '@whombat/client';
import type { InfrastructureNode, InfrastructureView, RecurringProblem } from '@whombat/core';
import {
  ArrowUpRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Monitor,
  Router,
  Server,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { AppLink } from '../parts';
import styles from './Infrastructure.module.css';

export interface Page {
  view: InfrastructureView;
  T: ReturnType<typeof infrastructureText>;
  marks: ReadonlyMap<string, MarkLike | null>;
  choose: (id: string) => void;
  ask: (item: InfrastructureNode | RecurringProblem) => void;
}

export function DetailsLink({ node, T }: { node: InfrastructureNode; T: Page['T'] }) {
  const href = infrastructureHref(node);
  return href ? (
    <AppLink href={href} className={styles.link}>
      {T.details} <Icon icon={ArrowUpRight} />
    </AppLink>
  ) : null;
}

const GLYPH = {
  server: Server,
  vm: Monitor,
  container: Box,
  storage: Database,
  network: Router,
  service: Boxes,
  device: Cpu,
};

export function NodeIcon({
  node,
  marks,
  size = 20,
}: {
  node: InfrastructureNode;
  marks: Page['marks'];
  size?: number;
}) {
  const mark =
    marks.get(node.thingId ?? node.id) ??
    (node.catalogId && isBrandMark(node.catalogId) ? node.catalogId : null);
  return (
    <span className={styles.logo} aria-hidden="true">
      {node.id === 'whombat' ? (
        <WhombatLogo height={size} />
      ) : mark ? (
        <BrandMark mark={mark} size={size} />
      ) : (
        <Icon icon={GLYPH[node.kind]} size={size} />
      )}
    </span>
  );
}

/** Bound the initial drawing even if a single switch serves the whole network. */
export function Portion<Item>({
  items,
  step,
  T,
  children,
}: {
  items: readonly Item[];
  step: number;
  T: Page['T'];
  children: (visible: readonly Item[]) => ReactNode;
}) {
  const [limit, setLimit] = useState(step);
  const more = items.length > limit;
  return (
    <>
      {children(items.slice(0, limit))}
      {items.length > step ? (
        <Button
          className={styles.more}
          variant="link"
          iconEnd={<Icon icon={more ? ChevronDown : ChevronUp} />}
          onClick={() => setLimit(more ? limit + step : step)}
        >
          {more ? T.showMore : T.showLess}
        </Button>
      ) : null}
    </>
  );
}
