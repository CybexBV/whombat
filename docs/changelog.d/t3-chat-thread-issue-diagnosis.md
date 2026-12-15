- Projects now wait briefly before restarting a builder or reviewer whose turn ended without a reply, and interrupt
  any older attempt that wakes back up so duplicate copies don't run side by side.
- Summary secret redaction no longer skips private keys that appear immediately after an API or Slack token prefix.
