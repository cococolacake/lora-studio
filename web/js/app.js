// App shell: rail navigation, side panel, header banner, routing, background polling.
import { api } from "./api.js";
import { h, clear, toast, toastError, store, btn } from "./dom.js";
import { icon, logo } from "./icons.js";
import { applyTheme, paintBanner, setTrainingLook, cssIsLightOnly } from "./theme.js";
import { themeMenu, installThemeKeys } from "./themeswap.js";
import { setNative } from "./components.js";
import { setMedia } from "./media.js";
import { updateNow } from "./selfupdate.js";

import home from "./pages/home.js";
import train from "./pages/train.js";
import queue from "./pages/queue.js";
import runs from "./pages/runs.js";
import dataset from "./pages/dataset.js";
import sdscripts from "./pages/sdscripts.js";
import swarmPage from "./pages/swarm.js";
import settingsPage from "./pages/settings.js";

const PAGES = [home, train, queue, runs, dataset, swarmPage, sdscripts];
const ALL = [...PAGES, settingsPage];

const $rail = document.getElementById("rail");
const $side = document.getElementById("side");
const $main = document.getElementById("main");

const ctx = {
  boot: null,          // settings, sd status, scripts...
  state: null,         // trainer state (polled)
  draft: store.get("draft", null),   // the Train form, shared with the Dataset page
  page: null,
  params: {},
  _stateFns: [],
  _cleanup: [],
  _pending: null,     // the page being built off-screen, see go()

  go(id, params = {}) {
    const page = ALL.find((p) => p.id === id) || home;
    ctx._stateFns = [];
    ctx._cleanup.forEach((f) => { try { f(); } catch { /* ignore */ } });
    ctx._cleanup = [];
    ctx.page = page;
    ctx.params = params;
    store.set("page", id);
    renderRail();
    // Build the new page out of sight and swap it in once it has loaded (or after a moment, for slow pages),
    // so switching pages never shows an empty screen in between. The side panel swaps at the same time.
    const inner = h("div.main-inner.page");
    const pending = { side: null };
    ctx._pending = pending;
    let shown = false;
    const show = () => {
      if (shown || ctx._pending !== pending) return;
      shown = true;
      ctx._pending = null;
      clear($side, pending.side || []);
      clear($main, inner);
      simpleNote();
      $main.scrollTop = 0;
    };
    const timer = setTimeout(show, 180);
    const done = () => { clearTimeout(timer); show(); };
    try {
      const out = page.mount(ctx, params, inner);
      if (out instanceof Promise) out.catch(toastError).finally(done);
      else done();
    } catch (e) { done(); toastError(e); console.error(e); }
  },

  /** Draw the header banner at the top of a page. */
  header({ title, subtitle = "", icon: ic = "sparkle", actions = [] }) {
    const banner = h("header.banner", h("div.art"),
      h("div.sticker", h("div.chip-icon", icon(ic)), h("div", h("h1", title), subtitle ? h("p", subtitle) : null)),
      actions.length ? h("div.banner-actions", actions) : null);
    paintBanner(banner);
    return banner;
  },

  side(...kids) {
    if (ctx._pending) ctx._pending.side = kids;      // the page is still loading: show it with the page
    else clear($side, kids);
  },

  onState(fn) { ctx._stateFns.push(fn); if (ctx.state) fn(ctx.state); },
  onLeave(fn) { ctx._cleanup.push(fn); },

  saveDraft(d) { ctx.draft = d; store.set("draft", d); },

  async refreshBoot() {
    ctx.boot = await api.bootstrap();
    document.documentElement.dataset.platform = ctx.boot.platform || "windows";
    setNative(ctx.boot.native);
    setMedia(ctx.boot.media);
    applyTheme(ctx.boot.settings.theme);
    syncTitlebar();
    return ctx.boot;
  },

  async saveSettings(patch) {
    const s = await api.save_settings(patch);
    ctx.boot.settings = s;
    if (patch.theme) { applyTheme(s.theme); syncTitlebar(); }
    return s;
  },
};
window.ctx = ctx; // handy in the dev tools console
window.addEventListener("cssthemechange", () => { syncTitlebar(); renderRail(); });   // a light-only theme has no Dark to switch to
// A file dropped outside a drop zone must not make the window open that file instead of the app.
for (const ev of ["dragover", "drop"]) window.addEventListener(ev, (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); });

// In the app window on Windows, tint the title bar to match the theme's background.
function syncTitlebar() {
  if (!ctx.boot?.native) return;
  const cs = getComputedStyle(document.documentElement);
  const bg = cs.getPropertyValue("--bg").trim(), text = cs.getPropertyValue("--text").trim();
  api.set_titlebar(bg, text, document.documentElement.dataset.base === "dark").catch(() => { /* not Windows */ });
}

