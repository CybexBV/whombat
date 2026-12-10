/**
 * TalkBack (and VoiceOver) walk the accessibility tree in source/DOM order, which on React Native is
 * layout order unless something overrides it (`row-reverse`, `position: 'absolute'` siblings, `zIndex`,
 * `accessibilityViewIsModal` without a backdrop). The approval, DM, Vault and Chat screens read top-to-bottom /
 * left-to-right with no such override, so what's read matches what's shown. This is a static regression
 * guard: it fails loudly if one of these flows starts reordering visually without reordering the tree,
 * rather than proving correctness (see docs/decisions/accessibility.md for the manual TalkBack pass).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../', import.meta.url);

/** Screens/components that make up the approval, DM, Vault and Chat reading order. */
const FLOW_FILES = [
  'screens/ApprovalScreen.tsx',
  'screens/VaultScreen.tsx',
  'screens/VaultEntryScreen.tsx',
  'screens/ConversationScreen.tsx',
  'screens/ChatView.tsx',
  'screens/MessageRow.tsx',
  'ui/chat.tsx',
  'ui/composer.tsx',
  'screens/chatDock.tsx',
  // The composer's “+”.
  'ui/composerButtons.tsx',
  'ui/guide.tsx',
  // A feature request's card in a thread.
  'ui/featureRequestCard.tsx',
  'ui/ListRow.tsx',
  // What answers in Chat (chat-runtime-android.md AP-2715…AP-2728): the icon in the pill, a reply's mark and divider, the sheet.
  'ui/chatRuntime.tsx',
  'screens/ChatRuntimeSheet.tsx',
  // Voice typing's mic and recording bar in the composer (docs/decisions/dictation.md).
  'voice/VoiceBar.tsx',
];

