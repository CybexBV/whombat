/**
 * An Inbox item's sheet, or its page with two pages (`NeedsYouItemScreen`, docs/app/decisions/iphone-duo.md, and
 * where a push or a link about it lands): its group and thing as the badge, its words, what the assistant says by its
 * face, and every button of the shared list stacked (Whombat inbox.md IBX-03…IBX-07): the step it found (the press
 * is the go-ahead, `looks.fix`), *Ask {assistant} to fix it*, the server's own (Yes, do it · Tonight · No, Answer, Sign
 * in again…), *See it*, Settle (with Undo), then More's: *Ask {assistant} to handle it* (`looks.handle`), *Talk to
 * {assistant} about it* (a thread it opens with the item, `needsYou.discuss`, or its own thread once it looked into it),
 * Remind me tomorrow, Stop watching this; Bring it back on Later and Settled. A button runs with a spinner on it; a
 * decision takes the item out at once and puts it back if refused.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  askText,
  atText,
  handedOverThread,
  lookFixOutcomeText,
  type NeedsYouButton,
  type NeedsYouIntent,
  needsYouButtonGoes,
  needsYouIntent,
  needsYouLine,
  needsYouListIntent,
  needsYouListItems,
  needsYouListRow,
  needsYouSettledText,
  needsYouWords,
  onePasswordAnsweredText,
  onePasswordAppText,
  onePasswordSetChanged,
  threadToOpen,
  withNeedsYouListItem,
} from '@whombat/client';
import { patchEndpoint, queryKeys } from '@whombat/client/query';
import {
  type HandleLookOutcome,
  handleLookOutcome,
  lookFixOutcome,
  useAheadFeedback,
  useAnswerFromInbox,
  useBringBackWatch,
  useDecideApproval,
  useDiscussNeedsYou,
  useFixLook,
  useHandleLook,
  useHomeOverview,
  useIgnoreNeedsYou,
  useOnePasswordWrite,
  usePromoteAhead,
  useSnoozeNeedsYou,
  useStartChat,
  useStopWatchingNeedsYou,
  useUpdateLooksAhead,
} from '@whombat/client/react';
import { replyOnPlaceholder } from '@whombat/client/unified';
import {
  type AheadNamedSource,
  aheadWords,
  type ChatSubject,
  type HomeOverview,
  type HomeRef,
  type NeedsYouItem,
  thingId,
} from '@whombat/core';
import { approvalCardWords, approvalFixWords } from '@whombat/core/approvals';
import { api } from '@whombat/core/contracts';
import { formatClock } from '@whombat/core/text';
import { isBackupPasskeyHref } from '@whombat/protocol/session';
import { useCallback, useRef, useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { useAllData } from '../all/dataContext';
import { useInboxSources, type WhombatSource } from '../all/inboxSources';
import { rowOn } from '../all/model';
import { openHrefOn, useForeignHop } from '../all/scope';
import { DustyCard } from '../avatars/DustyCard';
import { useThingCard } from '../avatars/useThingCard';
import { answerMayHaveGoneThrough } from '../data/approval';
import { useBurrowBase } from '../data/BurrowProvider';
import { startedChatRoute, threadRoute } from '../data/chatRoom';
import {
  needsYouTab,
  type PhoneSheetButton,
  phoneInboxRow,
  phoneSheet,
  sheetOffersButtons,
} from '../data/needsYou';
import { showToast } from '../data/toast';
import { useAgentWords } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useBackupPasskeyTap } from '../managed/backupPasskey';
import { navigateTo, useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList, Route } from '../navigation/routes';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { ApprovalFact, TonightBox } from '../ui/approvalFacts';
import { haptic } from '../ui/haptics';
import { ArrowUp } from '../ui/icons';
import { LookSays } from '../ui/LookSays';
import { OneCardBody, type OneCardContent, OneCardPage, OneSheet } from '../ui/oneSheet';
import { ErrorState, QuietText, SkeletonRows } from '../ui/primitives';
import { useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { hitSlopFor } from '../ui/touchTarget';
import { showFailure, showLookFix, showNotice, useDecisionFeedback } from './feedback';
import { WhombatTag } from './inbox/WhombatTag';

/** Takes an item out of the list at once; the function it returns puts Home back as it was (a refusal). */
function useLeaveHome(): (ref: HomeRef) => () => void {
  const qc = useQueryClient();
  return useCallback(
    (ref: HomeRef) => {
      const snapshot = qc.getQueriesData({ queryKey: queryKeys.scope('home.overview') });
      patchEndpoint<HomeOverview>(qc, 'home.overview', (d) => withNeedsYouListItem(d, ref, 'gone'));
      return () => {
        for (const [key, data] of snapshot) qc.setQueryData(key, data);
      };
    },
    [qc],
  );
}

