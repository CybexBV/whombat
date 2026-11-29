import { liveT, liveText } from '../../i18n/live';

/**
 * The web's own words of Settings → Skills (app hermes-skills.md AP-5530…AP-5545; was AP-5230…AP-5234, all-skills.md
 * AP-2306…AP-2314); the words shared with the phone are the client's `SKILL_LIBRARY_TEXT` and `SKILL_HUB_TEXT`. Plain
 * and short, the product's curly quotes and middle dots; the agent's name always comes from data.
 */
export const SKILLS_WORDS = liveText(
  {
    show: 'appText.skills.show',
    notChanged: 'appText.skills.notChanged',

    /* The open skill. */
    close: 'appText.skills.close',
    edit: 'appText.skills.edit',
    files: 'appText.skills.files',
    cancel: 'appText.skills.cancel',
    openError: 'appText.skills.openError',
    fileError: 'appText.skills.fileError',

    /* Edit. */
    description: 'appText.skills.description',
    write: 'appText.skills.write',
    preview: 'appText.skills.preview',
    editMode: 'appText.skills.editMode',
    save: 'appText.skills.save',
    saved: 'appText.skills.saved',
    marksChanged: 'appText.skills.marksChanged',
    emptyBody: 'appText.skills.emptyBody',

    /* Compare: Hermes's against this one. */
    same: 'appText.skills.same',
    otherFiles: 'appText.skills.otherFiles',
  },
  {
    switchLabel: (skill: string, agent: string) => liveT('appText.skills.switchLabel', { skill, agent }),
    loadError: (agent: string) => liveT('appText.skills.loadError', { agent }),
    /** The skill's own file, by its name. */
    instructions: 'SKILL.md',
    compareLegend: liveText({ del: 'appText.skills.legendDel', add: 'appText.skills.legendAdd' }),
  },
);
