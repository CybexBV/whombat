/** Overview's words, shared by web and phone. */
import { clientTranslator } from '../i18n/catalog';

export function overviewWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    readingHistory: tr.t('overview.readingHistory'),
    couldntRefresh: (what: string) => tr.t('overview.couldntRefresh', { what }),
    savedFrom: (when: string) => tr.t('overview.savedFrom', { when }),
    savedUnknown: tr.t('overview.savedUnknown'),
    keepLast: tr.t('overview.keepLast'),
    keepPage: tr.t('overview.keepPage'),
    couldntRead: (what: string) => tr.t('overview.couldntRead', { what }),
    noSaved: tr.t('overview.noSaved'),
    tryAgain: tr.t('overview.tryAgain'),
    moreDetail: tr.t('overview.moreDetail'),
    loading: (what: string) => tr.t('overview.loading', { what }),
    columns: {
      cpu: tr.t('overview.col.cpu'),
      memory: tr.t('overview.col.memory'),
      storage: tr.t('overview.col.storage'),
      temp: tr.t('overview.col.temp'),
      running: tr.t('overview.col.running'),
    },
    noSensor: tr.t('overview.noSensor'),
    noSensorValue: '–',
    nothingRunning: tr.t('overview.nothingRunning'),
  };
}
