/**
 * The frame every step of connecting something shares on the phone. A connector's page and each of its guides draw their
 * step in a `StepCard`: its title, the bar with the connector's named steps, and Home's own questions for that step under
 * it. The answers open in one sheet over the page (`ConnectorHelpSheet.tsx`), at once and without a network, and closing
 * it leaves the step as it was. `useStageBack` lets a guide take the phone's Back for a step of its own first.
 *
 * Outside a connector's page there is no stage, and a card is only its title and what it holds.
 */
import {
  type ConnectorPage,
  connectorHelpWords,
  connectorPageWords,
  connectorQuestions,
  type StoryQuestion,
  storyStepAt,
} from '@whombat/client/home-box-app';
import { useConnectorHelp } from '@whombat/client/home-box-app/react';
import type { HomeConnectorStep } from '@whombat/core';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AccessibilityInfo, ActivityIndicator, findNodeHandle, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ConnectorHelpSheet } from './ConnectorHelpSheet';
import { QuestionPill } from './connectorActions';
import { StepBar } from './connectorLook';
import type { useHomeAsk } from './HomeQuestion';
import type { HomeBoxHere } from './here';

/** `mine`: the person is asked whether what answered is theirs, so that is the question they have. */
type About = 'mine' | undefined;
function questionsAt(
  page: ConnectorPage,
  step: HomeConnectorStep,
  about: About,
  locale: string | null | undefined,
) {
  if (about !== 'mine') return connectorQuestions(page, step, locale);
  const { mine } = connectorPageWords(locale).common;
  return [{ key: '~mine', ...mine, link: null, copy: null, toAddress: false }] satisfies StoryQuestion[];
}

export interface Stage {
  /** The step on screen, and Home's fixed word for why the last try failed. */
  at(step: HomeConnectorStep, problem: string | null, about: About): void;
  /** Opens the help, with the answer to one of Home's own questions when it names one. */
  help(question?: string): void;
  /** Where the device is, once somebody said so: a link to its own page needs it. */
  address: RefObject<string | null>;
  /** What the person typed in the page's own field, there again when they come back to it. */
  typed: RefObject<string>;
  /** Puts the cursor in the address field on screen, where there is one. */
  toAddress: RefObject<(() => void) | null>;
  back: RefObject<(() => boolean) | null>;
  toTop(): void;
}
const StageContext = createContext<Stage | null>(null);
const PageContext = createContext<ConnectorPage | null>(null);
/** What a step can ask of the page around it: the same for the whole visit. */
export const useStage = () => useContext(StageContext);
/** The connector this step belongs to, as Home last read it. */
export const useStagePage = () => useContext(PageContext);

/** The person's Whombats and assistant: none on a phone, whose Home app holds no session with a Whombat. */
const NO_SOURCES: Parameters<typeof useConnectorHelp>[0]['sources'] = [];

export function ConnectorStage({
  page,
  here,
  back,
  toTop,
  ask,
  children,
}: {
  page: ConnectorPage;
  here: HomeBoxHere;
  /** Filled by the guide on screen while it has a step of its own to go back to. */
  back: Stage['back'];
  toTop: () => void;
  /** A question of the person's own, on the website. */
  ask: ReturnType<typeof useHomeAsk>;
  children: ReactNode;
}) {
  const { rawLocale } = useI18n();
  const [{ step, problem, about }, setAt] = useState<{
    step: HomeConnectorStep;
    problem: string | null;
    about: About;
  }>({ step: 'page', problem: null, about: undefined });
  const address = useRef<string | null>(null);
  const typed = useRef('');
  const toAddress = useRef<(() => void) | null>(null);
  const questions = questionsAt(page, step, about, rawLocale);
  const help = useConnectorHelp<StoryQuestion>({
    connection: here.connection,
    homeName: here.name,
    sources: NO_SOURCES,
    agent: null,
    page: {
      familyId: page.family,
      title: page.name,
      step,
      found: page.helpFound,
      problem,
      answers: questions.map((one) => ({ q: one.ask, a: one.answer, action: one })),
    },
    locale: rawLocale,
  });
  const now = useRef({ help, toTop });
  now.current = { help, toTop };
  const stage = useMemo(
    (): Stage => ({
      at: (step, problem, about) =>
        setAt((was) =>
          was.step === step && was.problem === problem && was.about === about
            ? was
            : { step, problem, about },
        ),
      help: (question) => {
        const { help } = now.current;
        const own = help.answers.find((one) => one.q === question);
        if (own) own.ask();
        else help.open();
      },
      address,
      typed,
      toAddress,
      back,
      toTop: () => now.current.toTop(),
    }),
    [back],
  );
  return (
    <StageContext.Provider value={stage}>
      <PageContext.Provider value={page}>{children}</PageContext.Provider>
      <ConnectorHelpSheet help={help} stage={stage} ask={ask} />
    </StageContext.Provider>
  );
}