/**
 * Carries out one of the server's own buttons (`needsYouIntent`): approve, tonight, decline, open, the 1Password guard's
 * answer (Whombat onepassword-sync.md); resolves true when the sheet may close.
 */
function useServerAction(
  openAfter?: (run: () => void) => void,
): (item: NeedsYouItem, intent: NeedsYouIntent) => Promise<boolean> {
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const onepasswordAppTextHere = onePasswordAppText(rawLocale);
  const approvalCardWordsHere = approvalCardWords(rawLocale);

  const needsYouTabHere = needsYouTab(rawLocale);

  const { slug, timeZone } = useBurrowBase();
  const qc = useQueryClient();
  const feedback = useDecisionFeedback();
  const decide = useDecideApproval(slug);
  const leave = useLeaveHome();
  const backupPasskey = useBackupPasskeyTap();
  const navigation = useAppNavigation();
  // Another Whombat's card (All Whombats): what it opens opens on that Whombat.
  const hop = useForeignHop();
  const words = useAgentWords();
  const start = useStartChat(slug);
  const answerRemovals = useOnePasswordWrite(api.connections.onePasswordRemovals, slug);
  // “Your answer may have gone through”, and only asking the assistant to check (command-safety.md).
  const mayHaveGoneThrough = (title: string) =>
    Alert.alert(approvalCardWordsHere.unknown, approvalCardWordsHere.unknownBody, [
      { text: approvalCardWordsHere.close, style: 'cancel' },
      {
        text: approvalCardWordsHere.check(words.name),
        onPress: () =>
          void start
            .mutateAsync({ text: approvalCardWordsHere.checkText(title) })
            .then((result) => {
              if (result.status === 'ok')
                navigateTo(navigation, startedChatRoute(result.data, needsYouTabHere.title));
              else feedback.onResult(result);
            })
            .catch((error: unknown) => feedback.onError(error)),
      },
    ]);
  return async (item, intent) => {
    try {
      switch (intent.type) {
        case 'approve':
        case 'decline':
        case 'approveLater': {
          haptic('approve');
          const back = leave(item.ref);
          let result: Awaited<ReturnType<typeof decide.mutateAsync>>;
          try {
            result = await decide.mutateAsync({
              number: intent.number,
              decision: intent.type === 'decline' ? 'decline' : 'approve',
              ...(intent.type === 'approveLater' ? { executeAt: intent.executeAt } : {}),
            });
          } catch (error) {
            // It may have gone through: the item stays out until the Whombat says otherwise, and nothing resends it.
            if (answerMayHaveGoneThrough(error)) {
              mayHaveGoneThrough(item.title);
              return false;
            }
            back();
            throw error;
          } finally {
            void qc.invalidateQueries({ queryKey: queryKeys.scope('home.overview') });
          }
          if (result.status !== 'ok') {
            back();
            feedback.onResult(result);
            return false;
          }
          // A fix card's answers say what they did in its own words.
          const fix = intent.type !== 'approveLater' && intent.fix ? approvalFixWords(rawLocale) : null;
          showNotice(
            intent.type === 'approveLater'
              ? tMobile('screens2.approval.runsAt', { time: formatClock(intent.executeAt, timeZone) })
              : intent.type === 'decline'
                ? (fix?.notNow ?? tMobile('screens2.approval.declined'))
                : (fix?.fixing ?? tMobile('screens2.approval.runsNow')),
          );
          return true;
        }
        case 'open': {
          // Keep setup in place and leave the item open until its checks finish.
          if (backupPasskey && isBackupPasskeyHref(intent.href)) {
            const result = await backupPasskey();
            if (result.note) showNotice(result.note);
            return result.complete;
          }
          const { href } = intent;
          if (openAfter) openAfter(() => openHrefOn(hop, href));
          else openHrefOn(hop, href);
          return true;
        }
        case 'onePasswordRemovals': {
          // The answer for the set the card showed; the Inbox reads again either way (the hook does).
          const back = leave(item.ref);
          try {
            const result = await answerRemovals.mutateAsync({
              params: { burrow: slug, connectionId: intent.connectionId },
              body: { answer: intent.answer, token: intent.token },
            });
            if (result.status !== 'ok') {
              back();
              feedback.onResult(result);
              return false;
            }
          } catch (error) {
            back();
            // The set changed since the card was drawn: nothing was removed, and the card comes back with the new set.
            if (onePasswordSetChanged(error)) {
              showNotice(onepasswordAppTextHere.changed);
              return false;
            }
            throw error;
          }
          showNotice(onePasswordAnsweredText(intent.answer, rawLocale));
          return true;
        }
        default:
          return true;
      }
    } catch (error) {
      feedback.onError(error);
      return false;
    }
  };
}