function renderRail() {
  const running = ctx.state?.current;
  const item = (p) => {
    const b = h("button.rail-btn", { onclick: () => ctx.go(p.id), class: ctx.page?.id === p.id ? "active" : "", "aria-label": p.label },
      icon(p.icon), h("span.lbl", p.short || p.label), h("span.tip", p.label));
    if (p.id === "queue" && running) b.append(h("span.badge-dot"));
    return b;
  };
  const base = ctx.boot?.settings?.theme?.base || "light";
  clear($rail,
    h("div.logo", { title: "LoRA Studio" }, logo()),
    h("div.rail-div"),
    h("div.nav", PAGES.map(item)),
    h("div.rail-div"),
    h("div.bottom",
      ctx.update?.newer ? h("button.rail-btn.update-btn", { onclick: showUpdate, "aria-label": `Update to ${ctx.update.latest.tag}` },
        icon("download"), h("span.badge-dot"), h("span.lbl", "Update"), h("span.tip", `Update available: ${ctx.update.latest.tag}`)) : null,
      ctx.boot?.css_themes?.length ? h("button.rail-btn", { onclick: (e) => themeMenu(ctx, e.currentTarget), "aria-label": "CSS themes", "aria-haspopup": "menu" },
        icon("palette"), h("span.lbl", "Themes"), h("span.tip", `CSS themes (${/Mac/.test(navigator.platform) ? "⌘" : "Ctrl+"}. for the next one)`)) : null,
      // a theme with only one look has nothing to switch to, so the button goes
      cssIsLightOnly() ? null : h("button.rail-btn", {
        "aria-label": base === "dark" ? "Light mode" : "Dark mode",
        onclick: async () => {
          const t = { ...ctx.boot.settings.theme, base: base === "dark" ? "light" : "dark" };
          await ctx.saveSettings({ theme: t });
          renderRail();
        },
      }, icon(base === "dark" ? "sun" : "moon"), h("span.lbl", base === "dark" ? "Light" : "Dark"), h("span.tip", base === "dark" ? "Light mode" : "Dark mode")),
      item(settingsPage)));
}

// Glass themes switch to a solid look while a training runs, so the training
// gets the whole GPU. A short note at the top says why, with a way to keep the glass.
let keepGlass = false;
function simpleNote() {
  const training = !!ctx.state?.current && !keepGlass;
  const on = setTrainingLook(training);
  const note = $main.querySelector(":scope > .simple-note");
  if (!on) { note?.remove(); return; }
  if (note) return;
  $main.prepend(h("div.simple-note", { role: "status" }, icon("cpu"),
    h("span.grow", h("b", "Simple look while training. "),
      h("span.muted", "Glass effects are paused while training.")),
    btn("Keep glass on", { size: "sm", kind: "ghost", onclick: () => { keepGlass = true; simpleNote(); } })));
}

// "When the queue is done" countdown: a bar on every page with a Cancel button.
let $power = null;
function powerBar(pw) {
  if (!pw?.pending) { $power?.remove(); $power = null; return; }
  const verb = pw.pending === "sleep" ? "go to sleep" : "shut down";
  const text = `The queue is finished. Your PC will ${verb} in ${pw.seconds_left ?? 60} s.`;
  if (!$power) {
    $power = h("div.power-bar", { role: "alert" }, icon("power"), h("span.grow", text),
      h("button.btn.primary", { type: "button", onclick: () => api.power_cancel().then(() => { $power?.remove(); $power = null; toast("Cancelled", "Your PC stays on.", "good", "check"); }).catch(toastError) }, "Cancel"));
    document.body.append($power);
  } else {
    $power.querySelector(".grow").textContent = text;
  }
}

// A newer LoRA Studio on GitHub? Shown as a small download button in the rail.
async function checkUpdate() {
  try {
    ctx.update = await api.app_update();
    renderRail();
    const tag = ctx.update?.newer && ctx.update.latest.tag;
    if (tag && store.get("updateToast") !== tag) {
      store.set("updateToast", tag);
      if (ctx.update.latest.channel === "main") toast("New changes on main", ctx.update.latest.name, "good", "download", 9000);
      else toast("A new LoRA Studio is out", `${tag} is ready to download.`, "good", "download", 9000);
    }
  } catch { /* offline: no notice */ }
}

async function showUpdate() {
  if (ctx.update?.latest) updateNow(ctx, ctx.update.latest);
}

let lastEventT = Date.now() / 1000;
async function poll() {
  try {
    const st = await api.state();
    const wasRunning = !!ctx.state?.current;
    ctx.state = st;
    powerBar(st.power);
    simpleNote();
    if (wasRunning !== !!st.current) renderRail();
    for (const ev of st.events || []) {
      if (ev.t <= lastEventT) continue;
      lastEventT = ev.t;
      const map = {
        done: ["Training finished", "good", "circleCheck"],
        failed: ["Training failed", "bad", "circleX"],
        stopped: ["Training stopped", "", "stop"],
      };
      const [title, kind, ic] = map[ev.type] || ["Training update", "", "bell"];
      toast(title, ev.name, kind, ic, 12000, { action: { label: "View run", onclick: () => ctx.go("runs", { run: ev.run }) } });
    }
    ctx._stateFns.forEach((fn) => { try { fn(st); } catch (e) { console.error(e); } });
  } catch (e) { console.warn("poll failed", e); }
  setTimeout(poll, ctx.state?.current ? 1000 : 2000);
}

async function start() {
  try {
    await ctx.refreshBoot();
  } catch (e) {
    clear($main, h("div.main-inner", h("div.card", h("h3", "Couldn't reach the backend"), h("p.muted", String(e)))));
    return;
  }
  ctx.state = await api.state().catch(() => null);
  installThemeKeys(ctx);
  const first = !ctx.boot.sd.configured || !ctx.boot.sd.valid ? "sdscripts" : (store.get("page") || "home");
  ctx.go(first);
  poll();
  setTimeout(checkUpdate, 4000);   // after the app has settled; quietly does nothing offline
}

start();
