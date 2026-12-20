import type { Page } from '@playwright/test';

/** The worker asks the live page to take a tap, keeping the previous page in browser history. */
export async function notificationClick(page: Page, path: string) {
  await page.evaluate((path) => {
    const { port1, port2 } = new MessageChannel();
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('The active page did not take the tap')), 1000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timeout);
        port1.close();
        if (data === 'accepted') resolve();
        else reject(new Error('The active page declined the tap'));
      };
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', {
          origin: location.origin,
          ports: [port2],
          data: {
            type: 'notification-tap',
            product: path.startsWith('/homebox?') ? 'home' : 'whombat',
            path,
            until: Date.now() + 1000,
          },
        }),
      );
    });
  }, path);
}
