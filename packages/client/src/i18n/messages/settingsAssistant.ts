/**
 * The words of the assistant's pages of Settings: Personalization (its name and look, its way of talking, Memory and
 * the note it reads in every chat), AI account and Permissions. Each page shows a short overview first and opens an
 * editor from a row; these are the overview's and the editors' own words. The assistant's name fills `{name}`.
 */
import { interpolate } from '@whombat/core/i18n';
import { clientTree, treeCatalogs } from '../tree';

export const SETTINGS_ASSISTANT_WORDS = treeCatalogs(
  'settingsAssistant',
  {
    common: {
      edit: 'Edit',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      back: 'Back to {page}',
      didntSave: 'That didn’t save. Try again.',
    },
    personal: {
      yourAssistant: 'Your assistant',
      editLabel: 'Edit {name}’s name and look',
      identity: 'Name and look',
      name: 'Name',
      inChat: 'In chat',
      tools: 'Tools',
      talk: 'Way of talking',
      talkPick: 'Pick how {name} talks to you.',
      sampleLabel: 'For example',
      suggestions: 'Suggestions',
      suggestionsLine: 'Let {name} suggest things to do next.',
      resetDontAsk: 'Reset ‘Don’t ask again’',
      resetDone: 'Reset. {name} may suggest those again.',
    },
    notes: {
      everyChat: 'In every chat',
      add: 'Add a note',
      addLine: 'Something {name} should always keep in mind.',
      editLine: 'Edit note',
      title: 'Note for every chat',
      label: 'What should {name} keep in mind?',
      changed: 'Changed {when}',
    },
    ai: {
      connected: 'Connected',
      notConnected: 'Not signed in',
      change: 'Change',
      changeLabel: 'Change the AI account {name} uses',
      changeTitle: 'Change account',
      signIn: 'Sign-in',
      howWorks: 'How {name} works',
      model: 'Model',
      automatic: 'Automatic · {name} chooses for you.',
      customize: 'Customize',
      customizeLabel: 'Customize {name}’s model',
      modelTitle: 'Model preferences',
      modelNote: 'Automatic lets {name} choose for each task.',
    },
    may: {
      activity: 'Recent activity',
      change: 'Change',
      changeLabel: 'Change what {name} may do on {thing}',
    },
  },
  {
    common: {
      edit: 'Wijzigen',
      cancel: 'Annuleren',
      save: 'Opslaan',
      saving: 'Opslaan…',
      back: 'Terug naar {page}',
      didntSave: 'Dat is niet opgeslagen. Probeer het opnieuw.',
    },
    personal: {
      yourAssistant: 'Je assistent',
      editLabel: 'Naam en uiterlijk van {name} wijzigen',
      identity: 'Naam en uiterlijk',
      name: 'Naam',
      inChat: 'In de chat',
      tools: 'Hulpmiddelen',
      talk: 'Manier van praten',
      talkPick: 'Kies hoe {name} met je praat.',
      sampleLabel: 'Bijvoorbeeld',
      suggestions: 'Suggesties',
      suggestionsLine: 'Laat {name} voorstellen wat je hierna kunt doen.',
      resetDontAsk: '‘Niet meer vragen’ terugzetten',
      resetDone: 'Teruggezet. {name} mag die weer voorstellen.',
    },
    notes: {
      everyChat: 'In elke chat',
      add: 'Notitie toevoegen',
      addLine: 'Iets wat {name} altijd moet onthouden.',
      editLine: 'Notitie wijzigen',
      title: 'Notitie voor elke chat',
      label: 'Wat moet {name} altijd onthouden?',
      changed: 'Gewijzigd {when}',
    },
    ai: {
      connected: 'Verbonden',
      notConnected: 'Niet ingelogd',
      change: 'Wijzigen',
      changeLabel: 'Het AI-account van {name} wijzigen',
      changeTitle: 'Account wijzigen',
      signIn: 'Inloggen',
      howWorks: 'Hoe {name} werkt',
      model: 'Model',
      automatic: 'Automatisch · {name} kiest voor je.',
      customize: 'Aanpassen',
      customizeLabel: 'Het model van {name} aanpassen',
      modelTitle: 'Modelvoorkeuren',
      modelNote: 'Met Automatisch kiest {name} per taak.',
    },
    may: {
      activity: 'Recente activiteit',
      change: 'Wijzigen',
      changeLabel: 'Wijzigen wat {name} mag doen op {thing}',
    },
  },
);

/** The words of the assistant's pages of Settings in `locale`, with the assistant called `name`. */
export function settingsAssistantWords(name: string, locale?: string | null) {
  const w = clientTree(locale, SETTINGS_ASSISTANT_WORDS);
  const n = (s: string) => interpolate(s, { name });
  return {
    common: { ...w.common, back: (page: string) => interpolate(w.common.back, { page }) },
    personal: {
      ...w.personal,
      editLabel: n(w.personal.editLabel),
      talkPick: n(w.personal.talkPick),
      suggestionsLine: n(w.personal.suggestionsLine),
      resetDone: n(w.personal.resetDone),
    },
    notes: {
      ...w.notes,
      addLine: n(w.notes.addLine),
      label: n(w.notes.label),
      changed: (when: string) => interpolate(w.notes.changed, { when }),
    },
    ai: {
      ...w.ai,
      changeLabel: n(w.ai.changeLabel),
      howWorks: n(w.ai.howWorks),
      automatic: n(w.ai.automatic),
      customizeLabel: n(w.ai.customizeLabel),
      modelNote: n(w.ai.modelNote),
    },
    may: {
      ...w.may,
      changeLabel: (thing: string) => interpolate(w.may.changeLabel, { name, thing }),
    },
  };
}

export type SettingsAssistantWords = ReturnType<typeof settingsAssistantWords>;