/**
 * Settle (inbox.md IBX-03): to Settled at once; on a line Whombat watches it comes back when it happens again (the
 * shared Ignore of its line, quiet-notices.md QN-21), anything else simply settles; both with Undo. Resolves true when
 * the sheet may close.
 */
export function useNeedsYouSettle(): (item: NeedsYouItem) => Promise<boolean> {
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const feedback = useDecisionFeedback();
  const settle = useIgnoreNeedsYou(slug);
  return async (item) => {
    // The exact line the row is about, so Settle and its Undo touch that line and no other on the same thing.
    const line = needsYouLine(item);
    try {
      const result = await settle.mutateAsync({ ref: item.ref, ignored: true, line, id: item.id });
      if (result.status !== 'ok') {
        feedback.onResult(result);
        return false;
      }
      haptic('success');
      showToast(needsYouSettledText(item.ref, rawLocale), {
        locale: rawLocale,
        undo: () =>
          void settle.mutateAsync({ ref: item.ref, ignored: false, line }).then(
            (back) => {
              if (back.status !== 'ok') feedback.onResult(back);
            },
            (error: unknown) => feedback.onError(error),
          ),
      });
      return true;
    } catch (error) {
      feedback.onError(error);
      return false;
    }
  };
}

/**
 * Carries out a button of the shared list (`needsYouListIntent`); resolves true when the sheet may close. `open` shows
 * a thread it asked in or one to talk it over in.
 */
