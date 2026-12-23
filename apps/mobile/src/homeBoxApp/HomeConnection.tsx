/**
 * One saved connection on the phone (Home API 2.60): how it is and why, its address, protection and when its login was
 * set, what it brings, and Test, Change, Change login, Switch off and Remove, each checked with the box first. Above
 * Connectors, what came back from a backup waits here for the owner's yes.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  brokerAccessList,
  type ConnectionRow,
  type ConnectionsSummary,
  type ConnectionsWords,
  connectionChangeProblemText,
  connectionPreviewView,
  connectionProblemText,
  connectionRowView,
  connectionSavedChoice,
  connectionsAttention,
  connectionsWords,
} from '@whombat/client/home-box-app';
import {
  type SetupChangeHook,
  useBrokerTopics,
  useConnection,
  useConnectionTest,
  useSetupChange,
  useSourcesSetup,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Button } from '../ui/primitives';
import { useTextRoom } from '../ui/textRoom';
import { EndRow, ON_PAGE } from './connectorLook';
import {
  type ConnectionChoices,
  type ConnectionNext,
  HomeConnectionGuide,
  PreviewLines,
} from './HomeConnectionGuide';
import { AccessNote, ChangeOutcome, Plain, Quiet, SetupCard } from './HomeConnectionParts';
import type { HomeBoxHere } from './here';
import { PlainButton } from './parts';
import { Note } from './setupNote';

interface Props {
  here: HomeBoxHere;
  connection: string;
  choices: ConnectionChoices;
  next: ConnectionNext;
  o: HomeViewOptions;
  close: () => void;
}
type Kind = 'change' | 'login' | 'identity';

export function HomeConnection({ here, connection, choices, next, o, close }: Props) {
  const w = connectionsWords(o.locale);
  const setup = useSourcesSetup(here, 'connections');
  const read = useConnection(here, connection, setup.ready);
  const [guide, setGuide] = useState<{ kind: Kind; row: ConnectionRow } | null>(null);
  if (guide)
    return (
      <HomeConnectionGuide
        here={here}
        family={guide.row.family}
        start={{ kind: guide.kind, connection: guide.row }}
        choices={choices}
        next={next}
        o={o}
        close={() => setGuide(null)}
      />
    );
  if (!read.data)
    return (
      <SetupCard title={w.page.title}>
        <AccessNote access={setup.access} w={w} />
        {read.isError ? (
          <>
            <Note warn live>
              {w.page.gone}
            </Note>
            <Button variant="secondary" label={w.back} onPress={close} />
          </>
        ) : setup.ready ? (
          <Quiet live>{w.access.loading}</Quiet>
        ) : null}
      </SetupCard>
    );
  const row = read.data.connection;
  return (
    <Saved
      here={here}
      data={read.data}
      w={w}
      o={o}
      setup={setup}
      next={next}
      close={close}
      open={(kind) => setGuide({ kind, row })}
    />
  );
}

function Saved({
  here,
  data,
  w,
  o,
  setup,
  next,
  close,
  open,
}: {
  here: HomeBoxHere;
  data: NonNullable<ReturnType<typeof useConnection>['data']>;
  w: ConnectionsWords;
  o: HomeViewOptions;
  setup: ReturnType<typeof useSourcesSetup>;
  next: ConnectionNext;
  close: () => void;
  open: (kind: Kind) => void;
}) {
  const theme = useTheme();
  const { connection: row, items, settings } = data;
  const view = connectionRowView(row, o);
  const tried = useConnectionTest(here, row.connection);
  const change = useSetupChange(here, 'connections.setup', data.revision);
  const [topics, showTopics] = useState(false);
  const removed = !!change.saved && change.change?.kind === 'remove' && !change.undone;
  const busy = !setup.ready || !!change.busy;
  const tested = tried.state;
  const trouble = tested.is === 'tested' ? tested.problem : null;
  // Test can say so before the page has read the connection again.
  const changed = row.state === 'changed' || trouble === 'changed';
  const push = row.via?.push;
  const facts = [
    [w.page.address, view.address],
    [w.page.protection, view.protection],
    [w.login.title, view.login],
  ].filter((f): f is [string, string] => !!f[1]);
  return (
    <View style={{ gap: 16 }} testID={`connection-page-${row.state}`}>
      <SetupCard title={row.name} sub={view.state}>
        <AccessNote access={setup.access} w={w} />
        {changed ? (
          <>
            <Note warn live testID="connection-changed">
              {w.identity.changed}
            </Note>
            <Button label={w.page.check} disabled={busy} onPress={() => open('identity')} />
          </>
        ) : null}
        {row.takenOver ? <Quiet>{w.page.takenOver}</Quiet> : null}
        {facts.map(([name, value]) => (
          <View key={name} style={{ gap: 1 }}>
            <Text size={13} color={theme.colors.mut}>
              {name}
            </Text>
            <Plain>{value}</Plain>
          </View>
        ))}
        {tested.is === 'busy' ? <Quiet live>{w.page.testing}</Quiet> : null}
        {(tested.is === 'tested' && !changed) || tested.is === 'failed' ? (
          <Note live warn={tested.is === 'failed' || !!trouble} testID="connection-test">
            {tested.is === 'failed'
              ? w.access.failed
              : trouble
                ? connectionProblemText(trouble, row.family, w)
                : w.page.tested}
          </Note>
        ) : null}
        {removed ? null : (
          <View style={{ gap: 10 }}>
            {push ? (
              <Button label={w.next.devices} disabled={!setup.ready} onPress={() => next.devices(push)} />
            ) : null}
            {row.state === 'held' ? (
              <Button
                label={w.held.use}
                disabled={busy}
                onPress={() => change.ask({ kind: 'resume', connections: [row.connection] })}
              />
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <PlainButton
                label={w.page.test}
                disabled={busy || tested.is === 'busy' || row.state === 'off'}
                onPress={tried.test}
              />
              <PlainButton label={w.page.settings} disabled={busy} onPress={() => open('change')} />
            </View>
            {row.address && view.loginKind !== 'none' ? (
              <Button
                variant="secondary"
                label={w.login.change}
                disabled={busy}
                onPress={() => open('login')}
              />
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {row.state === 'held' || row.state === 'setup' ? null : (
                <PlainButton
                  label={settings.on ? w.page.off : w.page.on}
                  disabled={busy}
                  onPress={() =>
                    change.ask({
                      kind: 'settings',
                      connection: row.connection,
                      settings: { ...settings, on: !settings.on, items: items.map(connectionSavedChoice) },
                    })
                  }
                />
              )}
              <PlainButton
                danger
                label={w.page.remove}
                disabled={busy}
                onPress={() => change.ask({ kind: 'remove', connection: row.connection })}
              />
            </View>
          </View>
        )}
        <Asked
          change={change}
          w={w}
          o={o}
          lead={change.change?.kind === 'remove' ? w.page.removeLead : null}
        />
        {removed ? <Button variant="secondary" label={w.next.done} onPress={close} /> : null}
      </SetupCard>
      {items.length ? (
        <SetupCard title={items[0]?.kind === 'camera' ? w.page.cameras : w.page.players}>
          {items.map((i) => (
            <Plain key={i.item} bold>
              {i.name}
            </Plain>
          ))}
        </SetupCard>
      ) : null}
      {row.family === 'mqtt' && setup.ready ? (
        <SetupCard title={w.page.topics}>
          {topics ? <Topics here={here} row={row} w={w} o={o} /> : null}
          <Button
            variant="secondary"
            label={topics ? w.login.hide : w.login.show}
            accessibilityLabel={`${topics ? w.login.hide : w.login.show} · ${w.page.topics}`}
            onPress={() => showTopics(!topics)}
          />
        </SetupCard>
      ) : null}
    </View>
  );
}

/** A change the box has checked: what it does, then Save or Cancel. */
function Asked({
  change,
  w,
  o,
  lead,
}: {
  change: SetupChangeHook<'connections.setup'>;
  w: ConnectionsWords;
  o: HomeViewOptions;
  lead: string | null;
}) {
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  const { preview } = change;
  return (
    <>
      {change.busy === 'preview' ? <Quiet live>{w.check.busy}</Quiet> : null}
      {preview ? (
        <View style={{ gap: 12 }} testID={`connection-preview-${preview.kind}`}>
          {lead ? <Plain>{lead}</Plain> : null}
          <PreviewLines view={connectionPreviewView(preview, w)} w={w} />
          <Button
            label={
              preview.kind === 'remove' ? w.page.remove : preview.kind === 'resume' ? w.held.use : w.save
            }
            busy={change.busy === 'confirm'}
            onPress={change.confirm}
          />
          <Button variant="secondary" label={w.cancel} disabled={!!change.busy} onPress={change.clear} />
        </View>
      ) : null}
      <ChangeOutcome
        change={change}
        problem={problem}
        saved={change.change?.kind === 'remove' ? w.removed : w.changed}
        o={o}
      />
    </>
  );
}

