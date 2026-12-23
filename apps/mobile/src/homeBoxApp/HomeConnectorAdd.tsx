/**
 * Add a device: a search, what Home found with one card for each connector, what it can learn and what doesn't work yet
 * folded away, then everything that works with Home by category. The other ways in wait in a fold at the end. What each
 * card says is `connectorAdd`'s; a card's button does its action, or opens the connector's page.
 */
import {
  type AddCard,
  type AddFold,
  type AddTile,
  type ConnectorAdd,
  type ConnectorDirectoryFound,
  connectorPageWords,
  type TeachingAction,
} from '@whombat/client/home-box-app';
import { ScrollView, View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, ChevronRight, Radar } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { useTextRoom } from '../ui/textRoom';
import type { AddTogether } from './addTogether';
import type { DirectoryControls } from './connectorControls';
import { EndRow, LogoTile, ON_PAGE, QuietButton, QuietFold, ROW_ON_PAGE } from './connectorLook';
import { Pill } from './HomeChoices';
import { PendingCards } from './HomeConnectorPending';
import { MoreRows } from './HomeConnectorRows';
import { TogetherCard } from './HomeConnectorTogether';
import { HomeSettingsSearch } from './HomeSettingsSearch';

export function HomeConnectorAdd({
  add,
  controls,
  together,
  current,
  learningHint,
  learningBusy,
}: {
  add: ConnectorAdd;
  controls: DirectoryControls;
  together: AddTogether;
  /** A build that is going on. */
  current: TeachingAction | null;
  learningHint?: string | undefined;
  learningBusy: boolean;
}) {
  const { d, o } = controls;
  const theme = useTheme();
  const w = connectorPageWords(o.locale);
  const { batch } = together;
  const found = add.found.filter((card) => card.key !== batch?.family);
  const searching = !!d.query.trim();
  const tiles = d.category === 'all' ? add.groups : [{ category: d.category, title: null, tiles: add.tiles }];
  return (
    <>
      <View style={{ gap: 8 }}>
        <HomeSettingsSearch query={d.query} setQuery={d.setQuery} label={w.add.search} />
        {d.legacy ? <Quiet>{controls.w.older}</Quiet> : null}
      </View>
      <PendingCards controls={controls} items={d.pending} />
      {current ? (
        <Button
          wrap
          label={current.label}
          disabled={!!current.disabled}
          accessibilityLabel={current.spoken ?? current.label}
          onPress={() => current.run()}
        />
      ) : null}
      <View style={{ gap: 10 }} testID="connector-add-found">
        {found.length || batch ? <Heading>{w.add.found}</Heading> : null}
        {batch ? <TogetherCard batch={batch} together={together} controls={controls} /> : null}
        <MoreRows items={found} o={o} initial={12}>
          {(card) => <FoundCard key={card.key} card={card} controls={controls} together={together} />}
        </MoreRows>
        {d.canScan ? (
          <View>
            <QuietButton
              icon={Radar}
              label={d.scanning ? w.button.looking : w.button.lookAgain}
              busy={d.scanning}
              disabled={d.scanning}
              onPress={() => void d.scan()}
            />
            {d.scanFailed || d.discoveryFailed ? (
              <Text size={14} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
                {controls.w.discoveryFailed}
              </Text>
            ) : null}
          </View>
        ) : null}
        {add.learn || add.notYet ? (
          <HomeCard>
            {add.learn ? (
              <Fold key={`learn-${searching}`} fold={add.learn} open={searching} controls={controls} />
            ) : null}
            {add.learn && add.notYet ? <Line /> : null}
            {add.notYet ? (
              <Fold key={`not-${searching}`} fold={add.notYet} open={searching} controls={controls} />
            ) : null}
          </HomeCard>
        ) : null}
      </View>
      {add.empty ? (
        <Text size={15} lh={1.45} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {add.empty}
        </Text>
      ) : null}
      {add.tiles.length || d.category !== 'all' ? (
        <View style={{ gap: 10 }} testID="connector-add-all">
          <Heading>{w.add.all}</Heading>
          {d.categories.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 8 }}
              accessibilityRole="radiogroup"
              accessibilityLabel={w.add.all}
            >
              {d.categories.map((id) => (
                <Pill
                  key={id}
                  role="radio"
                  chosen={d.category === id}
                  label={controls.w.category[id]}
                  onPress={() => d.setCategory(id)}
                />
              ))}
            </ScrollView>
          ) : null}
          {tiles.map((group) => (
            <View key={group.category} style={{ gap: 10 }}>
              {group.title ? (
                <Text
                  size={14}
                  weight={600}
                  color={theme.colors.mut}
                  accessibilityRole="header"
                  style={{ marginTop: 4 }}
                >
                  {group.title}
                </Text>
              ) : null}
              {group.tiles.map((tile) => (
                <Tile key={tile.family} tile={tile} connected={w.add.have} controls={controls} />
              ))}
            </View>
          ))}
        </View>
      ) : null}
      <Tools
        tools={add.tools}
        controls={controls}
        // Before the catalogue these are the only ways in.
        open={d.legacy}
        learningHint={learningHint}
        learningBusy={learningBusy}
      />
    </>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <Text size={18} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
      {children}
    </Text>
  );
}
function Quiet({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={14} lh={1.45} color={theme.colors.mut}>
      {children}
    </Text>
  );
}
function Line() {
  const theme = useTheme();
  return <View style={{ height: 1, marginHorizontal: 14, backgroundColor: theme.colors.line }} />;
}