export function useNeedsYouPress(
  open?: (route: Route) => void,
  /** Runs what a link opens once the sheet the item is in is out of the way (iOS opens nothing under it). */
  openAfter?: (run: () => void) => void,
): (item: NeedsYouItem, button: NeedsYouButton) => Promise<boolean> {
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const needsYouTabHere = needsYouTab(rawLocale);

  const needsYouWordsHere = needsYouWords(rawLocale);
  const aheadWordsHere = aheadWords(rawLocale);

  const { slug, timeZone, clock } = useBurrowBase();
  const navigation = useAppNavigation();
  // Another Whombat's row (All Whombats): what it opens opens on that Whombat.
  const hop = useForeignHop();
  const feedback = useDecisionFeedback();
  const words = useAgentWords();
  const server = useServerAction(openAfter);
  const settle = useNeedsYouSettle();
  const snooze = useSnoozeNeedsYou(slug);
  const back = useBringBackWatch(slug);
  const answer = useAnswerFromInbox(slug);
  const stopWatching = useStopWatchingNeedsYou(slug);
  const start = useStartChat(slug);
  const discuss = useDiscussNeedsYou(slug);
  const handle = useHandleLook(slug);
  const promoteAhead = usePromoteAhead(slug);
  const aheadFeedback = useAheadFeedback(slug);
  const updateLooksAhead = useUpdateLooksAhead(slug);
  const backupPasskey = useBackupPasskeyTap();
  const fix = useFixLook(slug, (outcome) => {
    const text = lookFixOutcomeText(outcome);
    if (text) showLookFix(outcome, text, rawLocale);
  });
  const show = (route: Route) => (open ? open(route) : navigateTo(navigation, route));
  // Handed over: the thread the work happens in (backup-places.md BPL-15); true when it opened.
  const showThread = (href: string | null): boolean => {
    const route = threadRoute(threadToOpen(href), needsYouTabHere.title);
    if (route) show(route);
    return route !== null;
  };
  // A question in the thing's own thread (a new one when it has none), then that thread.
  const ask = async (text: string, subject: ChatSubject | null): Promise<boolean> => {
    const result = await start.mutateAsync({ text, subject, reuseThread: true });
    if (result.status !== 'ok') {
      feedback.onResult(result);
      return false;
    }
    show(startedChatRoute(result.data, needsYouTabHere.title));
    return true;
  };
  return async (item, button) => {
    const now = clock();
    const intent = needsYouListIntent(item, button, now, timeZone, rawLocale);
    if (!intent) return true;
    try {
      switch (intent.type) {
        case 'fix': {
          if (!item.research) return false;
          haptic('approve');
          const answer = await fix.mutateAsync(item.research);
          if (lookFixOutcome(answer) !== 'ok') return false;
          showThread(answer.status === 'ok' ? handedOverThread(answer.data) : null);
          return true;
        }
        case 'ask':
          return ask(intent.text, intent.subject);
        case 'handle': {
          // The assistant takes on everything on that thing and the row moves to its group; nothing to look into (or
          // an older Whombat): the question in the thing's thread.
          haptic('approve');
          let outcome: HandleLookOutcome;
          let thread: string | null = null;
          try {
            const answer = await handle.mutateAsync(intent.key);
            outcome = handleLookOutcome(answer);
            if (answer.status === 'ok') thread = handedOverThread(answer.data);
          } catch (error) {
            outcome = handleLookOutcome(null, error);
          }
          if (outcome === 'ask') return ask(intent.text, intent.subject);
          if (outcome === 'ok' && showThread(thread)) return true;
          if (outcome === 'ok') showNotice(needsYouWordsHere.handling(words));
          else showFailure(needsYouWordsHere.failed, rawLocale);
          return outcome === 'ok';
        }
        case 'talk': {
          try {
            const result = await discuss.mutateAsync({ ref: intent.ref });
            if (result.status !== 'ok') {
              feedback.onResult(result);
              return false;
            }
            show(startedChatRoute(result.data, needsYouTabHere.title));
            return true;
          } catch (error) {
            // An older Whombat, or an item that just left: the question in the thing's thread instead.
            if (error instanceof ApiError && error.status === 404)
              return ask(askText(item, rawLocale), item.subject ?? null);
            throw error;
          }
        }
        case 'open': {
          // Keep setup in place and leave the item open until its checks finish.
          if (backupPasskey && isBackupPasskeyHref(intent.href)) {
            const result = await backupPasskey();
            if (result.note) showNotice(result.note);
            return result.complete;
          }
          // A thread (Talk once it looked into it) opens as the others do: in the item's place, after its sheet.
          const thread = threadRoute(intent.href, needsYouTabHere.title);
          const { href } = intent;
          if (thread) show(thread);
          else if (openAfter) openAfter(() => openHrefOn(hop, href));
          else openHrefOn(hop, href);
          return true;
        }
        case 'action':
          return server(item, needsYouIntent(item, intent.action, now, timeZone));
        case 'settle':
          return settle(item);
        case 'reply': {
          // The answer goes where the question was asked as the person's (its thread, or a task chat itself); they stay
          // here, Open shows that place.
          haptic('approve');
          const result = await answer.mutateAsync({
            ref: item.ref,
            conversationId: intent.conversationId,
            ...(intent.threadRootId ? { threadRootId: intent.threadRootId } : {}),
            text: intent.text,
            ...(intent.question ? { question: intent.question } : {}),
          });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          const { href } = intent;
          const thread = threadRoute(href, needsYouTabHere.title);
          // The toast outlives the sheet or page the answer was given from: Open goes there itself.
          const goTo = thread
            ? () => navigateTo(navigation, thread)
            : href
              ? () => openHrefOn(hop, href)
              : null;
          showToast(needsYouWordsHere.answered(words), {
            locale: rawLocale,
            action: goTo ? { label: needsYouWordsHere.openThread, onPress: goTo } : null,
          });
          return true;
        }
        case 'snooze': {
          const result = await snooze.mutateAsync({ ref: intent.ref, until: intent.until, id: item.id });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          showNotice(
            tMobile('screens2.approval.remind', { when: atText(intent.until, now, timeZone, rawLocale) }),
          );
          return true;
        }
        case 'back': {
          const result = await back.mutateAsync({ ref: intent.ref, line: intent.line });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          showNotice(needsYouWordsHere.backDone);
          return true;
        }
        case 'aheadPromote': {
          haptic('approve');
          const result = await promoteAhead.mutateAsync({
            checkId: intent.checkId,
            ...(intent.text ? { text: intent.text } : {}),
          });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          show(startedChatRoute(result.data, needsYouTabHere.title));
          return true;
        }
        case 'aheadFeedback': {
          const result = await aheadFeedback.mutateAsync({
            checkId: intent.checkId,
            verdict: intent.verdict,
          });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          haptic('success');
          if (intent.verdict === 'not_useful') {
            showNotice(aheadWordsHere.markedNotUseful);
          } else if (result.data.stopped === 'matter') {
            showNotice(aheadWordsHere.stoppedMatterToast);
          } else {
            showToast(aheadWordsHere.stoppedKindToast(intent.kind), {
              locale: rawLocale,
              undo: () =>
                void updateLooksAhead.mutateAsync({ kind: intent.kind, on: true }).then(
                  (back) => {
                    if (back.status !== 'ok') feedback.onResult(back);
                  },
                  (error: unknown) => feedback.onError(error),
                ),
            });
          }
          return true;
        }
        case 'stop': {
          // Set up so on purpose: the check behind it off until they turn it on again, with Undo (on-purpose.md).
          const { watch } = intent;
          const result = await stopWatching.mutateAsync({
            ref: item.ref,
            watch,
            watched: false,
            id: item.id,
          });
          if (result.status !== 'ok') {
            feedback.onResult(result);
            return false;
          }
          haptic('approve');
          showToast(needsYouWordsHere.stopped(watch.name), {
            locale: rawLocale,
            undo: () =>
              void stopWatching.mutateAsync({ ref: item.ref, watch, watched: true }).then(
                (back) => {
                  if (back.status !== 'ok') feedback.onResult(back);
                },
                (error: unknown) => feedback.onError(error),
              ),
          });
          return true;
        }
      }
    } catch (error) {
      feedback.onError(error);
      return false;
    }
  };
}