/** Back goes one step back inside the guide while `run` says it did (true); otherwise the page takes it. */
export function useStageBack(run: () => boolean) {
  const stage = useStage();
  const now = useRef(run);
  now.current = run;
  useEffect(() => {
    if (!stage) return;
    const { back } = stage;
    const mine = () => now.current();
    back.current = mine;
    return () => {
      if (back.current === mine) back.current = null;
    };
  }, [stage]);
}

/** An answer's “Fill in the address” does this: put the cursor in the field on screen, or open it first. */
export function useStageField(run: () => void) {
  const stage = useStage();
  const now = useRef(run);
  now.current = run;
  useEffect(() => {
    if (!stage) return;
    const { toAddress } = stage;
    const mine = () => now.current();
    toAddress.current = mine;
    return () => {
      if (toAddress.current === mine) toAddress.current = null;
    };
  }, [stage]);
}

/** Tells the stage where the device is, so the maker's own page can be opened. */
export function useStageAddress(address: string | null | undefined) {
  const stage = useStage();
  useEffect(() => {
    if (stage && address) stage.address.current = address;
  }, [stage, address]);
}

/** One step. `enter`: the person just came here, so a screen reader starts at its title. */
export function StepCard({
  title,
  step,
  problem = null,
  about,
  steps = true,
  lit,
  busy = false,
  enter = false,
  children,
  testID,
}: {
  title: string;
  step: HomeConnectorStep;
  problem?: string | null;
  about?: About;
  /** The bar with the connector's steps. Not where something is changed or repaired. */
  steps?: boolean;
  /** The connector's own names of the step this is (`storyStepAt`), where the questions belong to another one. */
  lit?: readonly string[];
  busy?: boolean;
  enter?: boolean;
  children?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const stage = useStage();
  const head = useRef<View>(null);
  const key = `${step}|${title}`;
  const before = useRef(enter ? null : key);
  useEffect(() => stage?.at(step, problem, about), [stage, step, problem, about]);
  useEffect(() => {
    if (before.current === key) return;
    before.current = key;
    // The next step starts at its top, wherever the last one was scrolled to.
    stage?.toTop();
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      const node = on && head.current ? findNodeHandle(head.current) : null;
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
  }, [key, stage]);
  const page = useStagePage();
  const story = steps ? page?.story : null;
  return (
    <View testID={testID}>
      <HomeCard>
        <View style={{ padding: 18, gap: 14 }}>
          <View
            ref={head}
            accessible
            accessibilityRole="header"
            accessibilityLabel={title}
            accessibilityState={{ busy }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            {busy ? <ActivityIndicator color={theme.colors.brand} /> : null}
            <Text size={18} weight={700} lh={1.25} tracking={-0.01} style={{ flex: 1 }}>
              {title}
            </Text>
          </View>
          {story ? <StepBar steps={story.steps} at={storyStepAt(story, step, lit)} /> : null}
          {children}
          {stage && page ? (
            <Questions stage={stage} questions={questionsAt(page, step, about, rawLocale)} />
          ) : null}
        </View>
      </HomeCard>
    </View>
  );
}

const SHOWN = 2;

/** Home's own questions for this step. Two in sight, the rest in the sheet. */
function Questions({ stage, questions }: { stage: Stage; questions: readonly StoryQuestion[] }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  if (!questions.length) return null;
  const all = questions.length <= SHOWN + 1;
  return (
    <View
      testID="connector-questions"
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12, gap: 8 }}
    >
      <Text size={14} lh={1.45} color={theme.colors.mut}>
        {connectorHelpWords(rawLocale).stuck}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {questions.slice(0, all ? undefined : SHOWN).map((one) => (
          <QuestionPill key={one.key} label={one.ask} onPress={() => stage.help(one.ask)} />
        ))}
        {all ? null : <QuestionPill label={t('homeConnect.moreQuestions')} onPress={() => stage.help()} />}
      </View>
    </View>
  );
}
