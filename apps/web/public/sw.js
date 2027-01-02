/* Seplex PWA Service Worker — 离线安装支持与零明文 Web Push 后台提醒 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {
    title: 'Seplex',
    body: '收到一条新的加密消息',
    url: '/#/chat',
    tag: 'seplex-message',
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = {
          title: typeof parsed.title === 'string' ? parsed.title : data.title,
          body: typeof parsed.body === 'string' ? parsed.body : data.body,
          url: typeof parsed.url === 'string' ? parsed.url : data.url,
          tag: typeof parsed.tag === 'string' ? parsed.tag : data.tag,
        };
      }
    } catch {
      // 解析失败时使用默认安全提示
    }
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // 若应用窗口当前正在前台聚焦，跳过系统推送避免重复打扰
      const hasFocused = windowClients.some(
        (c) => c.visibilityState === 'visible' && c.focused,
      );
      if (hasFocused) return;
      return self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.tag,
        renotify: true,
        data: { url: data.url },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/#/chat') || '/#/chat';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      const fullTarget = new URL(targetUrl, self.location.origin).href;
      for (const client of windowClients) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          if ('navigate' in client) {
            return client.navigate(fullTarget).then(() => client.focus());
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullTarget);
      }
    }),
  );
});
