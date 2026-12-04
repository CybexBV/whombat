import { I18nProvider } from '@whombat/client/i18n/react';
import { useWhombat } from '@whombat/client/react';
import { type ReactNode, useEffect } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import {
  HouseAutomationsSettingsRows,
  HouseHelpersPage,
  HouseSequenceDetailPage,
  HouseSequencesPage,
} from './HouseAutomationsScreens';

const BURROW = 'thuis';

/** Opens the fake secure session so protocol-gated House hooks see `SESSION_PROTOCOL`. */
function OpenSession({ locale, children }: { locale?: string; children: ReactNode }) {
  const { client } = useWhombat();
  useEffect(() => {
    client.session?.connect();
  }, [client]);
  if (locale) {
    return <I18nProvider locale={locale}>{children}</I18nProvider>;
  }
  return <>{children}</>;
}

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

async function waitForScreen(screen: Awaited<ReturnType<typeof renderOnPhone>>, check: () => boolean) {
  for (let i = 0; i < 15; i++) {
    if (check()) return;
    await screen.settle();
  }
}

describe('House helpers and sequences screens on the phone', () => {
  it('shows Helpers and Sequences rows with counts and opens each screen', async () => {
    const onOpen = vi.fn();
    const screen = await renderOnPhone(
      <OpenSession>
        <HouseAutomationsSettingsRows burrow={BURROW} onOpen={onOpen} />
      </OpenSession>,
    );
    unmount = screen.unmount;

    await waitForScreen(screen, () => screen.texts().some((t) => t.includes('7 helpers')));
    expect(screen.texts()).toContain('Automations');
    expect(screen.texts()).toContain('7 helpers');
    expect(screen.texts()).toContain('2 sequences');

    const openHelpers = screen.buttons().find((b) => b.label === 'Open: Helpers');
    expect(openHelpers).toBeDefined();
    await openHelpers?.press();
    expect(onOpen).toHaveBeenCalledWith('helpers');

    const openSequences = screen.buttons().find((b) => b.label === 'Open: Sequences');
    expect(openSequences).toBeDefined();
    await openSequences?.press();
    expect(onOpen).toHaveBeenCalledWith('sequences');
  });

  it('lists every helper kind and operates switches, choices, and counters', async () => {
    const onToast = vi.fn();
    const sent: Array<{ url: string; body: unknown }> = [];
    const screen = await renderOnPhone(
      <OpenSession>
        <HouseHelpersPage burrow={BURROW} onToast={onToast} />
      </OpenSession>,
      {
        onRequest: (url, init) => {
          if (init?.method === 'POST' && typeof init.body === 'string') {
            sent.push({ url, body: JSON.parse(init.body) });
          }
        },
      },
    );
    unmount = screen.unmount;

    await waitForScreen(screen, () => screen.texts().includes('Morning heating'));
    const allTexts = screen.texts();
    expect(allTexts).toContain('Guests');
    expect(allTexts).toContain('House mode');
    expect(allTexts).toContain('Front door opens today');
    expect(allTexts).toContain('Hallway light timer');
    expect(allTexts).toContain('Front door note');
    expect(allTexts).toContain('Morning wake time');
    expect(allTexts).toContain('Morning heating');

    // Toggle the Guests switch.
    const guestSwitch = screen.all('Switch').find((n) => n.props.accessibilityLabel === 'Guests');
    expect(guestSwitch).toBeDefined();
    await act(async () => {
      guestSwitch?.props.onValueChange?.(true);
    });
    await waitForScreen(screen, () => onToast.mock.calls.length >= 1);
    expect(onToast).toHaveBeenCalledWith('Updated Guests.');

    // Pick a different select option ("Night") and verify the live toast + state update.
    const nightOption = screen.all('Pressable').find((n) => n.props.accessibilityLabel === 'Night');
    expect(nightOption).toBeDefined();
    await act(async () => {
      nightOption?.props.onPress?.({});
    });
    await waitForScreen(screen, () => onToast.mock.calls.length >= 2);
    expect(onToast).toHaveBeenCalledWith('Updated House mode.');

    // Reset the counter helper back to its initial value via number_set (so boxes before minor 82 accept it).
    const resetBtn = screen.buttons().find((b) => b.label === 'Reset');
    expect(resetBtn).toBeDefined();
    await resetBtn?.press();
    await waitForScreen(screen, () => onToast.mock.calls.length >= 3);
    expect(onToast).toHaveBeenCalledWith('Updated Front door opens today.');
    expect(
      sent.some(
        (req) =>
          req.url.endsWith('/house/automations/helpers') &&
          (req.body as { operation?: { op?: string; value?: number } })?.operation?.op === 'number_set' &&
          (req.body as { operation?: { op?: string; value?: number } })?.operation?.value === 0,
      ),
    ).toBe(true);
  });

  it('lists sequences and renders indented plain-words steps on the detail screen', async () => {
    const onSelect = vi.fn();
    const list = await renderOnPhone(
      <OpenSession>
        <HouseSequencesPage burrow={BURROW} onSelect={onSelect} />
      </OpenSession>,
    );
    unmount = list.unmount;

    await waitForScreen(list, () => list.texts().includes('Bedtime'));
    expect(list.texts()).toContain('Bedtime');
    expect(list.texts()).toContain('Morning coffee');
    const viewBedtime = list.buttons().find((b) => b.label === 'View: Bedtime');
    await viewBedtime?.press();
    expect(onSelect).toHaveBeenCalledWith('hsq_bedtime');
    await list.unmount();

    const detail = await renderOnPhone(
      <OpenSession>
        <HouseSequenceDetailPage burrow={BURROW} sequenceId="hsq_bedtime" />
      </OpenSession>,
    );
    unmount = detail.unmount;
    await waitForScreen(detail, () => detail.texts().some((t) => t.includes('Gordijnen')));
    const joined = detail.texts().join('\n');
    expect(joined).toContain('Bedtime');
    expect(joined).toContain('Steps');
    expect(joined).toContain('Gordijnen');
    expect(joined).toContain('◦ ');
  });

  it('renders helpers and sequences copy in Dutch', async () => {
    const screen = await renderOnPhone(
      <OpenSession locale="nl">
        <HouseAutomationsSettingsRows burrow={BURROW} onOpen={() => {}} />
        <HouseSequenceDetailPage burrow={BURROW} sequenceId="hsq_bedtime" />
      </OpenSession>,
    );
    unmount = screen.unmount;

    await waitForScreen(screen, () => screen.texts().includes('Stappen'));
    expect(screen.texts()).toContain('Automatiseringen');
    expect(screen.texts()).toContain('Reeksen');
    expect(screen.texts()).toContain('2 reeksen');
    expect(screen.texts()).toContain('Stappen');
  });
});
