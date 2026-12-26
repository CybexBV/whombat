/** Only the directory is filtered. Following a link always uses the complete graph returned by the box. */
import type { MarkLike } from '@whombat/brand';
import {
  type InfrastructureRow,
  type infrastructureDetail,
  infrastructureRows,
  type infrastructureText,
} from '@whombat/client';
import type {
  InfrastructureEdge,
  InfrastructureNode,
  InfrastructureView,
  RecurringProblem,
} from '@whombat/core';
import { type ReactElement, useDeferredValue, useMemo, useState } from 'react';
import { FlatList, type RefreshControlProps, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { MonoLabel } from '../../ui/assistant';
import { Activity, ArrowDown, ArrowUp, CalendarClock, Network } from '../../ui/icons';
import { RowChevron } from '../../ui/ListRow';
import { Button, Chip, QuietText, Section, SectionLabel } from '../../ui/primitives';
import { levelTextColor, StatusMark } from '../../ui/statusMark';
import { Touchable } from '../../ui/Touchable';
import { SearchField } from '../SearchScreen';
import { DependencyPaths } from './DependencyPaths';
import { NodeTile } from './NodeLink';

type Words = ReturnType<typeof infrastructureText>;
type Marks = ReadonlyMap<string, MarkLike | null>;
type Detail = NonNullable<ReturnType<typeof infrastructureDetail>>;

export interface Page {
  T: Words;
  view: InfrastructureView;
  marks: Marks;
  nodes: ReadonlyMap<string, InfrastructureNode>;
  uncertain: boolean;
  currentId?: string;
  head: ReactElement;
  refreshControl: ReactElement<RefreshControlProps>;
  contentContainerStyle: { paddingBottom: number };
  select: (node: InfrastructureNode) => void;
  ask: (item: InfrastructureNode | RecurringProblem) => void;
}

function Status({ row }: { row: InfrastructureRow }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <StatusMark level={row.level} />
      <Text
        size={13.5}
        lh={1.4}
        color={row.level === 'connected' ? theme.colors.mut : levelTextColor(theme, row.level)}
        style={{ flex: 1 }}
      >
        {`${row.kind} · ${row.status}`}
      </Text>
    </View>
  );
}

/** A row's title, link and activity stay together as a single stop for TalkBack and VoiceOver. */
function NodeRow({
  page,
  row,
  link,
  evidence,
}: {
  page: Page;
  row: InfrastructureRow;
  link?: string;
  evidence?: string;
}) {
  const theme = useTheme();
  const { node, activity } = row;
  const label = [node.name, row.kind, row.status, link, evidence, activity].filter(Boolean).join(', ');
  return (
    <Touchable
      onPress={() => page.select(node)}
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={12}
      style={{
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 10,
        marginHorizontal: 8,
        borderRadius: 12,
      }}
    >
      <NodeTile node={node} marks={page.marks} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15.5} weight={600} lh={1.3}>
          {node.name}
        </Text>
        <Status row={row} />
        {link ? (
          <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
            {link}
            {evidence ? <Text size={13} color={theme.colors.mut}>{` · ${evidence}`}</Text> : null}
          </Text>
        ) : null}
        {activity ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Activity size={15} color={theme.colors.brand} />
            <Text size={14} weight={500} lh={1.35} color={theme.colors.brand} style={{ flex: 1 }}>
              {activity}
            </Text>
          </View>
        ) : null}
      </View>
      <RowChevron />
    </Touchable>
  );
}

