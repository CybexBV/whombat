/**
 * What channel review and local push setup share on the phone (Home API 2.25): why a part shows nothing, where its
 * summary was read with Read again, a list's foot, the owner's preview with Confirm and Cancel, and what a change came
 * to. A preview's token never reaches the screen: the hooks hold it, and Confirm shows only while it holds.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeChannelsWords,
  type HomeSetupAccess,
  type HomeSetupCall,
  homeAppErrorText,
  homeSetupNoneText,
  homeSetupReadOnlyText,
} from '@whombat/client/home-box-app';
import { type HomeSetupFlow, type HomeSetupPages, useHomeSetup } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { ErrorLine } from '../managed/ui';
import { HomeCard, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { History, RefreshCw, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { HomeBoxHere } from './here';
import { MoveChip } from './migrateParts';

/** What every part of the screen is given. */
export interface SetupCtx {
  here: HomeBoxHere;
  o: HomeViewOptions;
  cw: HomeChannelsWords;
}

/** The API a Home box speaks: from its open session, else as last known. */
function versionOf(here: HomeBoxHere) {
  return here.state.phase === 'open' ? here.state.api : (here.version ?? null);
}

/** One call's summary, asked only of the owner connected at home or on the box's own Link. */
export function useSetupHere<C extends HomeSetupCall>(here: HomeBoxHere, call: C) {
  return useHomeSetup(here.app, call, {
    version: versionOf(here),
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected: here.state.phase === 'open',
  });
}

type Setup = ReturnType<typeof useHomeSetup>;
export type Shown<S> = Extract<HomeSetupAccess<S>, { view: 'shown' }>;

const line = (color: string) => ({ borderTopWidth: 1, borderTopColor: color }) as const;

/** What a part shows while it has no summary to show: why, reading, or a failure with Try again. */
export function SetupGate({ ctx, setup, name }: { ctx: SetupCtx; setup: Setup; name: string }) {
  const { o, cw } = ctx;
  const theme = useTheme();
  const { access } = setup;
  if (access.view === 'shown') return null;
  const why = setup.error
    ? 'failed'
    : setup.loading
      ? 'loading'
      : access.view === 'older'
        ? 'older'
        : access.why;
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 12 }} testID={`home-setup-${name}-${why}`}>
        {setup.error ? (
          <>
            <ErrorLine text={homeAppErrorText(setup.error, o)} />
            <HomeSmallButton label={cw.access.readAgain} onPress={setup.readAgain} />
          </>
        ) : setup.loading ? (
          <MoveChip tone="plain" text={cw.access.loading} busy />
        ) : (
          <>
            <Text size={14} lh={1.5} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {homeSetupNoneText(access, o)}
            </Text>
            {access.view === 'unavailable' && setup.mayAsk ? (
              <HomeSmallButton label={cw.access.readAgain} onPress={setup.readAgain} />
            ) : null}
          </>
        )}
      </View>
    </HomeCard>
  );
}

/**
 * A quiet note, or a warning one. A `live` note is what a change came to: a screen reader says it as it appears
 * (TalkBack through the live region, VoiceOver through an announcement), once per text.
 */