// `accessibilityViewIsModal` is fine on a sheet/modal whose backdrop sits earlier in the tree (`ui/sheet.tsx`); it is
// not part of these three flows and is intentionally not allow-listed here.
const ORDER_BREAKING_PATTERNS = [/row-reverse/, /position:\s*['"]absolute['"]/, /\bzIndex\b/];

/** The parity screens (mobile-parity.md MQ-01…MQ-06): read top to bottom as shown, too. */
const PARITY_FILES = [
  // The assistant's page, its parts and Advanced's (one-agent.md AP-4965).
  'screens/AgentSettingsScreen.tsx',
  'screens/ServicesSection.tsx',
  'screens/agent/NotesSection.tsx',
  'screens/agent/KeysPart.tsx',
  'screens/agent/MayPart.tsx',
  'screens/agent/LooksAheadPart.tsx',
  'settings/AssistantPages.tsx',
  'screens/SpendScreen.tsx',
  'screens/AuditLogScreen.tsx',
  'ui/facts.tsx',
  'screens/CanvasScreen.tsx',
  'screens/DeploysPanel.tsx',
  'screens/DeploysScreen.tsx',
  // The shell (phone-shell-final.md): Places and Search read top to bottom as shown.
  'ui/places.tsx',
  'ui/topRow.tsx',
  'screens/SearchScreen.tsx',
  // Servers and Connections: the heading, its line and `+`, then the rows, read top to bottom as shown.
  'screens/PlaceScreen.tsx',
  // Backup file (backup-file-android.md AP-1220): both panels read top to bottom as shown.
  'managed/BackupFileScreen.tsx',
  // This Whombat's pages, Backups and Sign-in and security, and the list that opens them.
  'settings/SettingsScreen.tsx',
  'settings/WhombatPages.tsx',
  'managed/WhombatPageParts.tsx',
  'managed/WhombatBackupsScreen.tsx',
  'managed/DevicesScreen.tsx',
  'managed/HostStatus.tsx',
  // The desk screen (desk-display-android.md AP-3057): SCREEN and the unlock request read top to bottom as shown.
  'managed/DeskSection.tsx',
  'managed/DeskUnlockCard.tsx',
  // Settings → Screen (desk-display-android.md AP-5865): the page and What it shows read top to bottom as shown; the
  // preview inside it is one picture to TalkBack (`DeskPreviewScreen`, its words read as one line).
  'settings/DeskScreenPage.tsx',
  'settings/DeskShowsPart.tsx',
  // Settings → Screens (desk-display-android.md AP-6000…AP-6022): the list, a screen's page, the editor and its sheets read
  // top to bottom as shown. The grid's tiles are placed over its cells, in reading order (a test below).
  'settings/screens/ScreensList.tsx',
  'settings/screens/ScreenPage.tsx',
  'settings/screens/LayoutEditor.tsx',
  'settings/screens/WidgetSheet.tsx',
  'settings/screens/AddWidgetSheet.tsx',
  // The machine (hardware-support-android.md AP-3258): NETWORK, the Wi-Fi sheet and HARDWARE read top to bottom as shown.
  'managed/NetworkSection.tsx',
  'managed/WifiSheet.tsx',
  'managed/HardwareSection.tsx',
  'managed/MachineParts.tsx',
  // Bluetooth (bluetooth-android.md AP-3758): BLUETOOTH and the Add a device sheet read top to bottom as shown.
  'managed/BluetoothSection.tsx',
  'managed/BluetoothSheet.tsx',
  // Remote help (app remote-help.md AP-4479): REMOTE HELP and the command line's sheet read top to bottom as shown.
  'managed/RemoteHelpSection.tsx',
  // One Whombat (one-whombat-mobile.md AP-1378): Connections, a server, Chats, a chat, Watch, their sheets and cards.
  'screens/NeedsYouSheet.tsx',
  // Point them here (backup-file.md AP-4421): the servers and their state read top to bottom as shown.
  'screens/RepointServersScreen.tsx',
  'screens/ThingScreen.tsx',
  'screens/ServerScreen.tsx',
  // A guest's screen and a server's Backups (proxmox-mobile.md AP-1485…AP-1500).
  'screens/GuestScreen.tsx',
  'screens/guest/parts.tsx',
  'screens/guest/GuestSummary.tsx',
  'screens/guest/GuestSettings.tsx',
  'screens/guest/GuestSheets.tsx',
  'screens/guest/GuestSnapshots.tsx',
  'screens/guest/GuestBackups.tsx',
  'screens/guest/GuestTasks.tsx',
  'screens/ServerBackups.tsx',
  // Incus, Unraid and the self guest (incus-unraid-mobile.md AP-1617…).
  'screens/guest/IncusSettings.tsx',
  'screens/guest/IncusSheets.tsx',
  'screens/guest/IncusBackups.tsx',
  'screens/guest/IncusSummary.tsx',
  'screens/guest/ContainerCard.tsx',
  'screens/server/IncusServer.tsx',
  'screens/server/UnraidParts.tsx',
  'screens/server/UnraidSheets.tsx',
  'screens/guest/LibvirtSettings.tsx',
  'screens/guest/LibvirtSheets.tsx',
  'screens/server/LibvirtServer.tsx',
  // Add a server (server-signin-mobile.md AP-1712).
  'screens/AddServerScreen.tsx',
  // A connection's page (connection-pages-mobile.md AP-1950…).
  'screens/ThingPageScreen.tsx',
  'screens/thing/ThingTabs.tsx',
  'screens/thing/Panels.tsx',
  'screens/thing/Changes.tsx',
  'screens/thing/parts.tsx',
  // Quiet notices (quiet-notices-mobile.md AP-4861, AP-4865): a line's ⋯ menu and What Whombat watches.
  'screens/thing/QuietMenu.tsx',
  'screens/thing/WhatWhombatWatches.tsx',
  'screens/ConnectionScreen.tsx',
  'screens/NewChatSheet.tsx',
  'screens/ChatScreen.tsx',
  // Chat (chat-channel.md AP-2461): the rooms, Settled, a room's thread header and the subject's chip.
  'screens/ChatRoomScreen.tsx',
  // Chat as an inbox: the filters, then the rows top to bottom (chat-inbox-phone.md).
  'screens/ChatInbox.tsx',
  'screens/SettledScreen.tsx',
  'screens/ThreadScreen.tsx',
  'ui/subjectChip.tsx',
  // Settling threads (chat-settle.md AP-6157): the settled line, Settle, the swipe row and Profile's CHAT.
  'ui/threadSettle.tsx',
  'ui/swipeRow.tsx',
  'settings/ChatSettleSection.tsx',
  'screens/NeedsYouScreen.tsx',
  'ui/assistant.tsx',
  'ui/oneSheet.tsx',
  'ui/deviceSkillCard.tsx',
  // Connections (connections-page.md AP-2553; home-redesign-mobile.md AP-2268): its groups and Everything I did.
  'screens/home/Section.tsx',
  'screens/home/DoneParts.tsx',
  // The arranged Overview (overview-arranged.md): the summary card, Today, the parts and a gear's sheet.
  'screens/DoneScreen.tsx',
  // Tabs with an underline (underline-tabs-android.md AP-2636): the tabs, then a trailing Settings, as shown.
  'ui/UnderlineTabs.tsx',
  // Connecting from the phone (phone-connect.md PC-11, AP-2915): Connect {Name}, a builtin's screen and their parts.
  'screens/ConnectScreen.tsx',
  'screens/ConnectAccountScreen.tsx',
  'screens/connect/parts.tsx',
  'screens/connect/AppSetup.tsx',
  'screens/connect/Imap.tsx',
  'screens/connect/FoundOnNetwork.tsx',
  'screens/connect/ConnectionChanges.tsx',
  'ui/radioCards.tsx',
  // The assistant's Name and look: its head, the name with its ideas, Look, then the way of talking.
  'screens/agent/NameAndFacePart.tsx',
  'screens/agent/LookPicker.tsx',
  'screens/agent/NameIdeas.tsx',
];

describe('TalkBack/VoiceOver reading order', () => {
  it('keeps the approval, DM, Vault and Chat flows and the parity screens free of layout-order overrides', () => {
    const offenders: string[] = [];
    for (const file of [...FLOW_FILES, ...PARITY_FILES]) {
      const source = readFileSync(new URL(file, SRC), 'utf8');
      for (const pattern of ORDER_BREAKING_PATTERNS) {
        if (pattern.test(source)) offenders.push(`${file}: ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('reads what floats after what it floats over: the “New messages ↓” pill, the toast’s Undo, New chat', () => {
    const floats = (file: string) => {
      const source = readFileSync(new URL(file, SRC), 'utf8');
      expect(source, file).toMatch(/position:\s*'absolute'/);
      expect(source, file).not.toMatch(/zIndex|row-reverse/);
    };
    // The pill floats over the list's bottom edge: after the list, before the outbox rows and the composer.
    floats('ui/jumpPill.tsx');
    const chat = readFileSync(new URL('screens/ChatView.tsx', SRC), 'utf8');
    expect(chat.indexOf('<FlatList')).toBeGreaterThan(0);
    expect(chat.indexOf('<NewMessagesPill')).toBeGreaterThan(chat.indexOf('<FlatList'));
    expect(chat.indexOf('<Composer')).toBeGreaterThan(chat.indexOf('<NewMessagesPill'));
    // The toast floats over every screen: after the stack, so its Undo comes after the screen whose line it took back.
    floats('ui/Toast.tsx');
    const root = readFileSync(new URL('navigation/RootNavigator.tsx', SRC), 'utf8');
    expect(root.lastIndexOf('</Stack.Navigator>')).toBeGreaterThan(0);
    expect(root.indexOf('<ToastHost')).toBeGreaterThan(root.lastIndexOf('</Stack.Navigator>'));
    // The round New chat button sits over the list's corner: the threads come first.
    floats('ui/newChatButton.tsx');
    const inbox = readFileSync(new URL('screens/ChatInbox.tsx', SRC), 'utf8');
    expect(inbox.indexOf('<NewChatButton')).toBeGreaterThan(inbox.indexOf('<FlatList'));
  });

  it('reads the arrow between the two backup places just before the copy’s card it floats from', () => {
    const cards = readFileSync(new URL('managed/BackupPlaceCards.tsx', SRC), 'utf8');
    expect(cards).toMatch(/position:\s*'absolute'/);
    expect(cards).not.toMatch(/zIndex|row-reverse/);
    const away = cards.slice(cards.indexOf('export function AwayPlaceCard'));
    expect(away.indexOf('<Seam')).toBeGreaterThan(0);
    expect(away.indexOf('<Kicker')).toBeGreaterThan(away.indexOf('<Seam'));
  });

  it('reads a screen’s tiles in the page’s order, as they are drawn over the cells', () => {
    // The tiles sit over the cells (`position: 'absolute'`), so their order in the tree is the page's widgets' order,
    // which the draft sorts by row then column; the cells under them are hidden from TalkBack, and nothing is raised.
    const grid = readFileSync(new URL('settings/screens/TileGrid.tsx', SRC), 'utf8');
    expect(grid).not.toMatch(/zIndex|row-reverse/);
    expect(grid).toMatch(/importantForAccessibility="no-hide-descendants"/);
    expect(grid.indexOf('{children}')).toBeGreaterThan(grid.indexOf('{empty}'));
    // Add a screen reads top to bottom; its one overlay is the six letters' field over its boxes, which TalkBack doesn't
    // read: one field, “The six letters”.
    const add = readFileSync(new URL('settings/screens/AddScreenSheet.tsx', SRC), 'utf8');
    expect(add.match(/position:\s*'absolute'/g)).toHaveLength(1);
    expect(add).not.toMatch(/zIndex|row-reverse/);
  });
});
