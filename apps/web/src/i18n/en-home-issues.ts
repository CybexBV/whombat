/**
 * The web app's English words for what needs the person at home, in a Whombat's Inbox (docs/contracts/home-inbox.md):
 * the offer, the At home card and each home's line. Spread into `en.ts` (`nl-home-issues.ts` has their Dutch). The
 * issues' own words are the client's (`allWhombatsWords`, `homeHealthWords`), shared with the existing home rows.
 */
export const EN_HOME_ISSUES = {
  'homeIssues.title': 'At home',
  'homeIssues.offer': 'See what needs you at home here too.',
  'homeIssues.turnOn': 'Turn on',
  'homeIssues.turnOff': 'Turn off',
  'homeIssues.line': 'Each check asks for your passkey. Your home tells Whombat only what needs you.',
  'homeIssues.check': 'Check',
  'homeIssues.checkAgain': 'Check again',
  'homeIssues.checking': 'Checking…',
  'homeIssues.touch': 'Use your passkey to check it.',
  'homeIssues.notChecked': 'Not checked yet',
  'homeIssues.nothing': 'Nothing needs you',
  'homeIssues.some': { one: '{n} thing needs you', other: '{n} things need you' },
  'homeIssues.older': 'This home can’t answer here yet. Open it to see what needs you.',
  'homeIssues.newer': 'This home is newer than Whombat here. Open it to see what needs you.',
  'homeIssues.open': 'Open',
  'homeIssues.refused': 'Only the home’s owner can check it here.',
  'homeIssues.unreachable': 'Couldn’t reach it. Try again later.',
} as const;
