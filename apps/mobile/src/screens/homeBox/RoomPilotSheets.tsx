/**
 * A pilot room's bottom sheets on the phone (docs/design-handoff/home-room/, its phone width): the review of one
 * light's choice with Home's current and proposed ends, Good night's preview (which sends nothing) and its result for
 * each light. Every word and figure is the shared view's (`@whombat/client/home-box-app`); Check again only reads.
 */
import {
  type RoomChoiceKind,
  type RoomPilotInput,
  type RoomReportLine,
  type RoomWords,
  roomNightPreview,
  roomNightResults,
  roomReviewView,
} from '@whombat/client/home-box-app';
import type { RoomReviewOutcome } from '@whombat/client/home-box-app/react';
import { type ReactNode, useRef } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Clock3, type LucideIcon, MoonStar, Play, Power, RefreshCw, X } from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import {
  LIGHT_ICONS,
  PILOT_TARGET,
  PilotActions,
  PilotButton,
  PilotEyebrow,
  PilotReportLine,
} from './roomPilotParts';

/** A choice Home reviewed and the person may now confirm. */
export type RoomReviewed = Extract<RoomReviewOutcome, { ok: true }>['review'];

export type RoomPilotSheet =
  | { kind: 'review'; review: RoomReviewed; choice: RoomChoiceKind }
  | { kind: 'preview' }
  | { kind: 'results' };

const CHOICE_ICONS: Record<RoomChoiceKind, LucideIcon> = { set: Power, resume: Play, extend: Clock3 };

/**
 * The room's one sheet: what `sheet` says, or nothing. The last one stays drawn while the sheet slides away.
 * `busy` names the step on its way (`choose`, `night`, `check`); `line` replaces the results' quiet line once a
 * Check again found nothing new.
 */
export function RoomPilotSheets({
  sheet,
  input,
  w,
  busy,
  line,
  onClose,
  onConfirm,
  onStart,
  onCheck,
}: {
  sheet: RoomPilotSheet | null;
  input: RoomPilotInput | null;
  w: RoomWords;
  busy: string | null;
  line: string | null;
  onClose: () => void;
  onConfirm: (review: RoomReviewed, choice: RoomChoiceKind) => void;
  onStart: () => void;
  onCheck: () => void;
}) {
  const last = useRef(sheet);
  if (sheet) last.current = sheet;
  const shown = sheet ?? last.current;
  const body = shown && input ? sheetBody(shown) : null;
  return (
    <Sheet
      visible={sheet !== null && body !== null}
      onClose={onClose}
      label={body?.title ?? w.night.title}
      closeLabel={w.act.close}
      dismissible={busy === null}
      maxHeight="90%"
    >
      {body ? (
        <Frame icon={body.icon} title={body.title} sub={body.sub} close={w.act.close} onClose={onClose}>
          {body.content}
          <PilotActions top={24}>{body.actions}</PilotActions>
        </Frame>
      ) : null}
    </Sheet>
  );

  function sheetBody(s: RoomPilotSheet) {
    if (!input) return null;
    if (s.kind === 'review') {
      const rv = roomReviewView(input, s.review, s.choice);
      if (!rv) return null;
      return {
        icon: CHOICE_ICONS[s.choice],
        title: rv.title,
        sub: rv.sub,
        content: (
          <>
            <Ends
              rows={[
                [w.review.resumes, rv.current],
                [w.review.after, rv.proposed],
              ]}
            />
            <Hint text={rv.hint} />
          </>
        ),
        actions: (
          <>
            <PilotButton label={w.act.cancel} onPress={onClose} grow disabled={busy !== null} />
            <PilotButton
              label={rv.confirm}
              spoken={rv.title}
              kind="primary"
              grow
              busy={busy === 'choose'}
              disabled={busy !== null}
              onPress={() => onConfirm(s.review, s.choice)}
            />
          </>
        ),
      };
    }
    if (s.kind === 'preview') {
      const preview = roomNightPreview(input);
      return {
        icon: MoonStar,
        title: w.night.title,
        sub: preview.message,
        content: (
          <>
            <Report lines={preview.lines} top={20} />
            <Hint text={preview.hint} />
          </>
        ),
        actions: preview.canStart ? (
          <>
            <PilotButton label={w.act.cancel} onPress={onClose} grow disabled={busy !== null} />
            <PilotButton
              label={w.night.start}
              icon={MoonStar}
              kind="primary"
              grow
              busy={busy === 'night'}
              disabled={busy !== null}
              onPress={onStart}
            />
          </>
        ) : (
          <PilotButton label={w.act.done} onPress={onClose} grow />
        ),
      };
    }
    const results = roomNightResults(input);
    if (!results) return null;
    return {
      icon: MoonStar,
      title: w.night.title,
      sub: results.summary,
      content: (
        <>
          <PilotEyebrow text={results.when} top={24} />
          <Report lines={results.lines} top={8} />
          {results.changed.map((text) => (
            <Hint key={text} text={text} />
          ))}
          {results.complete ? null : <Hint text={line ?? w.night.checkOnly} live />}
        </>
      ),
      actions: (
        <>
          <PilotButton
            label={w.act.done}
            kind={results.complete ? 'primary' : 'plain'}
            grow
            disabled={busy === 'check'}
            onPress={onClose}
          />
          {results.complete ? null : (
            <PilotButton
              label={w.act.check}
              icon={RefreshCw}
              kind="primary"
              grow
              busy={busy === 'check'}
              disabled={busy !== null}
              onPress={onCheck}
            />
          )}
        </>
      ),
    };
  }
}

