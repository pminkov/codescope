// Open the saved result, reusing a window that already has the exact URL.
self.addEventListener('notificationclick', (event) => {
  const { href } = event.notification.data;
  event.notification.close();
  event.waitUntil(openAnalysisNotification(href));
});

// Bring an existing result into view or open its route in the browser.
async function openAnalysisNotification(href) {
  const url = new URL(href, self.location.origin).href;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find(
    // Leave other CodeScope tabs and their in-progress edits alone.
    (client) => client.url === url,
  );
  return existing ? existing.focus() : self.clients.openWindow(url);
}
