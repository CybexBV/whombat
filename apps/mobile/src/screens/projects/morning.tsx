/**
 * The morning briefing on All projects (docs/decisions/projects-place.md), from a Whombat that sends one: off until the
 * person turns it on, at 08:00 unless they pick another whole hour on the box's clock. It is a private message in their
 * Chat on mornings when something changed or a decision waits; quiet mornings send nothing. Change opens the switch and
 * the hour; Save sends them at the revision read when Change was pressed. A change made elsewhere meanwhile is refused,
 * the list reads again, and the person's choice stays to save again.
 */
import { problemText } from '@whombat/client';
import { useSaveProjectMorning } from '@whombat/client/react';
import type { ProjectMorning } from '@whombat/core';
import { useState } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { morningWords } from '../../data/projectManagement';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Sun } from '../../ui/icons';
import { showFailure } from '../feedback';
import { Card, changedMeanwhile, HourStepper, SectionHead, SmallButton, SwitchRow } from './parts';

export function MorningBriefing({ morning, timeZone }: { morning: ProjectMorning; timeZone: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const save = useSaveProjectMorning(slug);
  // The choice being made, and the revision it answers (null: the one the list reads now, after a refusal).
  const [draft, setDraft] = useState<Pick<ProjectMorning, 'enabled' | 'hour'> | null>(null);
  const [revision, setRevision] = useState<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const words = morningWords(morning, rawLocale);
  const close = () => {
    setDraft(null);
    setConflict(false);
  };
  const submit = async () => {
    if (!draft || save.isPending) return;
    try {
      await save.mutateAsync({ revision: revision ?? morning.revision, ...draft });
      close();
    } catch (error) {
      if (changedMeanwhile(error)) {
        // The list reads again by itself; the next Save answers what it says then.
        setRevision(null);
        setConflict(true);
      } else showFailure(problemText(error, t('codeProjects.morning.failed'), rawLocale), rawLocale);
    }
  };
  return (
    <>
      <SectionHead title={t('codeProjects.morning.title')} />
      <Card testID="code-morning">
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
          <View style={{ paddingTop: 2 }}>
            <Sun size={16} color={morning.enabled ? theme.colors.ink2 : theme.colors.mut} strokeWidth={2} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={14.5} weight={600} color={theme.colors.ink}>
              {words.head}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {words.how}
            </Text>
          </View>
          {draft ? null : (
            <SmallButton
              label={t('codeProjects.morning.edit')}
              accessibilityLabel={`${t('codeProjects.morning.edit')}: ${t('codeProjects.morning.title')}`}
              onPress={() => {
                setConflict(false);
                setRevision(morning.revision);
                setDraft({ enabled: morning.enabled, hour: morning.hour });
              }}
            />
          )}
        </View>
        {draft ? (
          <View style={{ gap: 8, paddingTop: 4 }}>
            <SwitchRow
              label={t('codeProjects.morning.enabled')}
              hint={t('codeProjects.morning.enabledHint')}
              value={draft.enabled}
              onChange={(enabled) => setDraft((d) => (d ? { ...d, enabled } : d))}
            />
            {draft.enabled ? (
              <View>
                <HourStepper
                  label={t('codeProjects.morning.at')}
                  hour={draft.hour}
                  onChange={(hour) => setDraft((d) => (d ? { ...d, hour } : d))}
                />
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {t('codeProjects.morning.zone', { zone: timeZone })}
                </Text>
              </View>
            ) : null}
            {conflict ? (
              <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
                {t('codeProjects.morning.conflict')}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
              <SmallButton
                label={t('codeProjects.morning.cancel')}
                disabled={save.isPending}
                onPress={close}
              />
              <SmallButton
                label={t('codeProjects.morning.save')}
                primary
                busy={save.isPending}
                onPress={() => void submit()}
              />
            </View>
          </View>
        ) : null}
      </Card>
    </>
  );
}
