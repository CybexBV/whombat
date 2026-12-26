/** Keep the follow-up in sight. The dates and what changed nearby are evidence the owner can unfold. */
import { infrastructureHref } from '@whombat/client';
import type { InfrastructureNode, RecurringProblem } from '@whombat/core';
import { useMemo } from 'react';
import { FlatList, View } from 'react-native';
import { useNowLabel } from '../../data/BurrowProvider';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { MonoLabel } from '../../ui/assistant';
import { MessageCircle } from '../../ui/icons';
import { RowChevron } from '../../ui/ListRow';
import { Button, QuietText, Section } from '../../ui/primitives';
import { StatusMark } from '../../ui/statusMark';
import { Touchable } from '../../ui/Touchable';
import type { Page } from './DependencyMap';
import { DependencyPaths } from './DependencyPaths';
import { Disclosure } from './Disclosure';
import { NodeLink, NodeTile } from './NodeLink';

type ProblemsPage = Page & { openThread: (id: string) => void; open: (node: InfrastructureNode) => void };

export function RecurringProblems(page: ProblemsPage) {
  const { view, T, head, refreshControl, contentContainerStyle } = page;
  const byThing = useMemo(
    () => new Map(view.nodes.map((node) => [node.thingId ?? node.id, node])),
    [view.nodes],
  );
  return (
    <FlatList
      data={view.problems}
      contentContainerStyle={contentContainerStyle}
      refreshControl={refreshControl}
      ListHeaderComponent={head}
      ListEmptyComponent={<QuietText>{T.noProblems}</QuietText>}
      keyExtractor={(p) => JSON.stringify([p.thingId, p.check, p.subject, p.nature])}
      renderItem={({ item }) => <ProblemCard problem={item} page={page} byThing={byThing} />}
    />
  );
}

