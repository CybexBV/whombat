/**
 * Approval detail, the one approval card on the phone (approval-card.md): “‹ Inbox”, then the one who asks (the agent
 * as Dusty's asking card, the page's width, above the state; an automation as its 64dp mark beside it) with the state
 * (“Neo needs your OK”, NEEDS A PERSON) and who, where and when; the question (24/700); for an everyday ask its facts
 * before any answer — what happens, the permission it uses (or “Not supplied in this request”), what it still waits for
 * and the exact moment Yes, tonight means — and Details folding its tool, target and lasting yes; the conditions of
 * code, a command's why and exact command, an email's whole body (IN-16). All of it scrolls in one region above a
 * separate answer bar that never covers it, holding only the one-time answers in the card's order and all of equal
 * weight: Yes, now · Yes, tonight · No (Yes, do it · No without a later time), code's Decline / Approve, a command's
 * scopes stacked (agent-computer.md AC-42), Undo once decided; the assistant's draft report adds Edit, which opens the
 * form with it (team-reports.md). The lasting yes asks first in the platform's own alert, naming where it changes back.
 * An answer whose outcome is unknown says it may have gone through and offers only to ask the assistant to check
 * (command-safety.md). Above a font scale of 1.3 the answers stack and wrap. An automation asking
 * (automation-recipes.md AP-999) shows its mark instead of Dusty.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ASKING_CARD, needsYouWords, nextAt, teamReportWords } from '@whombat/client';
import {
  useApproval,
  useChangeWindow,
  useDecideApproval,
  useStartChat,
  useUndoApproval,
} from '@whombat/client/react';
import { type ApprovalLastingWords, burrowAccentOf, type CommandScope, formatClock } from '@whombat/core';
import { approvalCardWords } from '@whombat/core/approvals';
import type { ReactNode } from 'react';
import { useContext, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AutomationAvatar } from '../avatars/Avatars';
import { DustyCard } from '../avatars/DustyCard';
import { answerMayHaveGoneThrough, approvalScreen, scopedApproveToast } from '../data/approval';
import { useBurrow, useViewContext } from '../data/BurrowProvider';
import { startedChatRoute } from '../data/chatRoom';
import { whereOf } from '../data/people';
import { useAgentWords } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { backWordUnder } from '../navigation/backWord';
import { navigateTo } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { usePreviewRecords } from '../push/previewSenders';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ApprovalFact, TonightBox } from '../ui/approvalFacts';
import { haptic } from '../ui/haptics';
import { BackBar, Screen } from '../ui/headers';
import { bottomPadding } from '../ui/insets';
import { useLargeText } from '../ui/largeText';
import { Button, Skeleton, SkeletonRows, ThemedRefreshControl, toneTextColor } from '../ui/primitives';
import { ReadNotice, ReadState, readErrorText, TARGET } from '../ui/readState';
import { Touchable } from '../ui/Touchable';
import { WhombatNames } from '../ui/useWhombatNames';
import { WhombatMark } from '../ui/WhombatMark';
import { showNotice, useDecisionFeedback } from './feedback';

type Props = NativeStackScreenProps<RootStackParamList, 'Approval'>;

// A notification visits its sender without changing the saved selection. Keep the sender above the scroller.
function ApprovalWhombat() {
  const managed = useManaged();
  const names = useContext(WhombatNames);
  const senders = usePreviewRecords();
  const { bootstrap } = useBurrow();
  const { colors } = useTheme();
  if (!managed) return null;
  const { applianceId: device, appliancePeerId: peerId } = managed;
  const current = senders?.find(
    (b) => b.device === device && b.peerId === peerId && b.orgId === managed.orgId,
  );
  if (senders && !current) return null;
  const others = (senders ?? managed.knownWhombats?.())?.filter((b) => b.enrolled && b.peerId !== peerId);
  if (!others?.length) return null;
  const own = bootstrap.burrow.name.trim();
  const listed = current?.name?.trim() || managed.applianceName?.trim();
  const name = (managed.community ? own || listed : listed || own) || device;
  const duplicate = others.some((b) => b.name?.trim().toLowerCase() === name.toLowerCase());
  const display = names.get(device);
  const detail = duplicate ? `${name} (${managed.applianceFingerprint})` : name;
  const label = display?.peerId === peerId && display?.name === name ? display.label : detail;
  return (
    <View
      accessible
      accessibilityLabel={duplicate ? detail : label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 22, paddingBottom: 8 }}
    >
      <WhombatMark
        name={name}
        device={device}
        peerId={peerId}
        accent={burrowAccentOf(bootstrap.burrow)}
        size={16}
      />
      <Text size={12.5} color={colors.mut} style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  );
}

export function ApprovalScreen({ route, navigation }: Props) {
  const { rawLocale, tClient } = useI18n();
  const teamReportWordsHere = teamReportWords(rawLocale);
  const approvalCopy = approvalCardWords(rawLocale);
  const needsYouWordsHere = needsYouWords(rawLocale);

  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { slug, bootstrap } = useBurrow();
  const ctx = useViewContext();
  const { number, back = backWordUnder(navigation.getState(), route.key, rawLocale) } = route.params;
  const query = useApproval({ params: { burrow: slug, number } });
  const feedback = useDecisionFeedback();
  const words = useAgentWords();
  // An answer that may have gone through is never offered again: only asking the assistant to check.
  const [unknown, setUnknown] = useState(false);
  const decide = useDecideApproval(slug, {
    onSuccess: feedback.onResult,
    onError: (error) => (answerMayHaveGoneThrough(error) ? setUnknown(true) : feedback.onError(error)),
  });
  const start = useStartChat(slug);
  const undo = useUndoApproval(slug, { onSuccess: feedback.onResult, onError: feedback.onError });
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  // Yes, tonight runs when the Whombat's quiet hours for changes start (care-plan.md), as on the web.
  const quiet = useChangeWindow(slug);
  const large = useLargeText();

  const approval = query.data?.approval;

  const header = (
    <>
      <BackBar label={back} onPress={goBack} />
      <ApprovalWhombat />
    </>
  );

  if (!approval) {
    const notFound = query.error && 'status' in query.error && query.error.status === 404;
    return (
      <Screen>
        {header}
        {notFound ? (
          <ReadState
            title={approvalCopy.empty}
            body={approvalCopy.emptyBody}
            action={{
              label: approvalCopy.openInbox,
              onPress: () => navigation.navigate('Tabs', { screen: 'NeedsYou' }),
            }}
          />
        ) : query.error ? (
          <ReadState
            problem
            title={approvalCopy.failed}
            body={approvalCopy.noSaved}
            action={{ label: approvalCopy.retry, onPress: () => void query.refetch() }}
            detail={{ label: approvalCopy.moreDetail, text: readErrorText(query.error) }}
          />
        ) : (
          <View style={{ paddingTop: 10 }} accessibilityLabel={approvalCopy.loading}>
            <View style={{ gap: 12, paddingHorizontal: 22, paddingBottom: 22 }}>
              <Text size={15.5} color={theme.colors.ink2} accessibilityLiveRegion="polite">
                {approvalCopy.loading}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Skeleton width={64} height={64} radius={32} />
                <Skeleton width={140} height={13} />
              </View>
              <Skeleton width={260} height={24} />
            </View>
            <SkeletonRows count={3} lines={1} label={approvalCopy.loading} />
          </View>
        )}
      </Screen>
    );
  }

  const where = whereOf(bootstrap, approval.conversationId);
  const tonight = nextAt(ctx.now, ctx.timeZone, quiet.start);
  const model = approvalScreen(approval, ctx, where, tonight);
  const choose = model.footer.kind === 'choose' ? model.footer : null;
  const pending = approval.state === 'pending';
  // A refresh that failed keeps the saved details in view, and asks for a read before offering answers again.
  const stale = Boolean(query.error) && !query.isRefetching;
  const showUnknown = unknown && pending;
  const footerKind = showUnknown ? 'unknown' : stale && pending ? 'stale' : model.footer.kind;
  const askToCheck = async () => {
    const result = await start
      .mutateAsync({ text: approvalCopy.checkText(model.question) })
      .catch(() => null);
    if (result?.status === 'ok') navigateTo(navigation as never, startedChatRoute(result.data, back));
    else feedback.onText(needsYouWordsHere.failed);
  };
  const answers = model.footer.kind === 'answers' ? model.footer : null;
  // The button whose answer is on its way shows a spinner; the others wait greyed.
  const sent = decide.isPending ? decide.variables : undefined;
  const sending = (decision: 'approve' | 'decline', later?: boolean, scope?: CommandScope) =>
    !!sent &&
    sent.decision === decision &&
    (later === undefined || !!sent.executeAt === later) &&
    (scope === undefined || sent.scope === scope);
  const editDraft = model.editDraft;
  const seen = approval.actionHash;
  // A command's yes goes as far as the button said (AC-42), and the note says so: “Allowed for this task. …”.
  const allow = (scope: CommandScope) => {
    haptic('approve');
    decide.mutate(
      { number, decision: 'approve', scope, ...(seen ? { seen } : {}) },
      {
        onSuccess: (result) => {
          if (result.status === 'ok') showNotice(scopedApproveToast(approval, scope, ctx, where));
        },
      },
    );
  };
  const answer = (id: 'now' | 'later' | 'no') => {
    if (id === 'no') {
      decide.mutate({ number, decision: 'decline', ...(seen ? { seen } : {}) });
      return;
    }
    haptic('approve');
    if (id === 'now') {
      decide.mutate({ number, decision: 'approve', ...(seen ? { seen } : {}) });
      return;
    }
    const executeAt = nextAt(Date.now(), ctx.timeZone, quiet.start);
    decide.mutate(
      { number, decision: 'approve', executeAt, ...(seen ? { seen } : {}) },
      {
        onSuccess: (result) => {
          if (result.status === 'ok')
            showNotice(tMobile('screens2.approval.runsAt', { time: formatClock(executeAt, ctx.timeZone) }));
        },
      },
    );
  };
  // The lasting yes asks first in the platform's own alert; Keep asking changes nothing.
  const confirmLasting = (words: ApprovalLastingWords) =>
    Alert.alert(words.title, words.body, [
      { text: words.keep, style: 'cancel' },
      { text: words.confirm, onPress: () => allow('agent') },
    ]);
  const lastingLink =
    model.lasting && pending ? (
      <Touchable
        onPress={() => model.lasting && confirmLasting(model.lasting)}
        disabled={decide.isPending}
        feedback="wash"
        accessibilityRole="button"
        accessibilityHint={tMobile('screens.asks-before-it-stops-asking')}
        ringRadius={10}
        style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', borderRadius: 10 }}
      >
        <Text size={15} weight={500} color={theme.colors.mut}>
          {model.lasting.link}
        </Text>
      </Touchable>
    ) : null;
  const footerStyle = {
    flexDirection: 'row' as const,
    gap: 10,
    paddingTop: 14,
    paddingHorizontal: 22,
    paddingBottom: bottomPadding(36, insets.bottom, 14),
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
    backgroundColor: theme.colors.bg,
  };

  return (
    <Screen>
      {header}
      <ScrollView
        style={{ flex: 1 }}
        accessibilityLabel={approvalCopy.contentLabel}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <ThemedRefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />
        }
        contentContainerStyle={{
          gap: 22,
          paddingTop: 4,
          paddingHorizontal: 22,
          // Without a footer (a decided Vault use) the content clears the gesture area itself.
          paddingBottom: footerKind === 'none' ? 20 + insets.bottom : 20,
        }}
      >
        {stale ? (
          <ReadNotice title={approvalCopy.failedRefresh} body={approvalCopy.saved}>
            <Button
              label={approvalCopy.retry}
              variant="secondary"
              onPress={() => void query.refetch()}
              style={{ alignSelf: 'flex-start', minHeight: TARGET }}
            />
          </ReadNotice>
        ) : null}
        <View style={{ gap: 12 }}>
          {/* The agent asking: Dusty's card, the page's width, in its face's place; the line under it names it. */}
          {!model.automation && model.requesterFace ? (
            <DustyCard card={ASKING_CARD} look={model.requesterLook} />
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {model.automation ? <AutomationAvatar size={64} label={model.automation.label} /> : null}
            <View style={{ flex: 1, gap: 4 }}>
              <Text
                size={12}
                weight={500}
                mono
                tracking={0.05}
                // Waiting reads in the status words' warn, which passes on paper (ui-refresh-status.md).
                color={model.tone === 'warn' ? theme.colors.warnText : toneTextColor(theme, model.tone)}
                accessibilityLiveRegion="polite"
              >
                {model.label}
              </Text>
              <Text size={13.5} color={theme.colors.ink2}>
                {model.context}
              </Text>
            </View>
          </View>
          <Text size={24} weight={700} lh={1.2} tracking={-0.02} accessibilityRole="header">
            {model.question}
          </Text>
          {/* What a yes does, before anything else: the person decides by it. */}
          {model.message ? (
            <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
              {model.message}
            </Text>
          ) : null}
          {model.target ? (
            <Text size={12} mono color={theme.colors.mut}>
              {model.target}
            </Text>
          ) : null}
        </View>

        {/* An everyday ask's facts, all before its answers: what happens, the permission, what it waits for, tonight. */}
        {model.facts ? (
          <View style={{ gap: 16 }}>
            {model.facts.happens.map((line) => (
              <Text key={line} size={15.5} lh={1.5} color={theme.colors.ink2}>
                {line}
              </Text>
            ))}
            <ApprovalFact label={model.facts.permission.label}>
              <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
                {model.facts.permission.text}
              </Text>
            </ApprovalFact>
            {model.facts.unmet.length ? (
              <ApprovalFact label={model.facts.unmetLabel}>
                {model.facts.unmet.map((u) => (
                  <Text key={u.id} size={15.5} lh={1.5} color={theme.colors.ink2}>
                    {u.note ? `${u.label} · ${u.note}` : u.label}
                  </Text>
                ))}
              </ApprovalFact>
            ) : null}
            {model.facts.tonight ? <TonightBox tonight={model.facts.tonight} /> : null}
          </View>
        ) : null}

        {/* What the agent needs the command for, in its words: the person decides by it. */}
        {model.why ? (
          <View style={{ gap: 8 }}>
            <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
              {tMobile('screens.why')}
            </Text>
            <Text size={15.5} lh={1.5}>
              {model.why}
            </Text>
          </View>
        ) : null}

        {model.conditions.length ? (
          <View
            accessibilityLabel={tMobile('screens.conditions')}
            style={{
              borderRadius: 18,
              backgroundColor: theme.colors.sf,
              borderWidth: 1,
              borderColor: theme.colors.line,
              paddingVertical: 4,
              paddingHorizontal: 16,
            }}
          >
            {model.conditions.map((c, i) => (
              <View
                key={c.id}
                accessible
                accessibilityLabel={`${c.label}: ${tMobile(c.met ? 'screens2.approval.met' : 'screens2.approval.notMet')}, ${c.note}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingVertical: 13,
                  borderBottomWidth: i < model.conditions.length - 1 ? 1 : 0,
                  borderBottomColor: theme.colors.line,
                }}
              >
                <View style={{ width: 22, alignItems: 'flex-start' }}>
                  <View
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      borderWidth: 2,
                      borderColor: c.met ? theme.colors.ok : theme.colors.line2,
                      backgroundColor: c.met ? theme.colors.ok : 'transparent',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {c.met ? (
                      <Text size={11} color={theme.colors.onSolid} style={{ lineHeight: 12 }}>
                        ✓
                      </Text>
                    ) : null}
                  </View>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text size={15.5}>{c.label}</Text>
                  <Text size={12} mono color={theme.colors.mut}>
                    {c.note}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {model.content?.mono ? (
          <View style={{ gap: 8 }}>
            <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
              {model.content.label}
            </Text>
            {/* The exact command, wrapped (never wider than the screen) and selectable to copy. */}
            <View
              accessible
              accessibilityLabel={tMobile('screens2.approval.command', { text: model.content.text })}
              style={{
                borderRadius: 14,
                backgroundColor: theme.colors.code,
                paddingVertical: 12,
                paddingHorizontal: 14,
              }}
            >
              <Text size={12.5} lh={1.55} mono color={theme.code.text} selectable>
                {model.content.text}
              </Text>
            </View>
          </View>
        ) : model.content ? (
          <View style={{ gap: 8 }}>
            <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
              {model.content.label}
            </Text>
            <View
              accessible
              accessibilityLabel={tMobile('screens2.approval.wholeMessage', { text: model.content.text })}
              style={{
                borderRadius: 18,
                backgroundColor: theme.colors.sf,
                borderWidth: 1,
                borderColor: theme.colors.line,
                paddingVertical: 14,
                paddingHorizontal: 16,
              }}
            >
              {/* Selectable, as the command is: a line of the mail can be copied. */}
              <Text size={15} lh={1.5} selectable>
                {model.content.text}
              </Text>
            </View>
          </View>
        ) : null}

        {model.technical ? (
          <Details label={model.technical.label}>
            <Text size={12} mono color={theme.colors.mut} selectable>
              {model.technical.text}
            </Text>
            {lastingLink}
          </Details>
        ) : model.lasting ? (
          <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 6 }}>
            {lastingLink}
          </View>
        ) : null}
      </ScrollView>

      {footerKind === 'unknown' ? (
        <View
          accessibilityLabel={approvalCopy.answersLabel}
          style={{ ...footerStyle, flexDirection: 'column', gap: 12 }}
        >
          <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
            <Text size={19} weight={600} lh={1.3} color={theme.colors.warnText} accessibilityRole="header">
              {approvalCopy.unknown}
            </Text>
            <Text size={15} lh={1.5} color={theme.colors.ink2}>
              {approvalCopy.unknownBody}
            </Text>
          </View>
          <Button
            label={approvalCopy.check(words.name)}
            variant="secondary"
            size="lg"
            wrap
            busy={start.isPending}
            onPress={() => void askToCheck()}
          />
        </View>
      ) : footerKind === 'stale' ? null : model.footer.kind === 'answers' ? (
        // The answers stacked full width, each the same outlined button in the card's order: none looks recommended.
        <View
          accessibilityLabel={approvalCopy.answersLabel}
          style={{ ...footerStyle, flexDirection: 'column' }}
        >
          {model.footer.answers.map((a) => (
            <Button
              key={a.id}
              label={a.label}
              variant="secondary"
              size="lg"
              wrap={large}
              busy={a.id === 'no' ? sending('decline') : sending('approve', a.id === 'later')}
              disabled={decide.isPending || (a.id === 'no' ? !answers?.canDecline : !answers?.canApprove)}
              onPress={() => answer(a.id)}
            />
          ))}
          {editDraft ? (
            // The assistant's draft report: the form takes the card's place, so back returns where it was opened.
            <Button
              label={teamReportWordsHere.edit}
              variant="secondary"
              size="lg"
              wrap={large}
              disabled={decide.isPending}
              accessibilityHint={tMobile('screens.opens-the-report-form-with-this-draft')}
              onPress={() => navigation.replace('TeamReportNew', { draftId: editDraft, back })}
            />
          ) : null}
        </View>
      ) : model.footer.kind === 'decide' ? (
        // Approve first, Decline after it, as on the card; the same outlined style, so neither looks recommended.
        <View style={{ ...footerStyle, flexDirection: large ? 'column' : 'row' }}>
          <Button
            label={model.footer.approveLabel}
            variant="secondary"
            size="lg"
            wrap={large}
            busy={sending('approve')}
            disabled={!model.footer.canApprove || decide.isPending}
            onPress={() => {
              haptic('approve');
              decide.mutate({ number, decision: 'approve', ...(seen ? { seen } : {}) });
            }}
            style={large ? undefined : { flex: model.footer.approveWide ? 2.4 : 1.4 }}
          />
          <Button
            label={model.footer.declineLabel}
            variant="secondary"
            size="lg"
            wrap={large}
            busy={sending('decline')}
            disabled={!model.footer.canDecline || decide.isPending}
            onPress={() => decide.mutate({ number, decision: 'decline', ...(seen ? { seen } : {}) })}
            style={large ? undefined : { flex: 1 }}
          />
        </View>
      ) : choose ? (
        <View style={{ ...footerStyle, flexDirection: 'column' }}>
          {/* Allow once · Allow for this task · Always allow · Don’t allow, as on the card, all of the same weight. */}
          {choose.choices.map((c) => (
            <Button
              key={c.scope}
              label={c.label}
              variant="secondary"
              size="lg"
              wrap={large}
              busy={sending('approve', undefined, c.scope)}
              disabled={!choose.canApprove || decide.isPending}
              onPress={() => allow(c.scope)}
            />
          ))}
          <Button
            label={choose.declineLabel}
            variant="secondary"
            size="lg"
            wrap={large}
            busy={sending('decline')}
            disabled={!choose.canDecline || decide.isPending}
            onPress={() => decide.mutate({ number, decision: 'decline', ...(seen ? { seen } : {}) })}
          />
        </View>
      ) : model.footer.kind === 'undo' ? (
        <View style={footerStyle}>
          <Button
            label={tClient('inbox.ignore.undo')}
            variant="quiet"
            size="lg"
            busy={undo.isPending}
            disabled={!model.footer.canUndo || undo.isPending}
            accessibilityHint={tMobile('screens.returns-the-request-to-waiting-for-a-person')}
            onPress={() => undo.mutate({ number })}
            style={{ flex: 1 }}
          />
        </View>
      ) : null}
    </Screen>
  );
}

/** An everyday ask's Details, folded: its tool and target and the lasting yes; the person decides by the facts above. */
function Details({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        feedback="wash"
        ringRadius={10}
        style={{ minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', borderRadius: 10 }}
      >
        <Text size={13} color={theme.colors.ink2}>
          {open ? '▾' : '›'} {label}
        </Text>
      </Touchable>
      {open ? (
        <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}>
          {children}
        </View>
      ) : null}
    </View>
  );
}
