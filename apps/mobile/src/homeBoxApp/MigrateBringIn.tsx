/**
 * Step 2 of the move from Home Assistant on the phone, Bring in (MigratePage.tsx): what Home would bring in, by group,
 * and the one button that brings it. Before Home API 2.22 it reads the Home box's own connection; from 2.22 it also
 * offers Home Assistant's folder through a Whombat of the person's, or both in one go, and says what it read.
 */
import { useHomeBringIn } from '@whombat/client/home-box/react';
import {
  type HomeMigrateIcon,
  homeFolderCombinedRetryText,
  homeFolderProblemText,
  homeFolderStageText,
  homeMigrateBringInView,
  homeMigrateProblemText,
  homeMoveInBringInView,
  homeMoveInSourcesView,
  homeMoveInWords,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  useHomeAssistantConnection,
  useHomeBringInFolder,
  useHomeMigrationSet,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { toasts } from '../data/toast';
import { useMobileT } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { HomeImportOperationsNote } from '../screens/homeBox/operationReview';
import { HomeCard, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import {
  ArrowLeftRight,
  BatteryFull,
  Cable,
  Check,
  CircleHelp,
  Droplet,
  Ear,
  type LucideIcon,
  Plug,
  RefreshCw,
  Sparkles,
  TriangleAlert,
  Zap,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { FootNote, type MoveCtx, RowGlyph, StepFrame, StepHead } from './migrateFrame';
import { MoveChip, SplitText, useMigrateWhombats } from './migrateParts';

const ICONS: Record<HomeMigrateIcon, LucideIcon> = {
  cable: Cable,
  plug: Plug,
  battery: BatteryFull,
  zap: Zap,
  drop: Droplet,
  help: CircleHelp,
  alert: TriangleAlert,
  sparkles: Sparkles,
  swap: ArrowLeftRight,
  ear: Ear,
  check: Check,
};

/** Step 2 before Home API 2.22: Bring in reads Home Assistant through the Home box's own connection. */
export function BringInStep({ ctx, onSort }: { ctx: MoveCtx; onSort: () => void }) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const { preview, commit } = useHomeBringIn(here.api, null);
  const set = useHomeMigrationSet(here.app);
  const read = preview.mutate;
  // Opening the step reads Home Assistant at once: reading changes nothing there.
  useEffect(() => {
    read({ kind: 'home_assistant' });
  }, [read]);
  const view = preview.data ? homeMigrateBringInView(preview.data, o) : null;
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  // The Home box's next step is Rooms and devices; where Sort it out is a step, it shows first.
  const next = () =>
    set.mutate({ do: 'step', step: 'rooms' }, { onSuccess: ctx.sort ? onSort : undefined, onError: fail });
  const bring = () => {
    if (!preview.data) return;
    if (!view?.submit) return next();
    commit.mutate(preview.data.preview, { onSuccess: next, onError: fail });
  };
  return (
    <StepFrame
      ctx={ctx}
      step="bring_in"
      foot={
        view ? (
          <>
            <FootNote text={view.submit ? view.until : view.nothingNew} />
            <Button
              label={commit.isPending ? w.bringIn.bringing : (view.submit ?? w.continue)}
              size="lg"
              busy={commit.isPending || set.isPending}
              onPress={bring}
            />
          </>
        ) : null
      }
    >
      <StepHead ctx={ctx} step="bring_in" title={w.bringIn.h1} lead={w.bringIn.lead} />
      <HomeCard>
        {view ? (
          <>
            <View style={{ padding: 16, gap: 10 }}>
              <Text size={21} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
                {view.title}
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {view.read}
              </Text>
              <View style={{ alignSelf: 'flex-end' }}>
                <HomeSmallButton
                  label={w.bringIn.readAgain}
                  disabled={preview.isPending || commit.isPending}
                  onPress={() => read({ kind: 'home_assistant' })}
                />
              </View>
            </View>
            <PreviewGroups view={view} />
            <HomeImportOperationsNote answer={preview.data} locale={o.locale ?? null} inset />
          </>
        ) : (
          <View style={{ padding: 16, gap: 12 }}>
            {preview.isError ? (
              <>
                <Text size={14} lh={1.5} color={theme.colors.warnText}>
                  {w.bringIn.readFailed}
                </Text>
                <Button
                  label={w.bringIn.readAgain}
                  variant="secondary"
                  icon={RefreshCw}
                  onPress={() => read({ kind: 'home_assistant' })}
                />
              </>
            ) : (
              <MoveChip tone="plain" text={w.bringIn.reading} busy />
            )}
          </View>
        )}
      </HomeCard>
    </StepFrame>
  );
}

/**
 * Step 2 from Home API 2.22: Bring in from the Home box's own connection, Home Assistant's folder through a Whombat of
 * the person's (over its SSH key), or both in one preview, only for the exact Home Assistant the Home box reads. The
 * card says what it read and what the folder added. When both can't be read together it says which one still can, and
 * reads that only when the person asks; nothing falls back by itself. Reading changes nothing in Home Assistant.
 */
export function BringInSourcesStep({
  ctx,
  m: mig,
  onBroughtIn,
  restart,
}: {
  restart?: { back: () => void };
  ctx: MoveCtx;
  m: Migration;
  onBroughtIn: () => void;
}) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const { t } = useMobileT();
  const mw = homeMoveInWords(o.locale);
  const { preview, commit } = useHomeBringIn(here.api, null);
  const set = useHomeMigrationSet(here.app);
  const whombats = useMigrateWhombats();
  const haUrl = mig.homeAssistant?.url ?? null;
  const haId = mig.homeAssistant?.ha ?? null;
  // Both sources together only for the Home Assistant the Home box reads itself, by its id or its exact address.
  const works = useHomeAssistantConnection(here.app, true).data?.connection?.state === 'ok';
  const combine = useMemo(() => (works && haUrl ? { url: haUrl, ha: haId } : null), [works, haUrl, haId]);
  const folder = useHomeBringInFolder(here.app, whombats, haUrl, { locale: o.locale, combine });
  const [source, setSource] = useState('live');
  const [shown, setShown] = useState<'live' | 'folder'>('live');
  const [problem, setProblem] = useState<string | null>(null);
  const readLive = preview.mutate;
  // Opening the step reads the Home box's connection at once: reading changes nothing in Home Assistant.
  useEffect(() => {
    readLive({ kind: 'home_assistant' });
  }, [readLive]);
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  const choiceOf = (value: string) => folder.choices.find((c) => value.endsWith(` ${c.key}`)) ?? null;
  const live = () => {
    folder.stop();
    commit.reset();
    setSource('live');
    setShown('live');
    setProblem(null);
    readLive({ kind: 'home_assistant' });
  };
  const readFolder = (value: string) => {
    const c = choiceOf(value);
    if (!c?.ready) return;
    commit.reset();
    setSource(value);
    setShown('folder');
    setProblem(null);
    folder.read.mutate(
      { device: c.device, connection: c.connection, combines: value.startsWith('both ') },
      { onError: (e) => setProblem(homeFolderProblemText(e, c, o.locale)) },
    );
  };
  const data = shown === 'folder' ? folder.read.data : preview.data;
  const reading = preview.isPending || folder.read.isPending;
  // The start screens come next, so dashboards aren't what stays behind in Home Assistant.
  const view = data && !reading ? homeMoveInBringInView(homeMigrateBringInView(data, o), o) : null;
  const sources = data && !reading ? homeMoveInSourcesView(data, o) : null;
  const chosen = choiceOf(source);
  const stage = folder.stage && chosen ? homeFolderStageText(folder.stage, chosen.whombat, o.locale) : null;
  // Both couldn't be read together: the one that still can, read only when the person asks.
  const retry = folder.retry ? homeFolderCombinedRetryText(folder.retry, o.locale) : null;
  const options = [
    {
      value: 'live',
      title: t('homeMoveIn.from.live'),
      line: haUrl ? t('homeMoveIn.from.liveLine', { address: haUrl }) : null,
    },
    ...folder.choices.flatMap((c) => [
      ...(c.combines
        ? [
            {
              value: `both ${c.key}`,
              title: t('homeMoveIn.from.both', { folder: c.title }),
              line: c.ready ? mw.sources.combine : c.line,
              disabled: !c.ready,
            },
          ]
        : []),
      { value: `files ${c.key}`, title: c.title, line: c.line, disabled: !c.ready },
    ]),
  ];
  const next = restart
    ? onBroughtIn
    : (ctx.returnToStatus ??
      (() => set.mutate({ do: 'step', step: 'rooms' }, { onSuccess: onBroughtIn, onError: fail })));
  const bring = () => {
    if (!data) return;
    if (!view?.submit || (commit.isSuccess && commit.variables === data.preview)) return next();
    commit.mutate(data.preview, { onSuccess: next, onError: fail });
  };
  return (
    <StepFrame
      ctx={ctx}
      {...(restart && { onBack: restart.back })}
      step="bring_in"
      foot={
        view ? (
          <>
            <FootNote text={view.submit ? view.until : view.nothingNew} />
            <Button
              label={commit.isPending ? w.bringIn.bringing : (view.submit ?? w.continue)}
              size="lg"
              busy={commit.isPending || set.isPending}
              onPress={bring}
            />
          </>
        ) : null
      }
    >
      <StepHead ctx={ctx} step="bring_in" title={w.bringIn.h1} lead={w.bringIn.lead} />
      <View style={{ gap: 8 }} testID="home-move-in-sources">
        <Text size={13} weight={500} color={theme.colors.ink2}>
          {t('homeMoveIn.from.title')}
        </Text>
        <RadioCards<string>
          label={t('homeMoveIn.from.title')}
          value={source}
          disabled={commit.isPending}
          onChange={(value) => (value === 'live' ? live() : readFolder(value))}
          options={options}
        />
        {folder.testing ? (
          <MoveChip tone="plain" text={w.pick.testing} busy />
        ) : folder.choices.length === 0 ? (
          <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-move-in-no-folder">
            {t('homeMoveIn.from.noFolder')}
          </Text>
        ) : null}
      </View>
      {retry ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 10 }} testID="home-move-in-retry">
            <Text size={14} lh={1.5} color={theme.colors.warnText}>
              {retry.line}
            </Text>
            <Button
              label={retry.button}
              variant="secondary"
              onPress={() => (folder.retry === 'live' ? live() : chosen && readFolder(`files ${chosen.key}`))}
            />
          </View>
        </HomeCard>
      ) : problem ? (
        <ErrorLine text={problem} />
      ) : null}
      {retry ? null : (
        <HomeCard>
          {view && data ? (
            <>
              <View style={{ padding: 16, gap: 10 }}>
                <Text size={21} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
                  {view.title}
                </Text>
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {sources?.sub ?? view.read}
                </Text>
                {sources?.lines.map((line) => (
                  <Text
                    key={line}
                    size={13}
                    lh={1.45}
                    color={theme.colors.ink2}
                    testID="home-move-in-source-line"
                  >
                    {line}
                  </Text>
                ))}
                <View style={{ alignSelf: 'flex-end' }}>
                  <HomeSmallButton
                    label={w.bringIn.readAgain}
                    disabled={reading || commit.isPending}
                    onPress={() => (source === 'live' ? live() : readFolder(source))}
                  />
                </View>
              </View>
              <PreviewGroups view={view} />
              <HomeImportOperationsNote answer={data} locale={o.locale ?? null} inset />
            </>
          ) : (
            <View style={{ padding: 16, gap: 12 }}>
              {!reading && (shown === 'folder' ? folder.read.isError : preview.isError) ? (
                <>
                  <Text size={14} lh={1.5} color={theme.colors.warnText}>
                    {w.bringIn.readFailed}
                  </Text>
                  <Button
                    label={w.bringIn.readAgain}
                    variant="secondary"
                    icon={RefreshCw}
                    onPress={() => (source === 'live' ? live() : readFolder(source))}
                  />
                </>
              ) : (
                <MoveChip tone="plain" text={stage ?? w.bringIn.reading} busy />
              )}
            </View>
          )}
        </HomeCard>
      )}
    </StepFrame>
  );
}

