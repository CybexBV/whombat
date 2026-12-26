/**
 * The list of routines on the phone, for a Home box that runs them (Home API 2.1; docs/design-handoff/home-automations/
 * NOTES.md 2–7, `automations-app`): the first part of Home → Routines from Home API 2.13, and the Automations tab
 * below it. The move's line while Home Assistant still runs something Home brought in, Find, All · On · Off with their
 * counts, New with the assistant for owners and admins who have one here, then the routines in groups (Whole home,
 * Several rooms, each room in Rooms' order), Templates and helpers, Flows and Scripts, and the closing line. On
 * Routines a group's heading folds it, a long list starts folded, and what many routines say about Home Assistant is
 * said once above them. With many routines those cards are far down, so beside New routine a way goes straight to each
 * that is shown here. Every page of the Home box's routines is read, so the groups and counts are whole; its live
 * messages keep them current.
 */
import {
  type HomeRoutinesGroup,
  type HomeRulesOptions,
  type HomeRulesShow,
  type HomeViewOptions,
  homeRoutineFolded,
  homeRoutinesListView,
  homeRoutineWords,
  homeRulesAssistantAsk,
  homeRulesClosing,
  homeRulesMoveLine,
  keepRoutineFolds,
  keptRoutineFolds,
} from '@whombat/client/home-box';
import { homeFlowsWords, homeOperationWords, homeWorkshopWords } from '@whombat/client/home-box-app';
import { useHomeRules } from '@whombat/client/home-box-app/react';
import { useRef, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { homeFill } from '../../data/homeSection';
import { HomeAsk } from '../../homeBoxApp/HomeQuestion';
import { HomeMoveRulesLine } from '../../homeBoxApp/moveOutside';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  Plus,
  Search,
  Workflow,
  X,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { hitSlopFor } from '../../ui/touchTarget';
import { HomeFlowsArea, homeFlowsHere } from './HomeFlows';
import { HomeGroups } from './HomeGroups';
import { HomeLightingImportsCard } from './HomeLightingRepair';
import { HomeSuggestions } from './HomeSuggestions';
import { HomeWorkshopTemplates, homeWorkshopHere } from './HomeWorkshop';
import { HomeWorkshopHelpers } from './HomeWorkshopHelpers';
import { HomeImportGapsCard, HomeSwitchReviewSheet } from './operationReview';
import { HomeCard, HomeHeading, HomeQuietLine, HomeSmallButton } from './parts';
import { HomeEditorButton, HomeRuleNote, HomeRuleRow } from './rules';
import {
  type HomeRulesHere,
  type HomeRulesNavigation,
  homeOperationReviewsHere,
  useHomeRulesKit,
} from './rulesHere';
import type { RuleRow } from './rulesTypes';
import { useHomeCheckNeeded } from './takeOver';

export function AutomationsTab({
  rules,
  o,
  navigation,
  homeBox,
  scrollTo,
}: {
  rules: HomeRulesHere;
  o: HomeViewOptions;
  navigation: HomeRulesNavigation;
  /** The Home box whose pages these are: an automation's page and the move stay its. */
  homeBox: string;
  /** Scrolls the page to this height in it; the tab's parts sit straight in the page's scroll. */
  scrollTo?: (y: number) => void;
}) {
  const theme = useTheme();
  const w = homeRoutineWords(o.locale, rules.minor);
  const all = useHomeRules(rules.app);
  const [show, setShow] = useState<HomeRulesShow>('all');
  const [find, setFind] = useState('');
  // As they left it, also where the page was put away and drawn again.
  const [folds, setFolds] = useState(() => keptRoutineFolds(rules.app));
  const [importsOpen, setImportsOpen] = useState(false);
  // Where Templates and helpers, and Flows and Scripts, start in the page, for the ways in beside New routine.
  const workshopAt = useRef<number | null>(null);
  const flowsHeading = useRef<View>(null);
  const flowsAt = useRef<number | null>(null);
  const kit = useHomeRulesKit(rules, o);
  const { names, roomOrder, assistant, options, switching, asking } = kit;
  useHomeCheckNeeded(switching, all.data?.rules, rules, o);
  const back = w.page.back;
  const onOpen = (rule: RuleRow) => navigation.push('HomeRule', { rule: rule.rule, back, homeBox });

  if (!all.data)
    return all.isError ? (
      <View style={{ gap: 10, paddingVertical: 12 }}>
        <Text size={14} color={theme.colors.mut}>
          {w.tab.loadError}
        </Text>
        <HomeSmallButton label={w.tab.retry} onPress={() => void all.refetch()} />
      </View>
    ) : (
      <View accessible accessibilityLabel={w.page.back} style={{ minHeight: 120 }} />
    );

  const list = all.data.rules;
  const said: HomeRulesOptions = { ...o, minor: rules.minor };
  const view = homeRoutinesListView(list, { ...said, names, show, find, roomOrder, folds });
  const rowOptions = { ...options, o: { ...said, haSaid: view.haSaid } };
  const fold = (group: HomeRoutinesGroup) => {
    const next = homeRoutineFolded(folds, group.key, !group.open, { show, find });
    keepRoutineFolds(rules.app, next);
    setFolds(next);
  };
  const move = homeRulesMoveLine(list, { ...o, role: rules.role });
  const ask = (about: Parameters<typeof homeRulesAssistantAsk>[0]) =>
    void asking.ask(homeRulesAssistantAsk(about, rules.home, o), back, navigation);
  const workshop = homeWorkshopHere(rules, o, names);
  const flows = homeFlowsHere(rules, o, names);
  // Just above where a part starts, once the page has laid it out.
  const jumpTo = (y: number | null) => {
    if (y !== null) scrollTo?.(Math.max(0, y - 8));
  };

  return (
    <>
      <HomeSwitchReviewSheet rules={rules} kit={kit} />
      {move ? <HomeMoveRulesLine box={homeBox} back={back} view={move} /> : null}
      <FindField value={find} onChange={setFind} placeholder={w.tab.find} />
      <ShowSwitch
        label={w.tab.show}
        value={show}
        onChange={setShow}
        items={[
          { id: 'all', label: w.tab.all, count: view.counts.all },
          { id: 'on', label: w.tab.on, count: view.counts.on },
          { id: 'off', label: w.tab.off, count: view.counts.off },
        ]}
      />
      {rules.may ? (
        <HomeEditorButton
          primary
          icon={Plus}
          label={w.newRule}
          onPress={() => navigation.push('HomeRuleEdit', { back, homeBox })}
        />
      ) : null}
      {(workshop || flows) && scrollTo ? (
        // With many routines Templates and helpers, and Flows and Scripts after them, are far down the tab: these
        // go straight there. Side by side while they fit, one under the other with large text.
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 4 }}>
          {workshop ? (
            <HomeEditorButton
              icon={Layers}
              label={homeWorkshopWords(o.locale).templates.jump}
              onPress={() => jumpTo(workshopAt.current)}
            />
          ) : null}
          {flows ? (
            <HomeEditorButton
              icon={Workflow}
              label={homeFlowsWords(o.locale).card.jump}
              onPress={() => {
                if (flowsAt.current === null) return;
                jumpTo(flowsAt.current);
                const heading = flowsHeading.current;
                if (heading)
                  void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
                    if (on && heading === flowsHeading.current)
                      AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
                  });
              }}
            />
          ) : null}
        </View>
      ) : null}
      {rules.may ? <HomeAsk start={{ kind: 'rule' }} /> : null}
      <HomeSuggestions
        rules={rules}
        o={o}
        open={(rule) => navigation.push('HomeRule', { rule, back, homeBox })}
      />
      {asking.failed ? <HomeRuleNote text={w.agent.failed} /> : null}
      {switching.error ? <HomeRuleNote text={w.note.failed} /> : null}
      {view.shared.map((s) => (
        <HomeQuietLine key={s.line} icon={ArrowRightLeft} text={s.text} />
      ))}
      {view.empty ? (
        <Text size={14} color={theme.colors.mut} style={{ marginTop: 6 }}>
          {find.trim() ? homeFill(w.tab.noneFound, { find: find.trim() }) : w.tab.none}
        </Text>
      ) : null}
      {view.groups.map((group) => (
        <View key={group.key} style={view.folds ? { gap: 4 } : { gap: 10, marginTop: 10 }}>
          {view.folds ? (
            <FoldHeading group={group} onPress={() => fold(group)} />
          ) : (
            <HomeHeading title={group.title} count={group.count} />
          )}
          {group.open ? (
            <HomeCard>
              {group.rules.map((rule, i) => (
                <HomeRuleRow
                  key={rule.rule}
                  row={rule}
                  first={i === 0}
                  options={rowOptions}
                  onOpen={() => onOpen(rule)}
                  {...(assistant && { onEdit: () => ask({ kind: 'rule', name: rule.name }) })}
                  {...(rules.may && {
                    onChange: () => navigation.push('HomeRuleEdit', { rule: rule.rule, back, homeBox }),
                  })}
                />
              ))}
            </HomeCard>
          ) : null}
        </View>
      ))}
      {workshop ? (
        <View
          testID="home-workshop"
          style={{ gap: 14 }}
          onLayout={(e) => {
            workshopAt.current = e.nativeEvent.layout.y;
          }}
        >
          <HomeWorkshopTemplates
            helpers={
              <>
                <HomeWorkshopHelpers timeZone={o.timeZone} />
                <HomeGroups
                  timeZone={o.timeZone}
                  onOpenRule={(rule) => navigation.push('HomeRule', { rule, back, homeBox })}
                  onOpenDevice={(device) => navigation.push('HomeDevice', { device, back, homeBox })}
                  onBringIn={() =>
                    navigation.push('HomeBoxMigrate', { back, box: homeBox, step: 'bring_in' })
                  }
                  {...(rules.may && {
                    onStartRule: () => navigation.push('HomeRuleEdit', { back, homeBox }),
                  })}
                />
              </>
            }
            key={workshop.key}
            at={workshop}
            onOpenRule={(rule) => navigation.push('HomeRule', { rule, back, homeBox })}
          />
        </View>
      ) : null}
      {flows ? (
        <View
          testID="home-flows-place"
          onLayout={(e) => {
            flowsAt.current = e.nativeEvent.layout.y;
          }}
        >
          <HomeFlowsArea key={flows.key} at={flows} heading={flowsHeading} />
        </View>
      ) : null}
      {rules.may && homeOperationReviewsHere(rules) ? (
        <HomeEditorButton
          icon={Layers}
          label={homeOperationWords(o.locale).gaps.title}
          pressed={importsOpen}
          onPress={() => setImportsOpen(!importsOpen)}
        />
      ) : null}
      {importsOpen && rules.may && homeOperationReviewsHere(rules) ? (
        <>
          <HomeImportGapsCard rules={rules} locale={o.locale ?? null} />
          <HomeLightingImportsCard
            key={JSON.stringify([
              rules.scope.box,
              rules.scope.state.phase === 'open' && rules.scope.state.you.person,
            ])}
            rules={rules}
            o={o}
            onOpenRule={(rule) => navigation.push('HomeRule', { rule, back, homeBox })}
          />
        </>
      ) : null}
      <HomeQuietLine
        icon={Info}
        text={homeRulesClosing(rules.role, assistant?.name ?? null, rules.home, said)}
      />
    </>
  );
}

