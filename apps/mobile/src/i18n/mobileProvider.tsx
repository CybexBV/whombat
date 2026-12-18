/**
 * Root locale provider for both phone apps (`App.tsx`), kept apart from Whombat's box-preference sync
 * (`provider.tsx`) so Whombat Home does not load Whombat's session/query preference hooks on startup.
 */
import { I18nProvider } from '@whombat/client/i18n/react';
import { type ReactNode, useState } from 'react';
import { deviceLocale } from './locale';

export function MobileI18nProvider({ locale, children }: { locale?: string; children: ReactNode }) {
  const [system] = useState(deviceLocale);
  return <I18nProvider locale={locale ?? system}>{children}</I18nProvider>;
}
