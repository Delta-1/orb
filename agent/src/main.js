// Orb — Agente de Acesso Remoto (processo principal do Electron).
// Baseado no agente do Workspace: captura a tela, injeta mouse/teclado (nut.js),
// sobe junto com o sistema e fica na bandeja. Sinalização por CÓDIGO via Supabase
// Realtime (o operador conecta só com o código que aparece aqui).
const { app, BrowserWindow, desktopCapturer, ipcMain, screen, Tray, Menu, nativeImage, clipboard, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

// Linux/Wayland: habilita captura via PipeWire (no X11 já funciona).
if (process.platform === "linux") app.commandLine.appendSwitch("enable-features", "WebRTCPipeWireCapturer");

// Código de suporte estável (hostname + MAC) — mesmo PC, mesmo código de 9 dígitos.
function machineCode() {
  let mac = "";
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (!ni.internal && ni.mac && ni.mac !== "00:00:00:00:00:00") { mac = ni.mac; break; }
    }
    if (mac) break;
  }
  const hash = crypto.createHash("sha256").update(`${os.hostname()}|${mac}|orb-remote`).digest();
  return String(hash.readUInt32BE(0) % 1000000000).padStart(9, "0");
}

function loadBundledConfig() {
  const candidates = [
    path.join(process.resourcesPath || ".", "config.json"),
    path.join(__dirname, "..", "config.json"),
    path.join(path.dirname(process.execPath), "config.json"),
  ];
  for (const p of candidates) { try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8")); } catch {} }
  return {};
}

let win = null, tray = null, hostWin = null, uiWin = null;
const SITE = "https://orb.uwy.app";
app.isQuitting = false;

const TRAY_ICON_PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAP0lEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKAAA67QAEwJ0F0kAAAAASUVORK5CYII=";
function trayIcon() { try { const i = nativeImage.createFromDataURL("data:image/png;base64," + TRAY_ICON_PNG); return i.isEmpty() ? nativeImage.createEmpty() : i; } catch { return nativeImage.createEmpty(); } }

function createWindow(payload, visible) {
  // Janela OCULTA = host (ser controlado): captura a tela e injeta mouse/teclado.
  hostWin = new BrowserWindow({
    show: false, width: 460, height: 300,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  hostWin.loadFile(path.join(__dirname, "index.html"));
  hostWin.webContents.on("did-finish-load", () => { if (hostWin && !hostWin.isDestroyed()) hostWin.webContents.send("config", payload); });
  hostWin.on("closed", () => { hostWin = null; });

  // Janela VISIVEL = a MESMA tela do site (orb.uwy.app): operar outras maquinas
  // + painel do proprio codigo/QR (quando ?app=1). Assim o app == site, dois sentidos.
  const url = SITE + "/?app=1&mycode=" + encodeURIComponent(payload.accessCode);
  uiWin = win = new BrowserWindow({
    width: 1180, height: 760, show: visible, title: "Orb — Acesso Remoto",
    backgroundColor: "#04120a",
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  uiWin.setMenuBarVisibility(false);
  uiWin.loadURL(url);
  uiWin.on("close", (e) => { if (!app.isQuitting) { e.preventDefault(); if (uiWin && !uiWin.isDestroyed()) uiWin.hide(); } });
  uiWin.on("closed", () => { uiWin = null; win = null; });
}
function showWindow() { if (uiWin && !uiWin.isDestroyed()) { uiWin.show(); uiWin.focus(); } }

// ---- Captura de tela ----
let activeDisplayId = null;
function activeDisplay() {
  const all = screen.getAllDisplays();
  return all.find((d) => String(d.id) === String(activeDisplayId)) || screen.getPrimaryDisplay();
}
ipcMain.on("set-display", (_e, id) => { activeDisplayId = id; });
ipcMain.handle("get-sources", async () => {
  const s = await desktopCapturer.getSources({ types: ["screen"] });
  return s.map((x) => ({ id: x.id, name: x.name, display_id: x.display_id }));
});

// ---- Injeção de mouse/teclado (nut.js) — mesma técnica do Workspace ----
let _nut = null;
async function ensureNut() {
  if (_nut) return _nut;
  const n = require("@nut-tree-fork/nut-js");
  n.mouse.config.autoDelayMs = 0;
  n.keyboard.config.autoDelayMs = 0;
  _nut = { mouse: n.mouse, keyboard: n.keyboard, Point: n.Point, Button: n.Button, Key: n.Key };
  return _nut;
}
function mapKey(Key, name) {
  const map = {
    Enter: Key.Enter, Backspace: Key.Backspace, Tab: Key.Tab, Escape: Key.Escape, Esc: Key.Escape,
    " ": Key.Space, Space: Key.Space, Spacebar: Key.Space,
    ArrowLeft: Key.Left, ArrowRight: Key.Right, ArrowUp: Key.Up, ArrowDown: Key.Down,
    Delete: Key.Delete, Home: Key.Home, End: Key.End,
    Control: Key.LeftControl, Ctrl: Key.LeftControl, Shift: Key.LeftShift, Alt: Key.LeftAlt, Meta: Key.LeftSuper,
  };
  if (map[name]) return map[name];
  if (typeof name === "string" && name.length === 1) {
    const c = name.toLowerCase();
    if (c >= "a" && c <= "z") return Key[name.toUpperCase()] ?? null;
    if (c >= "0" && c <= "9") return Key["Num" + c] ?? null;
  }
  return null;
}
ipcMain.on("input", async (_e, ev) => {
  try {
    const { mouse, keyboard, Point, Button, Key } = await ensureNut();
    const disp = activeDisplay();
    const b = disp.bounds;
    // nut.js usa pixels FISICOS no Windows/Linux; Electron da bounds em pontos logicos (DIP).
    // Sem aplicar o scaleFactor, com escala (125%/150%) o mouse so alcanca parte da tela.
    const sf = (process.platform === "darwin") ? 1 : (disp.scaleFactor || 1);
    const X0 = b.x * sf, Y0 = b.y * sf, W = b.width * sf, H = b.height * sf;
    const absX = (nx) => Math.round(X0 + nx * W);
    const absY = (ny) => Math.round(Y0 + ny * H);
    const glideTo = async (tx, ty) => {
      let cur; try { cur = await mouse.getPosition(); } catch { cur = { x: tx, y: ty }; }
      const dist = Math.hypot(tx - cur.x, ty - cur.y);
      const steps = Math.max(6, Math.min(30, Math.round(dist / 35)));
      for (let i = 1; i <= steps; i++) { const t = i / steps, e = 1 - Math.pow(1 - t, 3); await mouse.setPosition(new Point(Math.round(cur.x + (tx - cur.x) * e), Math.round(cur.y + (ty - cur.y) * e))); await new Promise((r) => setTimeout(r, 6)); }
      await mouse.setPosition(new Point(tx, ty));
    };
    if (ev.kind === "open-url") { const u = String(ev.url || ""); if (/^https?:\/\//i.test(u)) shell.openExternal(u); return; }
    if (ev.kind === "move") { if (ev.smooth) await glideTo(absX(ev.x), absY(ev.y)); else await mouse.setPosition(new Point(absX(ev.x), absY(ev.y))); }
    else if (ev.kind === "move-rel") { const cur = await mouse.getPosition(); const g = 2.2; let nx = cur.x + (ev.dx || 0) * g, ny = cur.y + (ev.dy || 0) * g; nx = Math.max(X0, Math.min(X0 + W - 1, nx)); ny = Math.max(Y0, Math.min(Y0 + H - 1, ny)); await mouse.setPosition(new Point(Math.round(nx), Math.round(ny))); }
    else if (ev.kind === "click") { await mouse.click(ev.button === 2 ? Button.RIGHT : Button.LEFT); }
    else if (ev.kind === "down") { if (ev.x != null && ev.y != null) await mouse.setPosition(new Point(absX(ev.x), absY(ev.y))); await mouse.pressButton(ev.button === 2 ? Button.RIGHT : Button.LEFT); }
    else if (ev.kind === "up") { await mouse.releaseButton(ev.button === 2 ? Button.RIGHT : Button.LEFT); }
    else if (ev.kind === "scroll") { const ticks = Math.max(1, Math.min(40, Math.round(Math.abs(ev.amount || 3)))); if (ev.dy < 0) await mouse.scrollUp(ticks); else await mouse.scrollDown(ticks); }
    else if (ev.kind === "type") { if (ev.text) await keyboard.type(String(ev.text)); }
    else if (ev.kind === "key") { const k = mapKey(Key, ev.key); if (k != null) { if (ev.down) await keyboard.pressKey(k); else await keyboard.releaseKey(k); } else if (ev.down && ev.text && ev.text.length === 1) await keyboard.type(ev.text); }
    else if (ev.kind === "combo") {
      const C = {
        taskmanager: [Key.LeftControl, Key.LeftShift, Key.Escape], home: [Key.LeftSuper], win: [Key.LeftSuper],
        altf4: [Key.LeftAlt, Key.F4], copy: [Key.LeftControl, Key.C], paste: [Key.LeftControl, Key.V],
        enter: [Key.Enter], tab: [Key.Tab], esc: [Key.Escape], escape: [Key.Escape], backspace: [Key.Backspace],
        selectall: [Key.LeftControl, Key.A], save: [Key.LeftControl, Key.S], run: [Key.LeftSuper, Key.R],
      }[ev.name];
      if (C) { await keyboard.pressKey(...C); await keyboard.releaseKey(...C); }
    }
  } catch (err) { console.error("input error", err); }
});

// ---- Gerenciador de arquivos remoto ----
function safeHome() { return os.homedir(); }
ipcMain.handle("fs-home", () => safeHome());
ipcMain.handle("fs-list", (_e, dir) => {
  const d = dir && fs.existsSync(dir) ? dir : safeHome();
  const items = fs.readdirSync(d, { withFileTypes: true }).map((e) => { let size = 0; try { if (e.isFile()) size = fs.statSync(path.join(d, e.name)).size; } catch {} return { name: e.name, dir: e.isDirectory(), size }; });
  return { dir: d, parent: path.dirname(d), items: items.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)) };
});
ipcMain.handle("fs-read", (_e, filePath) => ({ name: path.basename(filePath), base64: fs.readFileSync(filePath).toString("base64") }));
ipcMain.handle("fs-write", (_e, { dir, name, base64 }) => { const p = path.join(dir || safeHome(), name); fs.writeFileSync(p, Buffer.from(base64, "base64")); return { path: p }; });
ipcMain.handle("fs-mkdir", (_e, { dir, name }) => { const p = path.join(dir || safeHome(), name); fs.mkdirSync(p, { recursive: true }); return { path: p }; });
ipcMain.handle("fs-rename", (_e, { fromPath, toName }) => { const p = path.join(path.dirname(fromPath), toName); fs.renameSync(fromPath, p); return { path: p }; });
ipcMain.handle("fs-delete", (_e, target) => { fs.rmSync(target, { recursive: true, force: true }); return { ok: true }; });

ipcMain.on("copy-code", (_e, code) => { try { clipboard.writeText(String(code || "")); } catch {} });

// Controlar outra maquina: abre o console (site) como operador, ja com o codigo.
let opWin = null;
ipcMain.on("open-operator", (_e, code) => {
  const c = String(code || "").replace(/\D/g, "");
  if (c.length < 6) return;
  const url = "https://orb.uwy.app/?code=" + encodeURIComponent(c);
  if (opWin && !opWin.isDestroyed()) { opWin.loadURL(url); opWin.show(); opWin.focus(); return; }
  opWin = new BrowserWindow({
    width: 1180, height: 760, title: "Orb — Controlando " + c,
    backgroundColor: "#04120a",
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  opWin.setMenuBarVisibility(false);
  opWin.loadURL(url);
  opWin.on("closed", () => { opWin = null; });
});

// ---- Autostart (sobe junto com o sistema) ----
function enableAutoStart() {
  try {
    if (process.platform === "linux") {
      const dir = path.join(os.homedir(), ".config", "autostart");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "orb-remote.desktop"), `[Desktop Entry]\nType=Application\nName=Orb Acesso Remoto\nExec=${process.execPath}\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`);
    } else {
      app.setLoginItemSettings({ openAtLogin: true });
    }
  } catch {}
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on("second-instance", () => showWindow());

process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));

app.whenReady().then(() => {
  const cfg = loadBundledConfig();
  const payload = { ...cfg, accessCode: machineCode(), hostName: os.hostname(), osName: `${os.type()} ${os.release()}` };
  createWindow(payload, true);
  enableAutoStart();
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip("Orb — Acesso Remoto");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Abrir", click: () => showWindow() },
      { type: "separator" },
      { label: "Sair", click: () => { app.isQuitting = true; app.quit(); } },
    ]));
    tray.on("click", () => showWindow());
  } catch {}
});
app.on("window-all-closed", (e) => { /* não encerra: fica na bandeja */ });
