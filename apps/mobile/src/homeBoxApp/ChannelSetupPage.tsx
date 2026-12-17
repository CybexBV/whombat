/**
 * Channels and local devices on the phone (Home API 2.25): channel review, and with `push` local MQTT and encrypted
 * ESPHome setup, on one page with a switch between them. Only the owner opens it, and only on the home network or the
 * box's own Link; below 2.25 it says an update brings it. The Devices tab leads here. Channel review: who switches each
 * value, the ties only the owner settles (previewed, then confirmed once), and the routines held until someone checks
 * them, whose next steps open the pages that already exist. Nothing here switches a device or turns a routine on.
 */

import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  type ChannelRow,
  type ChannelSummary,
  type ChannelWriterState,
  HOME_CHANNEL_STATS,
  type HomeApprovalStep,
  type HomeChannelFilter,
  homeApprovalView,
  homeChannelRefusalText,
  homeChannelRowView,
  homeChannelRulesView,
  homeChannelSummaryView,
  homeChannelsWords,
  homeSetupCheckedText,
  homeTieView,
  homeWriterPreviewInput,
  homeWriterPreviewView,
  homeWriterSavedText,
  type WriterChoice,
  type WriterTie,
  type WriterTieRef,
} from '@whombat/client/home-box-app';
import {
  useHomeChannelApprovals,
  useHomeChannelDetail,
  useHomeChannelTies,
  useHomeChannelValues,
  useHomeChannelWriter,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { RootStackParamList } from '../navigation/routes';
import { HomeCard, HomeCardHead, HomeSmallButton, useHomeOptions } from '../screens/homeBox/parts';
import { SettingsPage } from '../settings/SettingsPages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Cable, ChevronDown, ChevronUp } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { useHomeBoxScope } from './here';
import { Pill } from './MigrateLedger';
import { MoveChip } from './migrateParts';
import { PushSetup } from './PushSetupParts';
import {
  AccessNote,
  ChangeLine,
  ChangeNote,
  Foot,
  Label,
  PreviewCard,
  Previewing,
  type SetupCtx,
  SetupGate,
  type Shown,
  useSetupHere,
} from './setupParts';

type Section = 'ties' | 'approvals' | 'values';
type Access = Shown<ChannelSummary>;
type Writer = ReturnType<typeof useHomeChannelWriter>;

export function ChannelSetupPage({
  push,
  back,
  onPush,
}: {
  push: boolean;
  back?: string;
  onPush: (push: boolean) => void;
}) {
  const here = useHomeBoxScope();
  const o = useHomeOptions();
  const cw = useMemo(() => homeChannelsWords(o.locale), [o.locale]);
  if (!here) return null;
  const ctx: SetupCtx = { here, o, cw };
  return (
    <SettingsPage title={cw.title} lead={cw.lead} back={back ?? cw.back}>
      <View style={{ gap: 14 }} testID={`home-channel-setup-${push ? 'push' : 'channels'}`}>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={cw.views.label}
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
        >
          <Pill
            label={cw.views.channels}
            chosen={!push}
            onPress={() => onPush(false)}
            role="radio"
            testID="home-channel-setup-view-channels"
          />
          <Pill
            label={cw.views.push}
            chosen={push}
            onPress={() => onPush(true)}
            role="radio"
            testID="home-channel-setup-view-push"
          />
        </View>
        {/* Another Home box starts afresh: nothing of one box's previews or lists goes with it. */}
        {push ? <PushSetup key={here.box} ctx={ctx} /> : <ChannelReview key={here.box} ctx={ctx} />}
      </View>
    </SettingsPage>
  );
}

/** Channel review: the summary, ties to choose a writer for, held approvals and every value's channel. */
export function ChannelReview({ ctx }: { ctx: SetupCtx }) {
  const setup = useSetupHere(ctx.here, 'devices.channels');
  const { access } = setup;
  if (access.view !== 'shown') return <SetupGate ctx={ctx} setup={setup} name="channels" />;
  return <ChannelBody ctx={ctx} access={access} setup={setup} />;
}

function ChannelBody({
  ctx,
  access,
  setup,
}: {
  ctx: SetupCtx;
  access: Access;
  setup: ReturnType<typeof useSetupHere<'devices.channels'>>;
}) {
  const { here, o, cw } = ctx;
  const theme = useTheme();
  const view = useMemo(() => homeChannelSummaryView(access.summary, o), [access.summary, o]);
  const initial: Section =
    access.summary.ties.waiting > 0 ? 'ties' : access.summary.held > 0 ? 'approvals' : 'values';
  const [section, setSection] = useState<Section>(initial);
  const [filter, setFilter] = useState<HomeChannelFilter>({});
  const writer = useHomeChannelWriter(here.app, here.box, access.summary.revision);
  const onStat = (state: ChannelWriterState) => {
    setFilter((f) => (f.writer === state ? {} : { writer: state }));
    setSection('values');
  };
  return (
    <>
      <HomeCard>
        <HomeCardHead icon={Cable} title={view.title} sub={view.lead} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14 }} testID="home-channels-summary">
          <Text size={21} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
            {view.values}
          </Text>
        </View>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            borderTopWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          {view.stats.map((s, i) => (
            <Touchable
              key={s.stat}
              onPress={() => onStat(s.stat)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityLabel={`${s.label}: ${s.countText}`}
              accessibilityState={{ selected: filter.writer === s.stat }}
              testID={`home-channels-stat-${s.stat}`}
              style={{
                width: '50%',
                minHeight: 60,
                padding: 14,
                gap: 2,
                borderLeftWidth: i % 2 === 1 ? 1 : 0,
                borderTopWidth: i >= 2 ? 1 : 0,
                borderColor: theme.colors.line,
                backgroundColor: filter.writer === s.stat ? theme.colors.sf2 : undefined,
              }}
            >
              <Text
                size={20}
                mono
                color={
                  s.warn
                    ? theme.colors.warnText
                    : s.stat === 'writes'
                      ? theme.colors.okText
                      : theme.colors.ink
                }
              >
                {s.countText}
              </Text>
              <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                {s.label}
              </Text>
            </Touchable>
          ))}
        </View>
        {view.counts.length > 0 ? (
          <Text
            size={13}
            lh={1.45}
            color={theme.colors.ink2}
            style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}
          >
            {view.counts.join(' · ')}
          </Text>
        ) : null}
      </HomeCard>
      <AccessNote
        ctx={ctx}
        access={access}
        setup={setup}
        text={`${homeSetupCheckedText(access.summary, o)}. ${view.nothingSwitches}`}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
        accessibilityRole="tablist"
        accessibilityLabel={cw.sections.label}
      >
        {(
          [
            ['ties', cw.sections.ties, view.ties],
            ['approvals', cw.sections.approvals, view.held],
            ['values', cw.sections.values, view.total],
          ] as const
        ).map(([key, label, n]) => (
          <Pill
            key={key}
            label={`${label} · ${n}`}
            chosen={section === key}
            onPress={() => setSection(key)}
            role="tab"
            testID={`home-channels-section-${key}`}
          />
        ))}
      </ScrollView>
      {section === 'ties' ? (
        <Ties ctx={ctx} access={access} writer={writer} mayAsk={setup.mayAsk} />
      ) : section === 'approvals' ? (
        <Approvals ctx={ctx} access={access} onTies={() => setSection('ties')} mayAsk={setup.mayAsk} />
      ) : (
        <Values
          ctx={ctx}
          access={access}
          filter={filter}
          onFilter={setFilter}
          onTies={() => setSection('ties')}
          mayAsk={setup.mayAsk}
        />
      )}
    </>
  );
}

