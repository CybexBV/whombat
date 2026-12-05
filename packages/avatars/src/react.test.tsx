import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentLookProvider } from './lookContext';
import { HumanAvatar, WhombatAvatar } from './react';
import { AVATAR_URLS, avatarUrl, SMALL_AVATAR_URL } from './urls';

describe('<WhombatAvatar>', () => {
  it('is one still image with explicit size, lazy and async, not draggable', () => {
    const html = renderToStaticMarkup(<WhombatAvatar state="working" size={64} label="Dusty" />);
    expect(html).toMatch(/^<img /);
    expect(html).toContain(`src="${AVATAR_URLS.working['bust-480']}"`);
    expect(html).toContain('alt="Dusty"');
    expect(html).toContain('width="64"');
    expect(html).toContain('height="64"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain('draggable="false"');
    expect(html).toContain('data-avatar="working"');
    expect(html).not.toMatch(/border-radius|background|<svg/);
  });

  it('is decorative without a label or when asked, and loads eagerly above the fold', () => {
    expect(renderToStaticMarkup(<WhombatAvatar />)).toContain('alt=""');
    expect(renderToStaticMarkup(<WhombatAvatar label="Dusty" decorative />)).toContain('alt=""');
    expect(renderToStaticMarkup(<WhombatAvatar size={160} eager />)).toContain('loading="eager"');
  });

  it('defaults to idle at 40px and picks the file from the size', () => {
    expect(renderToStaticMarkup(<WhombatAvatar />)).toContain(AVATAR_URLS.idle['bust-160']);
    expect(renderToStaticMarkup(<WhombatAvatar state="thinking" size={32} />)).toContain(
      AVATAR_URLS.thinking.head,
    );
    expect(renderToStaticMarkup(<WhombatAvatar state="thinking" size={24} crop="bust" />)).toContain(
      SMALL_AVATAR_URL,
    );
  });

  it('draws the look it is given, else the one around it, else Dusty', () => {
    expect(renderToStaticMarkup(<WhombatAvatar size={64} />)).toContain('data-look="dusty"');
    const own = renderToStaticMarkup(<WhombatAvatar size={64} look="penny" />);
    expect(own).toContain('data-look="penny"');
    expect(own).toContain(`src="${avatarUrl('idle', 64, 'auto', 'penny')}"`);
    const around = renderToStaticMarkup(
      <AgentLookProvider value="romy">
        <WhombatAvatar size={64} />
        <WhombatAvatar size={64} look="bram" />
      </AgentLookProvider>,
    );
    expect(around).toContain('data-look="romy"');
    expect(around).toContain('data-look="bram"');
  });

  it('is an empty box of the same size while loading, with no request', () => {
    const html = renderToStaticMarkup(<WhombatAvatar size={32} silhouette />);
    expect(html).not.toContain('<img');
    expect(html).toContain('width:32px');
    expect(html).toContain('aria-hidden="true"');
  });
});

describe('<HumanAvatar>', () => {
  it('shows two initials on a tone, labelled when asked', () => {
    const html = renderToStaticMarkup(<HumanAvatar initials="mara okafor" size={28} label="Mara Okafor" />);
    expect(html).toContain('>MA<');
    expect(html).toContain('aria-label="Mara Okafor"');
  });
});

describe('<HumanAvatar> with a photo', () => {
  it('draws the photo round over the initials, which stay underneath while it loads', () => {
    const html = renderToStaticMarkup(
      <HumanAvatar initials="MO" size={32} label="Mara Okafor" src="/api/v1/burrows/hq/attachments/att_1" />,
    );
    expect(html).toContain('aria-label="Mara Okafor"');
    expect(html).toContain('>MO<');
    expect(html).toMatch(/<img src="\/api\/v1\/burrows\/hq\/attachments\/att_1" alt=""/);
    expect(html).toContain('object-fit:cover');
    expect(html).toContain('border-radius:50%');
    expect(html).toContain('data-photo=""');
  });

  it('is the initials alone without a photo', () => {
    const html = renderToStaticMarkup(<HumanAvatar initials="MO" size={32} src={null} />);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('data-photo');
  });
});