function FoundCard({
  card,
  controls,
  together,
}: {
  card: AddCard;
  controls: DirectoryControls;
  together: AddTogether;
}) {
  const theme = useTheme();
  const room = useTextRoom();
  const { d, choose, show, available } = controls;
  const family = d.families.find((f) => f.id === card.family);
  const action = card.action && available(card.action) ? card.action : null;
  const all = card.addAll.length > 1;
  const run = all
    ? () => void together.start({ family: card.key, name: card.name, logo: card.logo }, card.addAll)
    : action
      ? () => choose(action, family)
      : family
        ? () => show(family)
        : null;
  const first = card.items[0]?.item;
  const words = (
    <View style={{ gap: 2 }}>
      <Text size={16} weight={600} lh={1.3}>
        {card.name}
      </Text>
      <Text size={14} lh={1.4} color={theme.colors.mut}>
        {card.text}
      </Text>
      {card.note ? (
        <Text size={14} lh={1.4} color={theme.colors.ink2}>
          {card.note}
        </Text>
      ) : null}
    </View>
  );
  const logo = <LogoTile logo={card.logo} size={44} />;
  return (
    <HomeCard>
      <View style={{ padding: 12 }} testID={`connector-found-${card.key}`}>
        <EndRow
          inset={ROW_ON_PAGE}
          lead={family ? null : logo}
          leadWidth={family ? 0 : 44}
          words={[
            { text: card.name, size: 16 },
            { text: card.text, size: 14 },
            { text: card.note, size: 14 },
          ]}
          // Where the words open the page, the logo is part of what is pressed.
          endWidth={room.button(card.button) + (family ? 44 + 12 : 0)}
          end={
            run ? (
              <Button
                variant="secondary"
                label={card.button}
                disabled={all && !!together.batch?.busy}
                accessibilityLabel={[card.button, card.name, card.count === 1 ? first?.address : card.text]
                  .filter(Boolean)
                  .join(', ')}
                onPress={run}
                style={{ paddingHorizontal: 16 }}
              />
            ) : null
          }
        >
          {family ? (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={[card.name, card.text].join(', ')}
              accessibilityHint={card.note ?? undefined}
              feedback="fade"
              ringRadius={12}
              onPress={() => show(family)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
            >
              {logo}
              <View style={{ flex: 1, minWidth: 0 }}>{words}</View>
            </Touchable>
          ) : (
            words
          )}
        </EndRow>
      </View>
    </HomeCard>
  );
}

function Fold({ fold, open, controls }: { fold: AddFold; open: boolean; controls: DirectoryControls }) {
  return (
    <QuietFold title={fold.title} inset={14} open={open}>
      <Quiet>{fold.text}</Quiet>
      <MoreRows items={fold.items} o={controls.o}>
        {(found) => <Other key={found.item.id} found={found} controls={controls} />}
      </MoreRows>
    </QuietFold>
  );
}

/** Something no connector reads: its name, and the way to teach Home where there is one. */
function Other({ found, controls }: { found: ConnectorDirectoryFound; controls: DirectoryControls }) {
  const theme = useTheme();
  const room = useTextRoom();
  const { item, action, note } = found;
  const usable = action && controls.available(action) ? action : null;
  const detail = [item.model !== item.name ? item.model : null, item.address].filter(Boolean).join(' · ');
  return (
    <EndRow
      // The card's fold keeps 14 free at each side.
      inset={ON_PAGE + 2 + 28}
      gap={10}
      words={[
        { text: item.name, size: 15 },
        { text: detail, size: 13.5 },
        { text: usable && note, size: 13.5 },
      ]}
      endWidth={usable ? room.button(usable.label, 15, 30) : 0}
      end={
        usable ? (
          <Button
            variant="secondary"
            label={usable.label}
            accessibilityLabel={[usable.label, item.name, item.address].join(', ')}
            onPress={() => controls.choose(usable)}
            style={{ paddingHorizontal: 14 }}
          />
        ) : null
      }
    >
      <View style={{ gap: 1 }}>
        <Text size={15} weight={500} lh={1.35}>
          {item.name}
        </Text>
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {detail}
        </Text>
        {usable && note ? (
          <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
            {note}
          </Text>
        ) : null}
      </View>
    </EndRow>
  );
}

function Tile({
  tile,
  connected,
  controls,
}: {
  tile: AddTile;
  connected: string;
  controls: DirectoryControls;
}) {
  const theme = useTheme();
  const { d, show } = controls;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={tile.connected ? `${tile.name}, ${connected}` : tile.name}
      accessibilityHint={tile.line}
      feedback="wash"
      ringRadius={14}
      testID={`connector-tile-${tile.family}`}
      onPress={() => {
        const family = d.families.find((f) => f.id === tile.family);
        if (family) show(family);
      }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 68,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <LogoTile logo={tile.logo} size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15.5} weight={600} lh={1.3}>
          {tile.name}
        </Text>
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {tile.line}
        </Text>
        {tile.connected ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 }}>
            <Check size={14} color={theme.colors.okText} strokeWidth={2.25} />
            <Text size={13.5} color={theme.colors.okText}>
              {connected}
            </Text>
          </View>
        ) : null}
      </View>
    </Touchable>
  );
}

