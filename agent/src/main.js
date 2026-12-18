// Orb — Agente de Acesso Remoto (processo principal do Electron).
// Baseado no agente do Workspace: captura a tela, injeta mouse/teclado (nut.js),
// sobe junto com o sistema e fica na bandeja. Sinalização por CÓDIGO via Supabase
// Realtime (o operador conecta só com o código que aparece aqui).
const { app, BrowserWindow, desktopCapturer, ipcMain, screen, Tray, Menu, nativeImage, clipboard, shell, dialog } = require("electron");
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

let win = null, tray = null, hostWin = null, uiWin = null, promptOpen = false, localApproval = false, qrWin = null, approvalGeneration = 0;
const SITE = "https://orb.uwy.app";
app.isQuitting = false;

const TRAY_ICON_PNG = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAHZElEQVR42qWXbYxcZRXHf+d57p07Mzu7s9ttt7DdtrSsfQMDpSk2ISkYCMVAQBGTRkRAIsakQYNEQCIx0egHoyR84AtRNOAHi4ZEAqIGiEYKLaUUkb5sS5eybXct29152Xm7L8/xw8y263aGFnySO5OZ+9z7P8//nPM/5whnL2l96+wfPeuGFsiMUXVOOI8lxqjmnJQuOVbkWZI5twzg2oGdtSH/mWXXidOtiK7DMdxhf6elCCgyLqIHUX2+EBz/PfsIAQtnjJL54JmlSweDwP1KxN6AAKqo8qmWAIiAgKrbJ0ly7/SR8dfmGmHngvesGLrS93lFxK5X5xxOE/6/pag6nDoxsljFfD3o655oTJd3t7BVWuCaXb58ccpP3hGRAU00RvA+3s/SPF0rWlTdmagRaZH3P9QlgBEjksTx9aXR8b8B1rSY0pSNfyvGfDy4CGINAHG1QVisEBYrRDM1NFHEGqy1qHNEUYSIYIyZfdq2bFJj7TPdawb7AWcBzV+85BpjzY/VadIJXKzBhTFRqYoNfPrWLGfBpSvoWTlIdqCPRrFCVJihUq2Qzmbo711AsVQijmL8lD/LhqAkYk23RMzUp0t/F4Dei5f8Wqy9S2PX1gCxhrAwQ3awn9V3bGHZDZvoXjqAzQaA4qKE+n8KvP/yTrrePMGD3/0eSy5Ywttv7+GRhx/m+LFjZDIZnHMADhFB3cFCkL9M2LDB7y1MvCbGbtTmDjMfvDFdZuWtm9n46N3kBgeIwzoYwXitGE6UMIm5INXDvawnAKrU6aeLHfveZOstt+FcgjEGVVVERJ2Wic1ltlukz3jmUYTs/NScBV9z5w1sfvx+xBOci/GCgPLRCSb3HqY8OkFSrSOLurnKDrIiDpihgQFKSZWViy9m5+7XGTlwgCCTQVUFUDESqNGXPDFG56reGXBLWCiz8kubuern26gXSwT5HJPvHGLvL7czuWeE+qkiAEEui7/qQobvu48t13+VcjyFegZrLAmOaqWCGNMuqJ3pFO2uEZId7Gfjj+4mqtUI8jmOPPcPXrrth3z45zeIqnX8XBY/l8WpUtw1wuPbfsC/jrzHBd4CbKQsND388fnt7Hp9J7lcDpecLSumU8RHlTqr79hC7sIBEGFy7yF2fP8JXBiT7s8jRlDnmpcq2QV5KmGdr335K/zuL88x7jV4wR3hBTuGJ6ajnrS9o1FMKp9l2Rc2EUd1vHSKvY9tJyxW8LJpXBSf5bQkjgmCNB9NnOTBhx7giemd/DU6zNJrN9C/djlRtd4Ur3MZIMaQNCLyw0Pklg4AQnH0BJN7Rkjlsri4szq7JCGTz8HJGaZ27CeXyuKlUiy8YjVJGEGbODDtKohLEtILe/GyKYxnKX8wQf1UEfEM56pMCkSNkKn9R1FpynXXYD/q9PxdwKyO6+kfn6IMzXnG6SeLATFCXK3j4gR1jvSiXvyuTMdTzAcWa5qnppnh4Uz1TOE6lwHqFC9IURwZozo+hSYJC9ZeRO/a5USVOjKrfh3SV6OYdF83F159OS4MSaKIj94awaZsWyZN2xP4HrXJIhOvvYtNBYCw7p4bmy9wrpOoYDxLo1hheOu15IYWgRgKB48x9d4oXjpAE3eeaahgfY/9T71IXKsT1eqsvOVqPrvtVuqnSiRhhFiDeBbjWaRVgmsnpxi6bgNXPHQ70UwVz09z4KkXCUsVxG9f4W3Q05MRyzZEuk7ngSo2SFE+OoFJ+Vz0+U1Up6dYdv2V5IYWMfnOYRqnSkTlGnG1gYti/K40a++5iat+sY0kjMj05Bl7dRdv/eRpUrkM6tx8xkThaekeHOy3aTmEMX2toi1zaU1qDTb97Fusu+MmqqVp/FyGsFBhYse7TO8/iip0DfYzuPlycksXEZWrBD15Tu7Zx8t3/pSwXMWkvPmZoIhIIu5GGRoaysykdDfGrGv2VXPcIgLOEddDNj56F+u+eTOIkjQibOAjLYlVtOkWETw/zdgru/jndx6nUSjjZdNtfQ9SE9XPtRqSoT+IMbeqcwnMa0ha6ROWKiy5Zj2XfvuLDFy5Bi+bRuaQlYQRhYNjHPjNixze/mqzPQv8duAOEaNOx7pDVjcNWDF0u/jmmVZHZDsVqLBURayhb/UyFl2xqpnrClG5ykd7Rph6b5SwVCGVz7VrSmfJj8UznsbuycKRY/c2u+LhYb/X1f4t1gxrsxXvaASqxLUGSSM6LUwigkl5eJkAsaYD5aeV2iGQxO6S8gcnDsrskNA9vGSTh9mhZ8w252rJRaSp1toaYJw7x4xALL7xXZjcXxw9/hhgbetxG06Vx4K+7hPGmJubkkY8Nx/OOodqkwGnTeFoXy+09ZkgGPGM1dg9WRw9/sjswe2cjbYxXd6d6ut5Q4RrxZp8c6hquvNTTkaCiIg1BjRRdQ8U3z/+yOwwxDxft4woHbK9macNZkaQhSqkjUgaaXF+npeICFAHPgTdLirfKLx/7E9zwLXTtDt3erW9ay8aMlGyKv4k03GCehZRpyfSteTI+Ph4tc27Afgv3Kp68+0gc+kAAAAASUVORK5CYII=";
function trayIcon() { try { const i = nativeImage.createFromDataURL("data:image/png;base64," + TRAY_ICON_PNG); return i.isEmpty() ? nativeImage.createEmpty() : i; } catch { return nativeImage.createEmpty(); } }