/* Ties ----------------------------------------------------------------------------------------------------------- */

function Ties({
  ctx,
  access,
  writer,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  writer: Writer;
  mayAsk: boolean;
}) {
  const { here, o, cw } = ctx;
  const theme = useTheme();
  const pages = useHomeChannelTies(here.app, access.summary.revision, mayAsk);
  const [asked, setAsked] = useState<{ tie: WriterTieRef; choose: WriterChoice } | null>(null);
  const names = useMemo(
    () => new Map(pages.items.flatMap((t) => t.claimants.map((cl) => [cl.device, cl.name] as const))),
    [pages.items],
  );
  const busy = writer.sending || writer.state.status === 'lost' || writer.state.status === 'preview';
  const may = access.choose && pages.revision === access.summary.revision;
  const ask = (tie: WriterTieRef, choose: WriterChoice) => {
    setAsked({ tie, choose });
    void writer.preview(homeWriterPreviewInput(tie, access.summary.revision, choose));
  };
  return (
    <HomeCard>
      <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ padding: 16 }}>
        {cw.ties.lead}
      </Text>
      {pages.items.map((tie) => (
        <TieBlock
          key={tie.tie}
          ctx={ctx}
          tie={tie}
          may={may}
          busy={busy}
          onAsk={ask}
          writer={asked?.tie === tie.tie ? writer : null}
          choose={asked?.tie === tie.tie ? asked.choose : null}
          names={names}
          onDone={() => {
            writer.cancel();
            setAsked(null);
          }}
          mayConfirm={writer.mayConfirm && access.choose}
          o={o}
        />
      ))}
      <Foot ctx={ctx} pages={pages} empty={cw.ties.empty} />
    </HomeCard>
  );
}

