import type { Meta, StoryObj } from '@storybook/react-vite';
import { AVATAR_LOOKS, avatarVariant, FACE_STATES, HUMAN_TONES } from '@whombat/avatars';
import { HumanAvatar, WhombatAvatar } from '@whombat/avatars/react';
import { agentLookBackground } from '@whombat/client';
import { agentLookCharacter } from '@whombat/core';
import type { CSSProperties, ReactNode } from 'react';

const meta = {
  title: 'Foundations/Avatars',
  parameters: { layout: 'padded' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** The ladder: busts at 160, 64 and 40, the head at 32, the small head at 24 and 16. */
const AGENT_SIZES = [160, 64, 40, 32, 24, 16] as const;
const HUMAN_SIZES = [22, 24, 26, 28, 30, 32, 36, 40, 44] as const;

const caption: CSSProperties = { font: 'var(--type-mono-meta-small)', color: 'var(--mut)' };
const cell: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 };

function Grid({ columns, children }: { columns: number; children: ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `120px repeat(${columns}, max-content)`,
        alignItems: 'end',
        gap: '20px 28px',
        color: 'var(--ink)',
      }}
    >
      {children}
    </div>
  );
}

/** Dusty's states as columns, each size a row (its file in the left column). */
function AgentGrid({ silhouette = false }: { silhouette?: boolean }) {
  return (
    <Grid columns={FACE_STATES.length}>
      <span />
      {FACE_STATES.map((state) => (
        <span key={state} style={caption}>
          {state}
        </span>
      ))}
      {AGENT_SIZES.map((size) => (
        <SizeRow key={size} size={size} silhouette={silhouette} />
      ))}
    </Grid>
  );
}

function SizeRow({ size, silhouette }: { size: number; silhouette: boolean }) {
  return (
    <>
      <span style={{ ...caption, alignSelf: 'center' }}>
        {avatarVariant(size)} {size}
      </span>
      {FACE_STATES.map((state) => (
        <div key={state} style={cell}>
          <WhombatAvatar size={size} state={state} eager silhouette={silhouette} label="Dusty" />
        </div>
      ))}
    </>
  );
}

export const States: Story = {
  name: 'Dusty’s states',
  render: () => <AgentGrid />,
};

/** Each look (Dusty and his friends) in each state at 64, on its own colour's chip; a picture not painted yet is Dusty's. */
export const Looks: Story = {
  name: 'Looks',
  render: () => (
    <Grid columns={FACE_STATES.length}>
      <span />
      {FACE_STATES.map((state) => (
        <span key={state} style={caption}>
          {state}
        </span>
      ))}
      {AVATAR_LOOKS.map((look) => (
        <LookRow key={look} look={look} />
      ))}
    </Grid>
  ),
};

function LookRow({ look }: { look: (typeof AVATAR_LOOKS)[number] }) {
  const name = agentLookCharacter(look).name;
  return (
    <>
      <span style={{ ...caption, alignSelf: 'center' }}>{name}</span>
      {FACE_STATES.map((state) => (
        <div key={state} style={{ ...cell, borderRadius: 16, background: agentLookBackground(look) }}>
          <WhombatAvatar size={64} state={state} look={look} eager label={name} />
        </div>
      ))}
    </>
  );
}

export const Silhouette: Story = {
  name: 'Silhouette (loading / unknown)',
  render: () => <AgentGrid silhouette />,
};

export const Humans: Story = {
  name: 'Human avatars',
  render: () => (
    <Grid columns={HUMAN_SIZES.length}>
      <span />
      {HUMAN_SIZES.map((s) => (
        <span key={s} style={caption}>
          {s}
        </span>
      ))}
      {HUMAN_TONES.map((tone, i) => {
        const initials = ['MO', 'JV', 'PR', 'TB', 'HK'][i] ?? 'MO';
        return <HumanRow key={tone} tone={tone} initials={initials} />;
      })}
    </Grid>
  ),
};

function HumanRow({ tone, initials }: { tone: string; initials: string }) {
  return (
    <>
      <span style={{ ...caption, alignSelf: 'center' }}>{tone}</span>
      {HUMAN_SIZES.map((s) => (
        <div key={s} style={cell}>
          <HumanAvatar initials={initials} tone={tone} size={s} />
        </div>
      ))}
    </>
  );
}