function createWindow(payload, visible) {
  // Janela OCULTA = host (ser controlado): captura a tela e injeta mouse/teclado.
  hostWin = new BrowserWindow({
    show: false, width: 460, height: 300,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  hostWin.loadFile(path.join(__dirname, "index.html"));
  hostWin.webContents.on("did-finish-load", () => { if (hostWin && !hostWin.isDestroyed()) hostWin.webContents.send("config", payload); });
  hostWin.on("closed", () => { hostWin = null; localApproval = false; });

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

function endSupport() {
  approvalGeneration++;
  localApproval = false;
  if (hostWin && !hostWin.isDestroyed()) hostWin.webContents.send("end-support");
}
ipcMain.handle("approve-support", async (event) => {
  if (event.sender !== hostWin?.webContents || promptOpen) return false;
  promptOpen = true;
  const generation = approvalGeneration;
  try {
    const options = {
      type: "warning", buttons: ["Recusar", "Permitir nesta sessão"], defaultId: 0, cancelId: 0,
      title: "Orb • Solicitação de suporte",
      message: "Você está esperando suporte remoto?",
      detail: "Permitir compartilha sua tela e áudio do computador e autoriza controle e acesso a arquivos nesta sessão. Se não estiver esperando atendimento, recuse. Use Encerrar suporte na bandeja para interromper.",
      noLink: true,
    };
    const result = uiWin && uiWin.isVisible() ? await dialog.showMessageBox(uiWin, options) : await dialog.showMessageBox(options);
    return (localApproval = generation === approvalGeneration && result.response === 1);
  } finally { promptOpen = false; }
});
ipcMain.on("support-ended", (event) => {
  if (event.sender === hostWin?.webContents) { localApproval = false; approvalGeneration++; }
});
async function showLocalQR(code) {
  const url = SITE + "/?code=" + encodeURIComponent(code);
  const png = await require("qrcode").toDataURL(url, {width:280,margin:2});
  if (qrWin && !qrWin.isDestroyed()) { qrWin.focus(); return; }
  qrWin = new BrowserWindow({
    width: 400, height: 490, title: "Orb • QR de suporte",
    webPreferences: {nodeIntegration:false,contextIsolation:true,sandbox:true},
  });
  qrWin.webContents.setWindowOpenHandler(() => ({action:"deny"}));
  qrWin.webContents.on("will-navigate", (e) => e.preventDefault());
  qrWin.on("closed", () => { qrWin = null; });
  const body = '<meta charset="utf-8"><style>body{text-align:center;background:#171920;color:#fff;font:16px sans-serif} a{color:#b7d5ff}</style><h2>QR de suporte</h2><p>Compartilhe somente com quem vai prestar suporte.</p><img alt="Código QR de suporte" src="' + png + '"><p><a href="' + png + '" download="orb-suporte.png">Salvar QR em PNG</a></p>';
  await qrWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(body));
}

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
  if (_e.sender !== hostWin?.webContents || !localApproval) return;
  try {
    const { mouse, keyboard, Point, Button, Key } = await ensureNut();
    if (!localApproval) return;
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
function registerSupportFileHandler(name, handler) {
  ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== hostWin?.webContents || !localApproval) throw new Error("Sessão encerrada ou não autorizada");
    return handler(event, ...args);
  });
}
registerSupportFileHandler("fs-home", () => safeHome());
registerSupportFileHandler("fs-list", (_e, dir) => {
  const d = dir && fs.existsSync(dir) ? dir : safeHome();
  const items = fs.readdirSync(d, { withFileTypes: true }).map((e) => { let size = 0; try { if (e.isFile()) size = fs.statSync(path.join(d, e.name)).size; } catch {} return { name: e.name, dir: e.isDirectory(), size }; });
  return { dir: d, parent: path.dirname(d), items: items.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)) };
});
registerSupportFileHandler("fs-read", (_e, filePath) => ({ name: path.basename(filePath), base64: fs.readFileSync(filePath).toString("base64") }));
registerSupportFileHandler("fs-write", (_e, { dir, name, base64 }) => { const p = path.join(dir || safeHome(), name); fs.writeFileSync(p, Buffer.from(base64, "base64")); return { path: p }; });
registerSupportFileHandler("fs-mkdir", (_e, { dir, name }) => { const p = path.join(dir || safeHome(), name); fs.mkdirSync(p, { recursive: true }); return { path: p }; });
registerSupportFileHandler("fs-rename", (_e, { fromPath, toName }) => { const p = path.join(path.dirname(fromPath), toName); fs.renameSync(fromPath, p); return { path: p }; });
registerSupportFileHandler("fs-delete", (_e, target) => { fs.rmSync(target, { recursive: true, force: true }); return { ok: true }; });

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

// Startup is a user choice, not a side effect of opening Orb.
function loginItemMenu() {
  if (process.platform !== "win32" && process.platform !== "darwin") return [];
  return [{
    label: "Abrir Orb ao entrar no sistema",
    type: "checkbox",
    checked: app.getLoginItemSettings().openAtLogin,
    click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
  }];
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
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip("Orb — Acesso Remoto");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Abrir Orb", click: () => showWindow() },
      { label: "Copiar código de suporte", click: () => clipboard.writeText(payload.accessCode) },
      { label: "Mostrar / salvar QR", click: () => showLocalQR(payload.accessCode).catch(() => dialog.showErrorBox("Orb", "Não foi possível gerar o QR. Use Copiar código de suporte.")) },
      { label: "Encerrar suporte", click: endSupport },
      ...loginItemMenu(),
      { type: "separator" },
      { label: "Sair", click: () => { app.isQuitting = true; app.quit(); } },
    ]));
    tray.on("click", () => showWindow());
  } catch {}
});
app.on("window-all-closed", (e) => { /* não encerra: fica na bandeja */ });