function TieBlock({
  ctx,
  tie,
  may,
  busy,
  onAsk,
  writer,
  choose,
  names,
  onDone,
  mayConfirm,
  o,
}: {
  ctx: SetupCtx;
  tie: WriterTie;
  may: boolean;
  busy: boolean;
  onAsk: (tie: WriterTieRef, choose: WriterChoice) => void;
  writer: Writer | null;
  choose: WriterChoice | null;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
  mayConfirm: boolean;
  o: SetupCtx['o'];
}) {
  const { cw } = ctx;
  const theme = useTheme();
  const t = useMemo(() => homeTieView(tie, o), [tie, o]);
  const flow = writer?.state ?? null;
  return (
    <View
      style={{ padding: 16, gap: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-channels-tie-${tie.tie}`}
    >
      <View style={{ gap: 6 }}>
        <Text size={15} weight={600} lh={1.35}>
          {t.title}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {`${t.scope} · ${t.covers}`}
        </Text>
        <MoveChip tone={t.tone} text={tie.state === 'chosen' ? cw.writer.chosen : cw.writer.tie} />
        <Text size={13.5} lh={1.45} color={t.lapsed ? theme.colors.warnText : theme.colors.ink2}>
          {t.line}
        </Text>
      </View>
      <View style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}>
        {t.claimants.map((cl, i) => (
          <View
            key={cl.device}
            testID={`home-channels-claimant-${cl.device}`}
            style={{
              padding: 12,
              gap: 8,
              borderTopWidth: i > 0 ? 1 : 0,
              borderTopColor: theme.colors.line,
              backgroundColor: cl.chosen ? theme.colors.sf2 : undefined,
            }}
          >
            <View style={{ gap: 2 }}>
              <Text size={14.5} weight={600}>
                {cl.name}
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {cl.line}
              </Text>
            </View>
            {cl.chosen ? <MoveChip tone="ok" text={cw.ties.writerNow} /> : null}
            {cl.choice && may ? (
              <View testID={`home-channels-choose-${cl.device}`}>
                <HomeSmallButton
                  label={cl.choice.label}
                  accessibilityLabel={`${cl.choice.label}: ${cl.name}`}
                  disabled={busy}
                  onPress={() => cl.choice && onAsk(tie.tie, cl.choice.choose)}
                />
              </View>
            ) : null}
          </View>
        ))}
      </View>
      {t.revoke && may ? (
        <View testID={`home-channels-revoke-${tie.tie}`}>
          <HomeSmallButton
            label={t.revoke.label}
            ghost
            disabled={busy}
            onPress={() => t.revoke && onAsk(tie.tie, t.revoke.choose)}
          />
        </View>
      ) : null}
      {writer && flow ? (
        flow.status === 'previewing' ? (
          <Previewing ctx={ctx} />
        ) : flow.status === 'preview' || flow.status === 'confirming' ? (
          <WriterPreview ctx={ctx} writer={writer} names={names} onCancel={onDone} mayConfirm={mayConfirm} />
        ) : (
          <ChangeNote
            ctx={ctx}
            flow={flow}
            saved={flow.status === 'saved' ? homeWriterSavedText(flow.saved, choose, o) : null}
            refused={flow.status === 'refused' ? homeChannelRefusalText(flow.why, o) : null}
            onRetry={() => void writer.retry()}
          />
        )
      ) : null}
    </View>
  );
}

function WriterPreview({
  ctx,
  writer,
  names,
  onCancel,
  mayConfirm,
}: {
  ctx: SetupCtx;
  writer: Writer;
  names: ReadonlyMap<string, string>;
  onCancel: () => void;
  mayConfirm: boolean;
}) {
  const { o, cw } = ctx;
  const theme = useTheme();
  const flow = writer.state;
  const preview = flow.status === 'preview' || flow.status === 'confirming' ? flow.preview : null;
  const p = useMemo(
    () => (preview ? homeWriterPreviewView(preview, { ...o, names }) : null),
    [preview, o, names],
  );
  if (!p) return null;
  return (
    <PreviewCard
      ctx={ctx}
      flow={flow}
      title={p.title}
      mayConfirm={mayConfirm}
      expires={p.expires}
      onConfirm={() => void writer.confirm()}
      onCancel={onCancel}
      name="writer"
    >
      <View style={{ gap: 6 }}>
        <Label>{cw.preview.values}</Label>
        {p.values.map((v) => (
          <ChangeLine
            key={v.key}
            name={v.name}
            quiet={v.gang}
            effect={`${v.before} → ${v.after}`}
            tone={v.writes ? 'ok' : 'plain'}
          />
        ))}
        {p.valuesMore ? (
          <Text size={13} color={theme.colors.mut}>
            {p.valuesMore}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 6 }}>
        <Label>{cw.preview.rules}</Label>
        {p.noRules ? (
          <Text size={13.5} color={theme.colors.mut}>
            {p.noRules}
          </Text>
        ) : (
          p.rules.map((r) => <ChangeLine key={r.rule} name={r.name} effect={r.line} tone="warn" />)
        )}
        {p.rulesMore ? (
          <Text size={13} color={theme.colors.mut}>
            {p.rulesMore}
          </Text>
        ) : null}
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {p.rulesNote}
        </Text>
      </View>
    </PreviewCard>
  );
}

/* Held routines -------------------------------------------------------------------------------------------------- */

function Approvals({
  ctx,
  access,
  onTies,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  onTies: () => void;
  mayAsk: boolean;
}) {
  const { here, o, cw } = ctx;
  const theme = useTheme();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const pages = useHomeChannelApprovals(here.app, access.summary.revision, mayAsk);
  const go = (rule: string, step: HomeApprovalStep) => {
    switch (step.action) {
      case 'choose_writer':
        return onTies();
      case 'edit_rule':
        return navigation.push('HomeRuleEdit', { rule, back: cw.title, homeBox: here.box });
      case 'check_rule':
      case 'reapprove':
        return navigation.push('HomeRule', { rule, back: cw.title, homeBox: here.box });
      case 'add_device':
        return navigation.navigate('HomeBox', { box: here.box, tab: 'devices' });
      default:
        return undefined;
    }
  };
  return (
    <HomeCard>
      <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ padding: 16 }}>
        {cw.approvals.lead}
      </Text>
      {pages.items.map((a) => {
        const v = homeApprovalView(a, o);
        return (
          <View
            key={a.rule}
            style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}
            testID={`home-channels-approval-${a.rule}`}
          >
            <Text size={15} weight={600}>
              {v.name}
            </Text>
            <MoveChip tone="warn" text={cw.row.held} />
            {v.values.map((val) => (
              <ChangeLine key={val.key} name={val.value} quiet={val.scene} effect={val.why} />
            ))}
            {v.valuesMore ? (
              <Text size={13} color={theme.colors.mut}>
                {v.valuesMore}
              </Text>
            ) : null}
            {v.next.length > 0 ? <Label>{cw.approvals.next}</Label> : null}
            {v.next.map((step) => (
              <View key={step.action} testID={`home-channels-next-${step.action}`}>
                <HomeSmallButton label={step.label} onPress={() => go(a.rule, step)} />
              </View>
            ))}
          </View>
        );
      })}
      <Foot ctx={ctx} pages={pages} empty={cw.approvals.empty} />
    </HomeCard>
  );
}

/* Values --------------------------------------------------------------------------------------------------------- */

function Values({
  ctx,
  access,
  filter,
  onFilter,
  onTies,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  filter: HomeChannelFilter;
  onFilter: (f: HomeChannelFilter) => void;
  onTies: () => void;
  mayAsk: boolean;
}) {
  const { here, cw } = ctx;
  const pages = useHomeChannelValues(here.app, filter, access.summary.revision, mayAsk);
  const names = useMemo(() => new Map(pages.items.map((r) => [r.device, r.name] as const)), [pages.items]);
  const [opened, setOpened] = useState<string | null>(null);
  const filtered = !!filter.writer || !!filter.attention;
  return (
    <>
      <View accessibilityLabel={cw.filters.legend} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Pill
          label={cw.filters.all}
          chosen={!filtered}
          onPress={() => onFilter({})}
          testID="home-channels-filter-all"
        />
        <Pill
          label={cw.filters.attention}
          chosen={!!filter.attention}
          onPress={() => onFilter(filter.attention ? {} : { attention: true })}
          testID="home-channels-filter-attention"
        />
        {HOME_CHANNEL_STATS.map((s) => (
          <Pill
            key={s}
            label={cw.writer[s]}
            chosen={filter.writer === s}
            onPress={() => onFilter(filter.writer === s ? {} : { writer: s })}
            testID={`home-channels-filter-${s}`}
          />
        ))}
      </View>
      <HomeCard>
        {pages.items.map((row, i) => (
          <ValueRow
            key={row.value}
            ctx={ctx}
            row={row}
            names={names}
            first={i === 0}
            open={opened === row.value}
            onOpen={() => setOpened((v) => (v === row.value ? null : row.value))}
            onTies={onTies}
          />
        ))}
        <Foot ctx={ctx} pages={pages} empty={filtered ? cw.filters.empty : cw.access.empty} />
      </HomeCard>
    </>
  );
}

function ValueRow({
  ctx,
  row,
  names,
  first,
  open,
  onOpen,
  onTies,
}: {
  ctx: SetupCtx;
  row: ChannelRow;
  names: ReadonlyMap<string, string>;
  first: boolean;
  open: boolean;
  onOpen: () => void;
  onTies: () => void;
}) {
  const { here, o, cw } = ctx;
  const theme = useTheme();
  const r = useMemo(() => homeChannelRowView(row, { ...o, names }), [row, o, names]);
  const detail = useHomeChannelDetail(here.app, open && here.state.phase === 'open' ? row.value : null);
  const rules = detail.data?.channel.value === row.value ? homeChannelRulesView(detail.data, o) : null;
  const Chevron = open ? ChevronUp : ChevronDown;
  const facts: [string, string][] = [
    [cw.row.writer, r.writerLine],
    [cw.row.identity, r.identity],
    [cw.row.terms, r.terms],
    [cw.row.feedback, r.feedback],
    [cw.row.fresh, r.fresh],
  ];
  return (
    <View
      style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line }}
      testID={`home-channels-value-${row.value}`}
    >
      <Touchable
        onPress={onOpen}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${r.name}, ${r.writerText}, ${open ? cw.row.hide : cw.row.details}`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, padding: 14 }}
      >
        <View style={{ flex: 1, gap: 4 }}>
          <Text size={14.5} weight={600}>
            {r.name}
          </Text>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {r.sub}
          </Text>
          <MoveChip tone={r.tone} text={r.writerText} />
        </View>
        <Chevron size={18} color={theme.colors.mut} strokeWidth={1.75} />
      </Touchable>
      {open ? (
        <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 8 }}>
          {facts.map(([label, text]) => (
            <View key={label} style={{ gap: 2 }}>
              <Label>{label}</Label>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {text}
              </Text>
            </View>
          ))}
          <View style={{ gap: 2 }}>
            <Label>{cw.row.rules}</Label>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {r.rules}
            </Text>
            {rules?.rules.map((rule) => (
              <Text key={rule.rule} size={13.5} lh={1.45} color={theme.colors.ink2}>
                {[rule.name, rule.line, rule.held ? cw.row.held : null].filter(Boolean).join(' · ')}
              </Text>
            ))}
            {rules?.more ? (
              <Text size={13} color={theme.colors.mut}>
                {rules.more}
              </Text>
            ) : null}
            {row.rules > 0 && !rules ? (
              <Text size={13} color={theme.colors.mut}>
                {here.state.phase !== 'open'
                  ? cw.row.offline
                  : detail.isError
                    ? cw.row.failed
                    : cw.row.loading}
              </Text>
            ) : null}
          </View>
          {r.tie ? <HomeSmallButton label={cw.row.showTie} onPress={onTies} /> : null}
        </View>
      ) : null}
    </View>
  );
}