export function DependencyMap(page: Page) {
  const { view, T, head, nodes, refreshControl, contentContainerStyle } = page;
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const [inUse, setInUse] = useState(false);
  const rows = useMemo(() => infrastructureRows(view, search, rawLocale), [view, search, rawLocale]);
  const active = useMemo(() => rows.filter((r) => r.activity), [rows]);
  // Show one direct link even for things that only have incoming links, such as a gateway.
  const links = useMemo(() => {
    const lines = new Map<string, string>();
    const incoming = new Map<string, string>();
    for (const edge of view.edges) {
      const name = nodes.get(edge.to)?.name;
      const source = nodes.get(edge.from)?.name;
      if (!name || !source || edge.to === edge.from) continue;
      if (!lines.has(edge.from)) lines.set(edge.from, `${T.relation[edge.kind]} ${name}`);
      if (!incoming.has(edge.to)) incoming.set(edge.to, `${T.usedBy} ${source}`);
    }
    return { lines, incoming };
  }, [T, nodes, view.edges]);
  return (
    <FlatList
      data={inUse ? active : rows}
      keyExtractor={(row) => row.node.id}
      renderItem={({ item }) => (
        <NodeRow
          row={item}
          page={page}
          link={links.lines.get(item.node.id) ?? links.incoming.get(item.node.id)}
        />
      )}
      contentContainerStyle={contentContainerStyle}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={refreshControl}
      ListHeaderComponent={
        <>
          {head}
          {view.nodes.length ? (
            <View style={{ paddingHorizontal: 16, gap: 8 }}>
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {T.select}
              </Text>
              <SearchField
                value={query}
                onChange={setQuery}
                label={T.search}
                clearLabel={T.clearSearch}
                autoFocus={false}
              />
              <View
                accessibilityRole="tablist"
                accessibilityLabel={T.map}
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  columnGap: 8,
                  rowGap: 14,
                  paddingVertical: 8,
                }}
              >
                <Chip label={T.all} count={rows.length} active={!inUse} onPress={() => setInUse(false)} />
                <Chip label={T.inUse} count={active.length} active={inUse} onPress={() => setInUse(true)} />
              </View>
            </View>
          ) : null}
        </>
      }
      ListEmptyComponent={
        !view.nodes.length ? (
          <QuietText>{T.empty}</QuietText>
        ) : search.trim() ? (
          <QuietText>{T.noResults}</QuietText>
        ) : page.uncertain ? null : (
          <QuietText>{T.noActivity}</QuietText>
        )
      }
    />
  );
}

type Group = 'inUse' | 'dependsOn' | 'usedBy' | 'affected';
type Neighbour = { node: InfrastructureNode; edge?: InfrastructureEdge };
const PREVIEW = 4;