function Topics({
  here,
  row,
  w,
  o,
}: {
  here: HomeBoxHere;
  row: ConnectionRow;
  w: ConnectionsWords;
  o: HomeViewOptions;
}) {
  const read = useBrokerTopics(here, row.connection, true);
  if (read.isError)
    return (
      <Quiet warn live>
        {w.access.failed}
      </Quiet>
    );
  if (!read.data) return <Quiet live>{w.access.loading}</Quiet>;
  if (!read.data.length) return <Quiet>{w.page.noTopics}</Quiet>;
  const text = brokerAccessList(read.data);
  return (
    <>
      {read.data.map((t) => (
        <Text key={`${t.access}-${t.topic}`} size={13} mono lh={1.5}>
          {`${t.topic} · ${t.access === 'read' ? w.page.read : w.page.write}`}
        </Text>
      ))}
      <Button
        variant="secondary"
        wrap
        label={w.page.copyAcl}
        onPress={() => void copyToClipboard(text, w.page.copied, o.locale)}
      />
    </>
  );
}

/** The top of Connectors after a restore, or when an older file on the box didn't read. Nothing otherwise. */
export function HomeConnectionsAttention({
  here,
  summary,
  o,
}: {
  here: HomeBoxHere;
  summary: ConnectionsSummary | null;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const room = useTextRoom();
  const w = connectionsWords(o.locale);
  const change = useSetupChange(here, 'connections.setup', summary?.revision);
  const attention = connectionsAttention(summary);
  if (!attention && !change.saved) return null;
  const { held, refused } = attention ?? { held: [], refused: false };
  return (
    <>
      {refused ? (
        <Note warn testID="connections-older">
          {w.older.refused}
        </Note>
      ) : null}
      {held.length || change.saved ? (
        <SetupCard title={w.held.title} sub={w.held.lead} testID="connections-held">
          {held.map((row) => (
            <EndRow
              key={row.connection}
              inset={ON_PAGE + 2 + 32}
              gap={8}
              words={[
                { text: row.name, size: 14.5 },
                { text: w.family[row.family], size: 13 },
              ]}
              endWidth={room.button(w.page.remove, 13.5, 26)}
              end={
                <PlainButton
                  grow={false}
                  label={w.page.remove}
                  accessibilityLabel={`${w.page.remove} · ${row.name}`}
                  disabled={!!change.busy}
                  onPress={() => change.ask({ kind: 'remove', connection: row.connection })}
                />
              }
            >
              <Plain bold>{row.name}</Plain>
              <Text size={13} color={theme.colors.mut}>
                {w.family[row.family]}
              </Text>
            </EndRow>
          ))}
          {held.length && !change.preview ? (
            <Button
              label={w.held.use}
              disabled={!!change.busy}
              onPress={() => change.ask({ kind: 'resume', connections: held.map((r) => r.connection) })}
            />
          ) : null}
          <Asked
            change={change}
            w={w}
            o={o}
            lead={change.change?.kind === 'remove' ? w.page.removeLead : held.map((r) => r.name).join(' · ')}
          />
        </SetupCard>
      ) : null}
    </>
  );
}
