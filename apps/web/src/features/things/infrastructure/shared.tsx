import { isBrandMark, type MarkLike } from '@whombat/brand';
import { BrandMark, WhombatLogo } from '@whombat/brand/react';
import { infrastructureHref, type infrastructureText } from '@whombat/client';
import type { InfrastructureNode, InfrastructureView, RecurringProblem } from '@whombat/core';
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Monitor,
  Router,
  Search,
  Server,
} from 'lucide-react';
import { type ReactNode, type Ref, useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { Input } from '../../../components/Input';
import { AppLink } from '../parts';
import styles from './Infrastructure.module.css';

export interface Page {
  view: InfrastructureView;
  T: ReturnType<typeof infrastructureText>;
  marks: ReadonlyMap<string, MarkLike | null>;
  byId: ReadonlyMap<string, InfrastructureNode>;
  choose: (id: string) => void;
  ask: (item: InfrastructureNode | RecurringProblem) => void;
}

export function SearchField({
  T,
  label = T.search,
  value,
  onChange,
  clear,
  enter,
  input,
}: {
  T: Page['T'];
  label?: string;
  value: string;
  onChange: (value: string) => void;
  clear: () => void;
  enter: () => void;
  input?: Ref<HTMLInputElement>;
}) {
  return (
    <div className={styles.search}>
      <Icon icon={Search} size={17} />
      <Input
        ref={input}
        aria-label={label}
        placeholder={label}
        value={value}
        type="search"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') clear();
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) enter();
        }}
      />
    </div>
  );
}

export function MapLink({
  page,
  node,
  children,
  ref,
}: {
  page: Page;
  node: InfrastructureNode;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button ref={ref} className={styles.mapLink} type="button" onClick={() => page.choose(node.id)}>
      {children ?? node.name} <Icon icon={ArrowRight} size={14} />
    </button>
  );
}

export function DetailsLink({ node, T, named }: { node: InfrastructureNode; T: Page['T']; named?: boolean }) {
  const href = infrastructureHref(node);
  return href ? (
    <AppLink
      href={href}
      className={styles.link}
      aria-label={named ? `${T.details} · ${node.name}` : undefined}
    >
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