function Tools({
  tools: all,
  controls,
  open,
  learningHint,
  learningBusy,
}: {
  tools: ConnectorAdd['tools'];
  controls: DirectoryControls;
  open: boolean;
  learningHint: string | undefined;
  learningBusy: boolean;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const { d, o } = controls;
  const w = connectorPageWords(o.locale);
  const tools = all.filter(controls.available);
  if (!tools.length) return null;
  return (
    <HomeCard>
      <QuietFold title={w.add.tools} inset={14} open={open} testID="connector-add-tools">
        {tools.map((action) => {
          const learning = action.kind === 'learning';
          const disabled = learning && learningBusy;
          const hint =
            action.kind === 'discovery' ? t('homeConnect.allTools') : learning ? learningHint : null;
          return (
            <Touchable
              key={action.kind === 'device' ? action.maker : action.kind}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              accessibilityState={{ disabled }}
              disabled={disabled}
              feedback="wash"
              ringRadius={10}
              onPress={() =>
                controls.choose(
                  action,
                  action.kind === 'hue' ? d.families.find((f) => f.maker === 'hue') : undefined,
                )
              }
              style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text size={15} weight={600} lh={1.35} color={disabled ? theme.colors.mut : theme.colors.ink}>
                  {action.label}
                </Text>
                {hint ? <Quiet>{hint}</Quiet> : null}
              </View>
              <ChevronRight size={17} color={theme.colors.mut} />
            </Touchable>
          );
        })}
      </QuietFold>
    </HomeCard>
  );
}
