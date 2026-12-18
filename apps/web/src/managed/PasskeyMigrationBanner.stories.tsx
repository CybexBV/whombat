import type { Meta, StoryObj } from '@storybook/react-vite';
import { PasskeyMigrationBannerView } from './PasskeyMigrationBanner';

/** The move to one passkey, as the line in the shell's notice slot shows it. */
const meta = {
  title: 'Managed/Passkey line',
  component: PasskeyMigrationBannerView,
  parameters: { layout: 'fullscreen' },
  args: { mode: 'switch', onAction: () => {}, onLater: () => {}, locale: 'en' },
} satisfies Meta<typeof PasskeyMigrationBannerView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The Whombat's person, asked to switch to one passkey. */
export const Switch: Story = {};

/** A member whose passkeys here are older ones: make one, or use the one they have. */
export const MemberMake: Story = { args: { mode: 'memberSetup', way: 'make', onOther: () => {} } };

/** The same member after “I already have a passkey”. */
export const MemberUse: Story = { args: { mode: 'memberSetup', way: 'link', onOther: () => {} } };
