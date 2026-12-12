// Qwidamp в браузере, фоновая часть: значок на панели открывает окно плеера (или показывает уже открытое).
/* global chrome, browser */
const ext = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
const PLAYER = ext.runtime.getURL("player.html");
const action = ext.action || ext.browserAction;

async function openPlayer() {
  const tabs = await ext.tabs.query({});
  const t = tabs.find(x => (x.url || "").startsWith(PLAYER));
  if (t) {
    await ext.windows.update(t.windowId, { focused: true, state: "normal" }).catch(() => { });
    await ext.tabs.update(t.id, { active: true }).catch(() => { });
    return;
  }
  const s = await ext.storage.local.get("winBounds");
  const b = s.winBounds || {};
  const opt = { url: PLAYER, type: "popup", width: b.width || 470, height: b.height || 1000 };
  if (b.left != null && b.top != null) { opt.left = b.left; opt.top = b.top; }
  try { await ext.windows.create(opt); } catch (e) { await ext.windows.create({ url: PLAYER, type: "popup", width: 470, height: 1000 }); }
}

action.onClicked.addListener(() => { openPlayer(); });
// кнопка «Открыть Qwidamp» на странице настроек расширения
ext.runtime.onMessage.addListener(m => { if (m && m.qwOpenPlayer) openPlayer(); });
ext.runtime.onInstalled.addListener(d => { if (d.reason === "install") openPlayer(); });
