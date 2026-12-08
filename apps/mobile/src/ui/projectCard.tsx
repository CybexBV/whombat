/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md), on the phone: its live card at
 * the thread's end, in the job card's look (`job.tsx`). It only shows: the step, where it stands, what its builder or
 * reviewer does now and the T3 Code thread at work, with none of a job's controls (the project's threads are Whombat's
 * to drive; the person pauses a project by telling the assistant). The Open link is at least 44pt (iOS) / 48dp
 * (Android).
 */
import { handoffMinutes, handoffWords, projectCard } from '@whombat/client';
import type { ProjectWork } from '@whombat/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { useOpenUrl } from '../navigation/hooks';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { T3Tile } from './handoff';
import { ExternalLink } from './icons';
import { makerDotColor, JOB_PAD as PAD, JOB_TARGET as TARGET } from './jobControls';
import { Touchable } from './Touchable';

function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function ProjectPanel({ work }: { work: ProjectWork }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const openUrl = useOpenUrl();
  // Only a builder or reviewer at work makes the card tick: not a step waiting for its repository, the day's limit or
  // Beta.
  const now = useClock(work.state === 'running' && work.live);
  const view = projectCard(work, now, rawLocale);
  const warn = view.tone === 'warn';
  const live = view.tone === 'live';
  const thread = view.thread;
  const dotColor = warn ? theme.status.waiting : live ? theme.status.working : theme.colors.mut;
  const labelColor = warn ? theme.colors.warnText : live ? theme.colors.brand : theme.colors.ink2;
  return (
    <View
      style={{
        marginHorizontal: 12,
        marginTop: 8,
        borderWidth: 1,
        borderColor: warn ? theme.colors.warn : theme.colors.line,
        borderRadius: 14,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
      testID={`project-panel-${work.state}`}
      accessibilityLabel={view.spoken}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          paddingLeft: 12,
          paddingRight: thread?.url ? 6 : 12,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.line,
        }}
      >
        <T3Tile size={26} live={view.tone === 'live'} warn={warn} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }} />
            <Text
              size={14}
              weight={600}
              color={warn ? theme.colors.warnText : theme.colors.ink}
              numberOfLines={1}
              style={{ flexShrink: 1 }}
            >
              {view.title}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {view.stepLine ? (
              <Text size={12.5} weight={500} color={theme.colors.ink2}>
                {view.stepLine}
              </Text>
            ) : null}
            {thread?.model ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.sf2,
                }}
              >
                {thread.maker ? (
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: makerDotColor(thread.maker, theme.name, theme.colors.mut),
                    }}
                  />
                ) : null}
                <Text size={11.5} mono color={theme.colors.ink2}>
                  {thread.model}
                </Text>
              </View>
            ) : null}
            {view.since !== null ? (
              <Text size={11.5} mono color={theme.colors.mut} testID="project-clock">
                {handoffMinutes(view.since, now)}
              </Text>
            ) : null}
          </View>
        </View>
        {thread?.url ? (
          <Touchable
            onPress={() => openUrl(thread.url as string)}
            feedback="wash"
            accessibilityRole="link"
            accessibilityLabel={handoffWords(rawLocale).openInT3Code}
            ringRadius={9}
            style={{ minWidth: TARGET, minHeight: TARGET, alignItems: 'center', justifyContent: 'center' }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                height: 34,
                paddingHorizontal: 8,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.bg,
              }}
            >
              <ExternalLink size={14} color={theme.colors.ink} />
            </View>
          </Touchable>
        ) : null}
      </View>

      <View style={[PAD, { gap: 8 }]}>
        {view.stepTitle ? (
          <Text size={14} color={theme.colors.ink}>
            {view.stepTitle}
          </Text>
        ) : null}
        {view.activity ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <View
              style={{
                width: 5,
                height: 5,
                borderRadius: 3,
                backgroundColor: live ? theme.status.working : theme.colors.mut,
              }}
            />
            <Text size={12.5} color={theme.colors.mut} numberOfLines={2} style={{ flexShrink: 1 }}>
              {view.ago ? `${view.activity} · ${view.ago}` : view.activity}
            </Text>
          </View>
        ) : null}
        {view.label ? (
          <View style={{ flexDirection: 'row' }}>
            <View
              style={{
                minHeight: 24,
                justifyContent: 'center',
                paddingHorizontal: 8,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: warn ? theme.colors.warn : live ? theme.colors.brand : theme.colors.line,
                backgroundColor: theme.colors.bg,
              }}
            >
              <Text size={11.5} weight={500} color={labelColor}>
                {view.label}
              </Text>
            </View>
          </View>
        ) : null}
        {view.waiting ? (
          <Text size={13} color={warn ? theme.colors.warnText : theme.colors.ink2}>
            {view.waiting}
          </Text>
        ) : null}
      </View>

      {thread ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            minHeight: 38,
            paddingHorizontal: 14,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={12.5} weight={500} color={theme.colors.mut}>
            {thread.role}
          </Text>
          <Text size={12.5} color={theme.colors.mut}>
            ·
          </Text>
          <Text size={12} mono color={theme.colors.ink2} numberOfLines={1} style={{ flexShrink: 1 }}>
            {thread.title}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
