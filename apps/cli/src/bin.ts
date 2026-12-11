/** Entry point of `whombat` (`pnpm whombat …` in a checkout, `app/cli.mjs` in the runtime bundle). */
import { main } from './main';

// Let stdout/stderr drain before the process exits instead of truncating large piped outputs.
process.exitCode = await main(process.argv.slice(2));