/**
 * The item's sheet over the list. A thread or page a button opens waits until the sheet is down (and at most a moment):
 * iOS shows no new screen under a sheet it still shows, and the person would land back on the Inbox.
 */
export function NeedsYouSheet({
  item,
  onClose,
  tag = null,
}: {
  item: NeedsYouItem | null;
  onClose: () => void;
  tag?: WhombatSource | null;
}) {
  const navigation = useAppNavigation();
  const after = useAfterSheet();
  const card = useNeedsYouCard(
    item,
    tag,
    (route) => {
      onClose();
      after.later(() => navigateTo(navigation, route));
    },
    onClose,
    (run) => {
      onClose();
      after.later(run);
    },
  );
  const go = after.onDismissed;
  if (!card) return <OneSheet visible={false} onClose={onClose} onDismissed={go} title="" buttons={[]} />;
  return <OneSheet visible onClose={card.busy ? () => {} : onClose} onDismissed={go} {...card} />;
}

type ItemProps = NativeStackScreenProps<RootStackParamList, 'NeedsYouItem'>;

/**
 * A Needs you item as a page: on the right page with two pages, where its row opens it instead of the sheet, and where
 * a push or a link about it lands (NYL-09). A thread it asks in or a page it opens takes its place; the other buttons
 * close it once done.
 */
export function NeedsYouItemScreen({ route, navigation }: ItemProps) {
  const { rawLocale } = useI18n();
  const needsYouTabHere = needsYouTab(rawLocale);

  const needsYouWordsHere = needsYouWords(rawLocale);

  const { slug } = useBurrowBase();
  const home = useHomeOverview({ params: { burrow: slug } });
  const found = home.data
    ? (needsYouListItems(home.data).find((i) => i.id === route.params.itemId) ?? null)
    : null;
  // A decision takes the item out at once; the page keeps showing it until the request is done. Only this item: the
  // page opened for another one never shows the last one's.
  const kept = useRef(found);
  if (found) kept.current = found;
  else if (kept.current && kept.current.id !== route.params.itemId) kept.current = null;
  const close = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'NeedsYou' });
  const all = useAllData();
  const sources = useInboxSources(all);
  const card = useNeedsYouCard(
    kept.current,
    all ? (sources.get(all.mounted)?.tag ?? null) : null,
    (next) => (navigation.replace as (name: string, params: unknown) => void)(next.name, next.params),
    // A button that goes to a thread or a page has replaced this page with it; only the others close it (BPL-15).
    (b) => {
      if (needsYouButtonGoes(b.button) === 'stay') close();
    },
  );
  return (
    <OneCardPage back={route.params.back ?? needsYouTabHere.title} onBack={close}>
      {card && (found || card.busy) ? (
        <OneCardBody {...card} />
      ) : home.isPending ? (
        <SkeletonRows count={2} lines={2} label={needsYouTabHere.loading} />
      ) : !home.data ? (
        <ErrorState text={needsYouTabHere.failed} onRetry={() => void home.refetch()} />
      ) : (
        <QuietText>{needsYouWordsHere.gone}</QuietText>
      )}
    </OneCardPage>
  );
}