function ProblemCard({
  problem: p,
  byThing,
  page,
}: {
  problem: RecurringProblem;
  byThing: ReadonlyMap<string, InfrastructureNode>;
  page: ProblemsPage;
}) {
  const theme = useTheme();
  const {
    view: { timeZone },
    T,
  } = page;
  const node = byThing.get(p.thingId);
  const thread = p.threadRootId;
  const action = thread ? T.openThread : T.investigate;
  const follow = p.followUp;
  const checked = useNowLabel((now) =>
    follow?.checkedAt ? T.checked(follow.checkedAt, now, timeZone) : null,
  );
  const status = p.active ? T.active : T.resolved;
  const header = (
    <>
      {node ? <NodeTile node={node} marks={page.marks} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text size={17} weight={600} lh={1.3}>
          {p.name}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {p.active ? <StatusMark level={p.nature === 'down' ? 'notWorking' : 'needsLook'} /> : null}
          <Text
            size={13.5}
            weight={500}
            style={{ flex: 1 }}
            color={
              !p.active ? theme.colors.mut : p.nature === 'down' ? theme.colors.bad : theme.colors.warnText
            }
          >
            {status}
          </Text>
        </View>
      </View>
      {node ? <RowChevron /> : null}
    </>
  );
  const row = { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 12 } as const;

  return (
    <Section>
      <View style={{ padding: 16, gap: 9 }}>
        {node ? (
          <Touchable
            onPress={() => page.select(node)}
            accessibilityLabel={`${p.name}, ${status}, ${T.map}`}
            feedback="wash"
            ringRadius={10}
            style={row}
          >
            {header}
          </Touchable>
        ) : (
          <View style={row}>{header}</View>
        )}
        <Text size={15.5} lh={1.4}>
          {p.words}
        </Text>
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {T.pattern(p, timeZone)}
        </Text>
        {follow ? (
          <View style={{ padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2, gap: 5 }}>
            <MonoLabel>{T.followUp}</MonoLabel>
            <Text
              size={14}
              lh={1.45}
              color={
                follow.state === 'returned' || follow.state === 'unknown'
                  ? theme.colors.warnText
                  : theme.colors.ink2
              }
            >
              {T.follow(follow, timeZone)}
            </Text>
            {checked ? (
              <Text size={13} color={theme.colors.mut}>
                {checked}
              </Text>
            ) : null}
          </View>
        ) : null}
        {p.occurrences.length || p.changes.length || p.fixes.length ? (
          <Disclosure label={T.showMore} less={T.showLess} context={`${p.name}, ${p.words}`}>
            <Evidence problem={p} page={page} />
          </Disclosure>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button
            variant="secondary"
            wrap
            icon={MessageCircle}
            label={action}
            accessibilityLabel={`${action}, ${p.name}`}
            onPress={() => (thread ? page.openThread(thread) : page.ask(p))}
          />
          {node && infrastructureHref(node) ? (
            <Button
              variant="quiet"
              wrap
              label={T.details}
              accessibilityLabel={`${T.details}, ${p.name}`}
              onPress={() => page.open(node)}
            />
          ) : null}
        </View>
        {p.shared?.length ? (
          <SharedEvidence page={page} subjectId={p.thingId} clues={p.shared} byThing={byThing} />
        ) : null}
      </View>
    </Section>
  );
}

function SharedEvidence({
  page,
  subjectId,
  clues,
  byThing,
}: {
  page: Page;
  subjectId: string;
  clues: NonNullable<RecurringProblem['shared']>;
  byThing: ReadonlyMap<string, InfrastructureNode>;
}) {
  const theme = useTheme();
  const {
    T,
    view: { timeZone },
  } = page;
  return (
    <View style={{ gap: 6 }}>
      <MonoLabel>{T.shared}</MonoLabel>
      <Text size={13.5} lh={1.4} color={theme.colors.mut}>
        {T.sharedHint}
      </Text>
      {clues.map((clue) => {
        const dependency = page.nodes.get(clue.nodeId);
        const sources = [subjectId, ...clue.peers.map((peer) => peer.thingId)].flatMap(
          (id) => byThing.get(id) ?? [],
        );
        const summary = T.clueSummary(clue);
        return (
          <View
            key={clue.nodeId}
            style={{ gap: 6, borderTopColor: theme.colors.line, borderTopWidth: 1, paddingTop: 8 }}
          >
            <NodeLink
              page={page}
              node={dependency}
              label={clue.name}
              detail={`${T.kind[clue.kind]} · ${T.date(clue.lastAt, timeZone)}`}
            />
            {summary ? (
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {summary}
              </Text>
            ) : null}
            {clue.peers.map((peer) => (
              <NodeLink
                key={peer.thingId}
                page={page}
                node={byThing.get(peer.thingId)}
                label={T.cluePeer(peer)}
              />
            ))}
            {clue.incidents ? (
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {T.clueIncident(clue.incidents)}
              </Text>
            ) : null}
            {clue.changes.length ? <Changes changes={clue.changes} page={page} /> : null}
            {dependency && sources.length ? (
              <DependencyPaths page={page} from={sources} to={dependency} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function Evidence({ problem: p, page }: { problem: RecurringProblem; page: Page }) {
  const theme = useTheme();
  const {
    T,
    view: { timeZone },
  } = page;
  return (
    <View style={{ gap: 14, paddingBottom: 8 }}>
      {p.occurrences.length ? (
        <View style={{ gap: 6 }}>
          <MonoLabel>{T.occurrences}</MonoLabel>
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {p.occurrences.map((at) => T.date(at, timeZone)).join(' · ')}
          </Text>
        </View>
      ) : null}
      {p.changes.length ? (
        <View style={{ gap: 6 }}>
          <Changes changes={p.changes} page={page} />
          <Text size={13.5} lh={1.4} color={theme.colors.mut}>
            {T.correlation}
          </Text>
        </View>
      ) : null}
      {p.fixes.length ? (
        <View style={{ gap: 6 }}>
          <MonoLabel>{T.fixes}</MonoLabel>
          {p.fixes.map((f) => (
            <View key={`${f.at}:${f.words}`} style={{ gap: 2 }}>
              <Text size={14.5} lh={1.4} color={theme.colors.ink2}>
                {f.words}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {T.date(f.at, timeZone)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Changes({ changes, page }: { changes: RecurringProblem['changes']; page: Page }) {
  const theme = useTheme();
  const {
    T,
    view: { timeZone },
  } = page;
  return (
    <View style={{ gap: 6 }}>
      <MonoLabel>{T.changes}</MonoLabel>
      {changes.map((c) => (
        <View key={`${c.lastAt}:${c.words}`} style={{ gap: 2 }}>
          <Text size={14.5} lh={1.4} color={theme.colors.ink2}>
            {c.words}
          </Text>
          <Text
            size={13}
            color={theme.colors.mut}
          >{`${T.times(c.count)} · ${T.date(c.lastAt, timeZone)}`}</Text>
        </View>
      ))}
    </View>
  );
}