export function Note({
  children,
  warn = false,
  live = false,
  testID,
}: {
  children: string;
  warn?: boolean;
  live?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const Glyph = warn ? TriangleAlert : History;
  useEffect(() => {
    if (live && children && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(children);
  }, [live, children]);
  return (
    <View
      testID={testID}
      {...(live ? { accessibilityLiveRegion: 'polite' as const } : {})}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}

/** Where the summary was read, whether the owner may choose now, and Read again. */
export function AccessNote({
  ctx,
  access,
  setup,
  text,
}: {
  ctx: SetupCtx;
  access: Shown<{ checked: string; revision: number }>;
  setup: Setup;
  text: string;
}) {
  const readOnly = homeSetupReadOnlyText(access, ctx.o);
  return (
    <>
      <Note warn={access.readOnly !== null} testID="home-setup-checked">
        {[readOnly, text].filter(Boolean).join(' ')}
      </Note>
      {setup.mayAsk ? (
        <View testID="home-setup-read-again">
          <Button
            label={ctx.cw.access.readAgain}
            variant="secondary"
            icon={RefreshCw}
            busy={setup.reading}
            onPress={setup.readAgain}
          />
        </View>
      ) : null}
    </>
  );
}

/** A list's foot: reading, a failure with Try again, nothing to show, or Show more. */
export function Foot({
  ctx,
  pages,
  empty,
}: {
  ctx: SetupCtx;
  pages: HomeSetupPages<unknown>;
  empty: string;
}) {
  const { o, cw } = ctx;
  const theme = useTheme();
  const top = line(theme.colors.line);
  if (pages.loading)
    return (
      <View style={[{ padding: 16 }, top]}>
        <MoveChip tone="plain" text={cw.access.loading} busy />
      </View>
    );
  return (
    <>
      {pages.restarted ? (
        <View style={[{ padding: 12 }, top]}>
          <Note>{cw.access.listChanged}</Note>
        </View>
      ) : null}
      {pages.error ? (
        <View style={[{ padding: 16, gap: 8 }, top]}>
          <ErrorLine text={homeAppErrorText(pages.error, o)} />
          <HomeSmallButton label={cw.access.readAgain} onPress={pages.refetch} />
        </View>
      ) : null}
      {!pages.error && pages.items.length === 0 ? (
        <Text size={13.5} color={theme.colors.mut} style={[{ padding: 16 }, top]} testID="home-setup-empty">
          {pages.read ? empty : cw.access.offlineEmpty}
        </Text>
      ) : null}
      {pages.hasMore ? (
        <View style={[{ padding: 12 }, top]} testID="home-setup-more">
          <Button label={cw.access.more} variant="secondary" busy={pages.readingMore} onPress={pages.more} />
        </View>
      ) : null}
    </>
  );
}

/** A small caption over a group of lines. */
export function Label({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={12.5} weight={600} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

/** One line of what changes: a name, a quiet part, and what happens to it. */
export function ChangeLine({
  name,
  quiet,
  effect,
  tone = 'plain',
}: {
  name: string;
  quiet?: string | null;
  effect: string;
  tone?: 'ok' | 'warn' | 'plain';
}) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
      <Text size={13.5} weight={600} color={theme.colors.ink}>
        {name}
      </Text>
      {quiet ? ` · ${quiet}` : ''}
      {' · '}
      <Text size={13.5} color={color}>
        {effect}
      </Text>
    </Text>
  );
}

/**
 * The owner's preview of one change: what it touches (children), until when it holds, and Confirm and Cancel. Confirm
 * shows only while the token holds and the owner may choose; a lapsed preview says to preview again.
 */
export function PreviewCard({
  ctx,
  flow,
  title,
  mayConfirm,
  expires,
  onConfirm,
  onCancel,
  children,
  name,
}: {
  ctx: SetupCtx;
  flow: HomeSetupFlow<HomeSetupCall>;
  title: string;
  mayConfirm: boolean;
  expires: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
  name: string;
}) {
  const { cw } = ctx;
  const theme = useTheme();
  const lapsed = flow.status === 'preview' ? flow.lapsed : null;
  const confirming = flow.status === 'confirming';
  return (
    <View
      testID={`home-setup-preview-${name}`}
      style={{
        gap: 12,
        padding: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text size={15} weight={700} lh={1.3} accessibilityRole="header">
          {title}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {cw.preview.lead}
        </Text>
      </View>
      {children}
      {lapsed ? (
        <Note warn live testID={`home-setup-lapsed-${lapsed}`}>
          {lapsed === 'expired' ? cw.preview.expired : cw.preview.moved}
        </Note>
      ) : expires ? (
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {expires}
        </Text>
      ) : null}
      <View style={{ gap: 8 }}>
        {mayConfirm || confirming ? (
          <View testID="home-setup-confirm">
            <Button label={cw.preview.confirm} busy={confirming} onPress={onConfirm} />
          </View>
        ) : null}
        <View testID="home-setup-cancel">
          <Button label={cw.preview.cancel} variant="secondary" disabled={confirming} onPress={onCancel} />
        </View>
      </View>
    </View>
  );
}

/** While a preview is asked for. */
export function Previewing({ ctx }: { ctx: SetupCtx }) {
  return (
    <View style={{ padding: 4 }} testID="home-setup-previewing">
      <MoveChip tone="plain" text={ctx.cw.preview.checking} busy />
    </View>
  );
}

/**
 * What a change came to, once it isn't a preview: saved, refused, lost with Try again (the same request, once more),
 * unknown after a lost token ran out, or failed.
 */
export function ChangeNote({
  ctx,
  flow,
  saved,
  refused,
  onRetry,
}: {
  ctx: SetupCtx;
  flow: HomeSetupFlow<HomeSetupCall>;
  saved: string | null;
  refused: string | null;
  onRetry: () => void;
}) {
  const { o, cw } = ctx;
  switch (flow.status) {
    case 'saved':
      return (
        <Note live testID={`home-setup-saved-${flow.saved.again ? 'again' : 'saved'}`}>
          {saved ?? ''}
        </Note>
      );
    case 'lost':
      return (
        <View style={{ gap: 8 }} testID="home-setup-lost">
          <Note warn live>
            {cw.outcome.lost}
          </Note>
          <View testID="home-setup-try-again">
            <Button label={cw.outcome.tryAgain} variant="secondary" onPress={onRetry} />
          </View>
        </View>
      );
    case 'unknown':
      return (
        <Note warn live testID="home-setup-unknown">
          {cw.outcome.unknown}
        </Note>
      );
    case 'refused':
      return (
        <Note warn live testID={`home-setup-refused-${flow.why}`}>
          {refused ?? ''}
        </Note>
      );
    case 'failed':
      return (
        <Note warn live testID={`home-setup-failed-${flow.at}`}>
          {flow.at === 'confirm' ? cw.outcome.failed : homeAppErrorText(flow.error, o)}
        </Note>
      );
    default:
      return null;
  }
}