/** The map's neighbours and potential interruptions can each number in the thousands. Only draw visible rows. */
export function NodeDetails({ detail, onOpen, ...page }: Page & { detail: Detail; onOpen?: () => void }) {
  const theme = useTheme();
  const { view, T, head, refreshControl, contentContainerStyle } = page;
  const { rawLocale } = useI18n();
  const { node, affected, dependsOn, usedBy, active } = detail;
  const [expanded, setExpanded] = useState<Partial<Record<Group, boolean>>>({});
  const rows = useMemo(
    () => new Map(infrastructureRows(view, '', rawLocale).map((r) => [r.node.id, r])),
    [view, rawLocale],
  );
  const selected = rows.get(node.id);
  const linked = dependsOn.length + usedBy.length;
  const groups: { key: Group; links: Neighbour[] }[] = [
    { key: 'inUse', links: active.map((n) => ({ node: n })) },
    { key: 'dependsOn', links: dependsOn },
    { key: 'usedBy', links: usedBy },
    { key: 'affected', links: affected.map((n) => ({ node: n })) },
  ];
  const entries = groups.flatMap(({ key, links }) => {
    const visible = expanded[key] ? links : links.slice(0, PREVIEW);
    return visible.map((link, index) => ({
      ...link,
      group: key,
      count: links.length,
      first: index === 0,
      last: index === visible.length - 1,
    }));
  });

  return (
    <FlatList
      contentContainerStyle={contentContainerStyle}
      refreshControl={refreshControl}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={entries}
      keyExtractor={({ node: n, group, edge }) => JSON.stringify([group, n.id, edge?.kind, edge?.evidence])}
      ListHeaderComponent={
        <>
          {head}
          <View style={{ paddingHorizontal: 18, gap: 5, paddingBottom: 14 }}>
            {selected ? <Status row={selected} /> : null}
            {node.observedAt ? (
              <Text size={13.5} color={theme.colors.mut}>
                {T.observed(node.observedAt, view.timeZone)}
              </Text>
            ) : null}
            {affected.length || !page.uncertain ? (
              <Text size={14} weight={500} lh={1.4}>
                {!linked ? T.noLinks : affected.length ? T.affectedCount(affected.length) : T.noAffected}
              </Text>
            ) : null}
            {!active.length && !page.uncertain ? (
              <Text size={14} color={theme.colors.mut}>
                {T.noActivity}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              <Button label={T.ask} onPress={() => page.ask(node)} wrap />
              {onOpen ? <Button label={T.details} onPress={onOpen} variant="secondary" wrap /> : null}
            </View>
          </View>
          <Section>
            <View style={{ padding: 14, flexDirection: 'row', gap: 12 }}>
              <CalendarClock size={20} color={theme.colors.brand} />
              <View style={{ flex: 1, gap: 5 }}>
                <MonoLabel>{T.changeWindow}</MonoLabel>
                <Text size={15} weight={600} lh={1.4}>
                  {T.window(view)}
                </Text>
                <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
                  {T.windowHint}
                </Text>
              </View>
            </View>
          </Section>
        </>
      }
      renderItem={({ item }) => {
        const { group, count, first, last, edge, node: other } = item;
        const row = rows.get(other.id);
        if (!row) return null;
        const Arrow =
          group === 'dependsOn'
            ? ArrowDown
            : group === 'usedBy'
              ? ArrowUp
              : group === 'inUse'
                ? Activity
                : Network;
        const link =
          edge && (group === 'usedBy' ? `${T.relation[edge.kind]} ${node.name}` : T.relation[edge.kind]);
        const more = expanded[group] ? T.showLess : T.showMore;
        return (
          <>
            {first ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingHorizontal: 18,
                  marginTop: 6,
                  borderTopColor: theme.colors.line,
                  borderTopWidth: 1,
                  paddingTop: 6,
                }}
              >
                <Arrow size={16} color={theme.colors.mut} />
                <View style={{ flex: 1 }}>
                  <SectionLabel>{`${T[group].toUpperCase()} · ${count}`}</SectionLabel>
                </View>
              </View>
            ) : null}
            {group === 'inUse' ? (
              <ActivityRow page={page} node={other} current={other.id === node.id} />
            ) : (
              <NodeRow row={row} page={page} link={link} evidence={edge && T.evidence[edge.evidence]} />
            )}
            {group === 'affected' ? (
              <View style={{ paddingHorizontal: 18 }}>
                <DependencyPaths page={page} from={[other]} to={node} />
              </View>
            ) : null}
            {last && count > PREVIEW ? (
              <Button
                label={more}
                variant="quiet"
                wrap
                accessibilityLabel={`${more}, ${T[group]}`}
                accessibilityState={{ expanded: !!expanded[group] }}
                onPress={() => setExpanded((was) => ({ ...was, [group]: !was[group] }))}
                style={{ marginHorizontal: 16, marginVertical: 6 }}
              />
            ) : null}
          </>
        );
      }}
    />
  );
}

/** Some rows only have a backup at risk. Draw exactly the activity the box associated with this change. */
function ActivityRow({ page, node, current }: { page: Page; node: InfrastructureNode; current: boolean }) {
  const theme = useTheme();
  const lines = node.activities.map(
    (a) => `${page.T.activity(a)} · ${page.T.date(a.at, page.view.timeZone)}`,
  );
  const content = (
    <>
      <NodeTile node={node} marks={page.marks} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text size={15.5} weight={600}>
          {node.name}
        </Text>
        <Text size={14} color={theme.colors.brand} lh={1.4}>
          {lines.join('\n')}
        </Text>
      </View>
      {!current ? <RowChevron /> : null}
    </>
  );
  const style = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    padding: 10,
    marginHorizontal: 8,
    borderRadius: 12,
  } as const;
  return current ? (
    <View style={style}>{content}</View>
  ) : (
    <Touchable
      style={style}
      onPress={() => page.select(node)}
      accessibilityLabel={[node.name, ...lines].join(', ')}
      feedback="wash"
      ringRadius={12}
    >
      {content}
    </Touchable>
  );
}