/** Bring in's preview by group: makers, what needs a look, automations and scenes, what is left out. */
function PreviewGroups({ view }: { view: ReturnType<typeof homeMigrateBringInView> }) {
  const theme = useTheme();
  return (
    <>
      {view.groups.map((g) => (
        <View key={g.key} testID={`home-migrate-group-${g.key}`}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: 4,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={11} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
              {g.label}
            </Text>
          </View>
          {g.rows.map((r, i) => (
            <View
              key={r.key}
              accessible
              accessibilityLabel={[
                r.title,
                ...r.lines,
                r.mono ? `${r.mono.before}${r.mono.hole}${r.mono.after}` : null,
                r.count,
              ]
                .filter(Boolean)
                .join(', ')}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 12,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              {r.icon ? <RowGlyph icon={ICONS[r.icon]} tone={r.tone} /> : null}
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={14.5} weight={g.quiet ? 500 : 600} lh={1.4}>
                  {r.title}
                </Text>
                {r.lines.map((l) => (
                  <Text key={l} size={13} lh={1.45} color={theme.colors.mut}>
                    {l}
                  </Text>
                ))}
                {r.mono ? <SplitText s={r.mono} /> : null}
              </View>
              {r.count ? (
                <Text size={13.5} mono color={theme.colors.ink} style={{ alignSelf: 'center' }}>
                  {r.count}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ))}
    </>
  );
}
