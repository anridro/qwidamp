// Страница настроек расширения (открывается из списка расширений браузера): поддержать автора и открыть плеер.
// Данные — копия DONATE из app/src/main/assets/web/app.js: меняете там — поменяйте и здесь.
/* global chrome, browser */
(() => {
  "use strict";
  const ext = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
  const DONATE = {
    boosty: "https://boosty.to/anridro",
    aimp: "https://github.com/anridro/aimp-yandex-music",
    boostyQr: { n: 25, qr: "M0 0h7v1h-7zM8 0h2v1h-2zM14 0h1v1h-1zM16 0h1v1h-1zM18 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM8 1h1v1h-1zM10 1h1v1h-1zM12 1h1v1h-1zM16 1h1v1h-1zM18 1h1v1h-1zM24 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM8 2h2v1h-2zM11 2h4v1h-4zM18 2h1v1h-1zM20 2h3v1h-3zM24 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM9 3h3v1h-3zM13 3h1v1h-1zM15 3h2v1h-2zM18 3h1v1h-1zM20 3h3v1h-3zM24 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM8 4h1v1h-1zM10 4h1v1h-1zM14 4h1v1h-1zM16 4h1v1h-1zM18 4h1v1h-1zM20 4h3v1h-3zM24 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM9 5h1v1h-1zM16 5h1v1h-1zM18 5h1v1h-1zM24 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h7v1h-7zM9 7h5v1h-5zM16 7h1v1h-1zM0 8h1v1h-1zM3 8h7v1h-7zM11 8h1v1h-1zM14 8h2v1h-2zM17 8h1v1h-1zM20 8h1v1h-1zM22 8h3v1h-3zM0 9h1v1h-1zM3 9h2v1h-2zM8 9h2v1h-2zM11 9h1v1h-1zM13 9h3v1h-3zM19 9h5v1h-5zM0 10h1v1h-1zM2 10h1v1h-1zM6 10h1v1h-1zM8 10h1v1h-1zM12 10h2v1h-2zM15 10h1v1h-1zM21 10h1v1h-1zM24 10h1v1h-1zM1 11h1v1h-1zM3 11h1v1h-1zM5 11h1v1h-1zM7 11h3v1h-3zM11 11h1v1h-1zM15 11h1v1h-1zM21 11h4v1h-4zM0 12h2v1h-2zM3 12h2v1h-2zM6 12h2v1h-2zM9 12h4v1h-4zM16 12h1v1h-1zM18 12h2v1h-2zM24 12h1v1h-1zM0 13h1v1h-1zM4 13h2v1h-2zM7 13h2v1h-2zM13 13h1v1h-1zM15 13h1v1h-1zM20 13h1v1h-1zM23 13h1v1h-1zM0 14h4v1h-4zM5 14h5v1h-5zM11 14h2v1h-2zM15 14h1v1h-1zM17 14h1v1h-1zM20 14h5v1h-5zM0 15h1v1h-1zM2 15h1v1h-1zM5 15h1v1h-1zM7 15h2v1h-2zM11 15h1v1h-1zM14 15h1v1h-1zM16 15h2v1h-2zM19 15h1v1h-1zM21 15h2v1h-2zM24 15h1v1h-1zM0 16h1v1h-1zM3 16h1v1h-1zM6 16h1v1h-1zM12 16h2v1h-2zM16 16h5v1h-5zM22 16h2v1h-2zM8 17h2v1h-2zM11 17h3v1h-3zM15 17h2v1h-2zM20 17h1v1h-1zM22 17h2v1h-2zM0 18h7v1h-7zM8 18h2v1h-2zM11 18h1v1h-1zM13 18h2v1h-2zM16 18h1v1h-1zM18 18h1v1h-1zM20 18h1v1h-1zM24 18h1v1h-1zM0 19h1v1h-1zM6 19h1v1h-1zM8 19h1v1h-1zM10 19h2v1h-2zM13 19h1v1h-1zM15 19h2v1h-2zM20 19h1v1h-1zM23 19h2v1h-2zM0 20h1v1h-1zM2 20h3v1h-3zM6 20h1v1h-1zM8 20h1v1h-1zM10 20h3v1h-3zM14 20h7v1h-7zM0 21h1v1h-1zM2 21h3v1h-3zM6 21h1v1h-1zM8 21h4v1h-4zM14 21h1v1h-1zM16 21h3v1h-3zM23 21h2v1h-2zM0 22h1v1h-1zM2 22h3v1h-3zM6 22h1v1h-1zM10 22h3v1h-3zM20 22h5v1h-5zM0 23h1v1h-1zM6 23h1v1h-1zM9 23h1v1h-1zM12 23h1v1h-1zM15 23h1v1h-1zM17 23h4v1h-4zM22 23h3v1h-3zM0 24h7v1h-7zM8 24h1v1h-1zM10 24h2v1h-2zM16 24h1v1h-1zM21 24h1v1h-1zM24 24h1v1h-1z" },
    why: "Qwidamp бесплатный, без рекламы и с открытым кодом. Поддержка идёт на развитие: время на новые функции и исправления.",
    crypto: "https://github.com/anridro/qwidamp/blob/main/README.ru.md#поддержать-проект", // адреса USDT — только в README, чтобы старые версии не показывали устаревшие
  };
  const $ = s => document.querySelector(s);
  const qrSvg = w => `<svg class="qr" viewBox="-2 -2 ${w.n + 4} ${w.n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${w.n + 4}" height="${w.n + 4}" fill="#fff"/><path d="${w.qr}" fill="#000"/></svg>`;
  $("#why").textContent = DONATE.why;
  $("#bqr").outerHTML = qrSvg(DONATE.boostyQr);
  $("#boosty").onclick = () => ext.tabs.create({ url: DONATE.boosty });
  $("#crypto").onclick = () => ext.tabs.create({ url: DONATE.crypto });
  $("#aimp").onclick = () => ext.tabs.create({ url: DONATE.aimp });
  $("#open").onclick = () => ext.runtime.sendMessage({ qwOpenPlayer: 1 });
  $("#ver").textContent = "Версия " + ext.runtime.getManifest().version;
})();