/**
 * An item's sheet or page: its badge, words, what the assistant says and its buttons. A button runs with a spinner on
 * it; `open` shows a thread it asked in, `onDone` follows a button that went through.
 */
function useNeedsYouCard(
  item: NeedsYouItem | null,
  tag: WhombatSource | null,
  open: ((route: Route) => void) | undefined,
  onDone: (button: PhoneSheetButton) => void,
  openAfter?: (run: () => void) => void,
): OneCardContent | null {
  const { rawLocale } = useI18n();
  const approvalCardWordsHere = approvalCardWords(rawLocale);

  const needsYouTabHere = needsYouTab(rawLocale);

  const needsYouWordsHere = needsYouWords(rawLocale);
  const aheadWordsHere = aheadWords(rawLocale);

  const theme = useTheme();
  const { slug, timeZone, clock } = useBurrowBase();
  const navigation = useAppNavigation();
  const feedback = useDecisionFeedback();
  const home = useHomeOverview({ params: { burrow: slug } }, { retry: false });
  const press = useNeedsYouPress(open, openAfter);
  const promoteAhead = usePromoteAhead(slug);
  const passkey = useBackupPasskeyTap();
  const words = useAgentWords();
  const thingCard = useThingCard();
  const [busy, setBusy] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  // A reply typed for one item never shows under another.
  const itemId = item?.id ?? null;
  const draftFor = useRef(itemId);
  if (draftFor.current !== itemId) {
    draftFor.current = itemId;
    if (replyDraft) setReplyDraft('');
  }
  if (!item) return null;
  // An item about one server or connection shows that thing's Dusty card.
  const picture = item.subject ? thingCard(thingId(item.subject.kind, item.subject.id)) : null;
  const row = needsYouListRow(item, {
    now: clock(),
    timeZone,
    assistant: words.name,
    things: home.data?.things ?? [],
    locale: rawLocale,
  });
  const now = clock().getTime();
  const view = phoneSheet(phoneInboxRow(row, words, now, timeZone, rawLocale), words, {
    now,
    timeZone,
    locale: rawLocale,
  });
  const isPasskey = (b: PhoneSheetButton) => {
    const target =
      b.button.kind === 'see' ? item.href : b.button.action?.kind === 'open' ? b.button.action.href : null;
    return !!target && isBackupPasskeyHref(target);
  };
  const passkeyHere = view.buttons.some(isPasskey);
  const offers = sheetOffersButtons(
    item.id,
    home.data ? needsYouListItems(home.data) : undefined,
    busy !== null,
  );
  const placeholder = tag
    ? replyOnPlaceholder(words.name, tag.name, rawLocale)
    : aheadWordsHere.replyPlaceholder(words.name);
  const sendAheadReply = async () => {
    const checkId = item.ahead?.checkId;
    const text = replyDraft.trim();
    if (!checkId || !text || busy !== null) return;
    setBusy('ahead_reply');
    try {
      const result = await promoteAhead.mutateAsync({ checkId, text });
      if (result.status !== 'ok') {
        feedback.onResult(result);
        return;
      }
      setReplyDraft('');
      const route = startedChatRoute(result.data, needsYouTabHere.title);
      if (open) open(route);
      else navigateTo(navigation, route);
    } catch (error) {
      feedback.onError(error);
    } finally {
      setBusy(null);
    }
  };
  const source = tag ? (
    <View style={{ marginTop: 12 }}>
      <WhombatTag source={tag} />
    </View>
  ) : null;
  return {
    picture: picture ? <DustyCard card={picture} small /> : null,
    badge: view.badge,
    tone: view.tone,
    title: passkeyHere ? (passkey?.view?.title ?? view.title) : view.title,
    // Under the title of a finding: since when, then the assistant's words by its face, as the mock's card.
    body: view.says ? null : view.body,
    // An approval's card facts before its answers: the permission and the exact moment Yes, tonight means.
    children: view.approval ? (
      <View style={{ gap: 14, marginTop: 12 }}>
        <ApprovalFact label={approvalCardWordsHere.permission}>{view.approval.permission}</ApprovalFact>
        {view.approval.tonight ? <TonightBox tonight={view.approval.tonight} /> : null}
        {source}
      </View>
    ) : item.kind === 'ahead' && item.ahead ? (
      <View style={{ gap: 12, marginTop: 10 }}>
        {item.ahead.sources.length ? <AheadSourcesList sources={item.ahead.sources} /> : null}
        {source}
        {offers && row.group === 'you' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TextInput
              value={replyDraft}
              onChangeText={setReplyDraft}
              placeholder={placeholder}
              placeholderTextColor={theme.colors.mut}
              editable={busy === null}
              returnKeyType="send"
              onSubmitEditing={() => void sendAheadReply()}
              accessibilityLabel={placeholder}
              style={{
                flex: 1,
                minHeight: 44,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.sf,
                color: theme.colors.ink,
                fontSize: 15,
              }}
            />
            <Touchable
              onPress={() => void sendAheadReply()}
              disabled={busy !== null || !replyDraft.trim()}
              feedback="wash"
              ringRadius={theme.radii.button}
              accessibilityRole="button"
              accessibilityLabel={
                tag ? rowOn(aheadWordsHere.sendReply, tag.name, rawLocale) : aheadWordsHere.sendReply
              }
              style={{
                width: 44,
                height: 44,
                borderRadius: theme.radii.button,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: replyDraft.trim() && busy === null ? theme.colors.btn : theme.colors.sf2,
              }}
            >
              <ArrowUp
                size={18}
                color={replyDraft.trim() && busy === null ? theme.colors.btnfg : theme.colors.mut}
                strokeWidth={2}
              />
            </Touchable>
          </View>
        ) : null}
      </View>
    ) : view.says ? (
      <>
        {view.since ? (
          <Text size={13} color={theme.colors.mut} style={{ marginTop: 6 }}>
            {view.since}
          </Text>
        ) : null}
        {view.body ? (
          <Text size={15.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 8 }}>
            {view.body}
          </Text>
        ) : null}
        <View style={{ marginTop: 12 }}>
          <LookSays view={view.says} size={24} textSize={15.5} />
        </View>
        {source}
      </>
    ) : (
      source
    ),
    busy,
    note: !offers ? needsYouWordsHere.gone : passkeyHere && passkey?.note ? passkey.note : view.note,
    linksInRow: view.linksInRow,
    buttons: (offers ? view.buttons : []).map((b) => ({
      id: b.id,
      label: isPasskey(b) && passkey ? passkey.label : b.label,
      variant: b.variant,
      onPress: () => {
        setBusy(b.id);
        void press(item, b.button).then((done) => {
          setBusy(null);
          if (done) onDone(b);
        });
      },
    })),
  };
}

/** Verified sources under a Looks ahead Inbox finding: links open in the browser, private sources are plain text. */
function AheadSourcesList({ sources }: { sources: readonly AheadNamedSource[] }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      {sources.map((s, i) => (
        <View key={`${s.label}-${s.url ?? i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {i > 0 ? (
            <Text size={13} color={theme.colors.mut}>
              ·
            </Text>
          ) : null}
          {s.url ? (
            <Touchable
              onPress={() => void Linking.openURL(s.url as string)}
              feedback="wash"
              accessibilityRole="link"
              accessibilityLabel={s.label}
              hitSlop={hitSlopFor(32)}
              style={{ minHeight: 32, justifyContent: 'center' }}
            >
              <Text size={13.5} color={theme.colors.brand} style={{ textDecorationLine: 'underline' }}>
                {s.label}
              </Text>
            </Touchable>
          ) : (
            <Text size={13.5} color={theme.colors.mut}>
              {s.label}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}
