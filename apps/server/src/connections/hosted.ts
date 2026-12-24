/** The addresses where a service people can also run themselves is run by its maker or a public host. */
const HOSTED = /(^|\.)(gitlab\.com|codeberg\.org|gitea\.com|grafana\.net|plausible\.io)$/i;

/** Whether the service at this address is someone else's to run and update, not a machine of the person's. */
export function hostedElsewhere(url: string): boolean {
  try {
    return HOSTED.test(new URL(url).hostname);
  } catch {
    return false;
  }
}
