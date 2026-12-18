import { whatsNewAppOf } from '@whombat/client/managed';
import { useState } from 'react';
import { LegalPage } from '../../legal/LegalPage';
import { whatsNewMarkdownFor } from './changelog';

/**
 * What's new on the hosted app without signing in (`/settings/whats-new`, opened as the first page: a link, the
 * phone): drawn like the legal pages. `?app=home` shows Whombat Home's lines and the shared ones, under Home's own
 * heading; without it the page is Whombat's, as every earlier link is. The address is read once, as the page opens.
 */
export function WhatsNewPublicPage() {
  const [app] = useState(() => whatsNewAppOf(typeof window === 'undefined' ? '' : window.location.search));
  return <LegalPage text={whatsNewMarkdownFor(app)} governing={false} />;
}