/** A sheet's top: its picture and Close, the title, the line under it, then what it holds. */
export function Frame({
  icon: Icon,
  title,
  sub,
  close,
  onClose,
  children,
}: {
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  close: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: 44,
            height: 44,
            borderRadius: theme.radii.buttonLarge,
            backgroundColor: theme.colors.sf2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon size={24} color={theme.colors.brand} strokeWidth={1.75} />
        </View>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={close}
          feedback="wash"
          ringRadius={theme.radii.button}
          onPress={onClose}
          style={{
            width: PILOT_TARGET,
            height: PILOT_TARGET,
            borderRadius: theme.radii.button,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <X size={22} color={theme.colors.ink2} strokeWidth={1.75} />
        </Touchable>
      </View>
      <Text
        size={23}
        weight={700}
        lh={1.15}
        tracking={-0.02}
        accessibilityRole="header"
        style={{ marginTop: 10, marginBottom: 6 }}
      >
        {title}
      </Text>
      {sub ? (
        <Text size={16} lh={1.45} color={theme.colors.ink2}>
          {sub}
        </Text>
      ) : null}
      {children}
    </SheetScrollView>
  );
}

/** Home's current and proposed ends, side by side with their labels. */
export function Ends({ rows }: { rows: readonly (readonly [string, string])[] }) {
  const theme = useTheme();
  return (
    <View
      style={{
        marginTop: 20,
        paddingVertical: 10,
        borderTopWidth: 1,
        borderBottomWidth: 1,
        borderColor: theme.colors.line,
      }}
    >
      {rows.map(([label, value]) => (
        <View
          key={label}
          accessible
          accessibilityLabel={`${label}, ${value}`}
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: 6,
            paddingVertical: 6,
          }}
        >
          <Text size={15.5} lh={1.45}>
            {label}
          </Text>
          <Text size={16} weight={500} mono lh={1.4}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Report({ lines, top }: { lines: readonly RoomReportLine[]; top: number }) {
  const theme = useTheme();
  if (!lines.length) return null;
  return (
    <View style={{ marginTop: top, borderTopWidth: 1, borderBottomWidth: 1, borderColor: theme.colors.line }}>
      {lines.map((l, i) => (
        <PilotReportLine
          key={l.target}
          icon={LIGHT_ICONS[l.glyph]}
          name={l.name}
          detail={l.detail}
          value={l.value}
          tone={l.tone}
          first={i === 0}
        />
      ))}
    </View>
  );
}

export function Hint({ text, live = false }: { text: string; live?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      size={15}
      lh={1.45}
      color={theme.colors.mut}
      accessibilityLiveRegion={live ? 'polite' : undefined}
      style={{ marginTop: 16 }}
    >
      {text}
    </Text>
  );
}
