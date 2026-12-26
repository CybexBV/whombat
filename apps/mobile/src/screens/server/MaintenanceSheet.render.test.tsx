import { infrastructureText } from '@whombat/client';
import { hostPowerBody } from '@whombat/client/hosts';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { renderOnPhone } from '../../test/render';
import { MaintenanceSheet } from './MaintenanceSheet';

it('leads with advice, keeps warnings visible and opens the evidence without shutting down', async () => {
  const t = infrastructureText('nl');
  const warning = hostPowerBody('host_shutdown', true, 'nl');
  const shutdown = vi.fn();
  const close = vi.fn();
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <MaintenanceSheet
        visible
        target={{ serverId: 'pve-02' }}
        title="pve-02 afsluiten?"
        body={warning}
        onClose={close}
        buttons={[
          { id: 'shutdown', label: 'Afsluiten', variant: 'primary', onPress: shutdown },
          { id: 'cancel', label: 'Annuleren', variant: 'quiet', onPress: close },
        ]}
      />
    </BurrowProvider>,
    { locale: 'nl', inner: createFixtureFetch(), open: true },
  );
  const button = (label: string) => phone.buttons().find((b) => b.label === label);
  const expanded = (label: string) =>
    phone.all('Pressable').find((b) => b.props.accessibilityLabel === label)?.props.accessibilityState
      .expanded;
  try {
    await phone.settle();
    const text = phone.texts();
    expect(text).toContain(t.advice.backup);
    expect(text).toContain(t.partial);
    expect(text.indexOf(warning)).toBeGreaterThan(text.indexOf(t.advice.backup));
    expect(text.join(' ')).not.toContain('02:00–04:00');
    expect(expanded(t.showDetails)).toBe(false);
    expect(button('Afsluiten')?.disabled).toBe(false);
    await button(t.showDetails)?.press();
    expect(expanded(t.hideDetails)).toBe(true);
    expect(phone.texts().join(' ')).toContain('02:00–04:00');
    expect(phone.texts().join(' ')).toContain('k3s-master');
    await button(t.hideDetails)?.press();
    expect(phone.texts().join(' ')).not.toContain('k3s-master');
    expect(shutdown).not.toHaveBeenCalled();
    await button('Annuleren')?.press();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});