/** A room's heading that folds its routines away: its name, how many and how many are on, and which way it goes. */
function FoldHeading({ group, onPress }: { group: HomeRoutinesGroup; onPress: () => void }) {
  const theme = useTheme();
  const Arrow = group.open ? ChevronUp : ChevronDown;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={`${group.title}, ${group.count}`}
      accessibilityState={{ expanded: group.open }}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 48,
        paddingVertical: 8,
        paddingHorizontal: 2,
        borderBottomWidth: group.open ? 0 : 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      {/* Large text puts the count under a long name instead of squeezing it. */}
      <View
        style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 }}
      >
        <Text size={19} weight={700} tracking={-0.01}>
          {group.title}
        </Text>
        <Text size={13.5} color={theme.colors.mut}>
          {group.count}
        </Text>
      </View>
      <Arrow size={18} color={theme.colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
}

/** Find a routine: by its name or its sentence, as typed. */
function FindField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <View
      accessibilityRole="search"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingLeft: 12,
        paddingRight: 4,
        minHeight: 44,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Search size={16} color={theme.colors.mut} strokeWidth={1.75} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.mut}
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        maxLength={80}
        cursorColor={theme.colors.ink}
        selectionColor={theme.colors.brand}
        style={{
          flex: 1,
          minHeight: 44,
          color: theme.colors.ink,
          ...textMetrics({ size: 14 }),
          includeFontPadding: false,
        }}
      />
      {value ? (
        <Touchable
          onPress={() => onChange('')}
          accessibilityLabel={t('screens.clear-search')}
          accessibilityRole="button"
          ringRadius={16}
          hitSlop={hitSlopFor(34)}
          style={{ width: 34, height: 34, alignItems: 'center', justifyContent: 'center' }}
        >
          <X size={16} color={theme.colors.mut} strokeWidth={2} />
        </Touchable>
      ) : null}
    </View>
  );
}

/** All · On · Off with their counts: one chosen, filled in the button colour. */
function ShowSwitch({
  label,
  value,
  onChange,
  items,
}: {
  label: string;
  value: HomeRulesShow;
  onChange: (value: HomeRulesShow) => void;
  items: { id: HomeRulesShow; label: string; count: number }[];
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        padding: 3,
        gap: 2,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      {items.map((item) => {
        const on = item.id === value;
        return (
          <Touchable
            key={item.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={`${item.label}, ${item.count}`}
            feedback={on ? 'none' : 'wash'}
            ringRadius={8}
            hitSlop={{ top: 3, bottom: 3, left: 0, right: 0 }}
            onPress={() => onChange(item.id)}
            style={{
              flex: 1,
              minHeight: 38,
              borderRadius: 8,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: on ? theme.colors.btn : 'transparent',
            }}
          >
            <Text size={13.5} weight={on ? 600 : 500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
              {item.label}
              <Text size={12} weight={400} mono color={on ? theme.colors.btnfg : theme.colors.mut}>
                {` ${item.count}`}
              </Text>
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}
