// Orb Agent (host) — captura a tela e transmite por WebRTC; recebe controle de
// mouse/teclado. Sinalização por CÓDIGO via Supabase Realtime (canal orb-<code>).
const { ipcRenderer } = require("electron");
const { createClient } = require("@supabase/supabase-js");

const ICE = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const statusEl = document.getElementById("status");
const codeEl = document.getElementById("code");
const copyBtn = document.getElementById("copy");
const setStatus = (t) => { if (statusEl) statusEl.textContent = t; };
const fmt = (c) => String(c || "").replace(/(\d{3})(?=\d)/g, "$1 ").trim();

let supabase = null, cfg = null, channel = null, pc = null, stream = null;
let videoSender = null, audioSender = null;
let screens = [], currentSourceId = null, currentQuality = "alta";

// ---- Qualidade turbinada (melhor que a base): resoluções e bitrates maiores ----
const QUALITY = {
  ultra: { maxWidth: 3840, maxHeight: 2160, maxFrameRate: 30, bitrate: 25_000_000 }, // 4K nítido (LAN)
  alta:  { maxWidth: 2560, maxHeight: 1440, maxFrameRate: 30, bitrate: 12_000_000 },
  media: { maxWidth: 1600, maxHeight: 900,  maxFrameRate: 30, bitrate: 6_000_000 },
  baixa: { maxWidth: 1280, maxHeight: 720,  maxFrameRate: 24, bitrate: 3_000_000 },
  leve:  { maxWidth: 854,  maxHeight: 480,  maxFrameRate: 15, bitrate: 1_200_000 },
  game:  { maxWidth: 1920, maxHeight: 1080, maxFrameRate: 60, bitrate: 18_000_000 }, // fluido p/ jogar
};

ipcRenderer.on("config", async (_e, config) => {
  cfg = config;
  if (codeEl) codeEl.textContent = fmt(cfg.accessCode);
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) { setStatus("Configuração ausente (config.json)."); return; }
  supabase = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: false } });
  join();
  setStatus("Online — pronto. Informe o código ao operador.");
});
copyBtn?.addEventListener("click", () => { ipcRenderer.send("copy-code", cfg?.accessCode); copyBtn.textContent = "Copiado!"; setTimeout(() => (copyBtn.textContent = "Copiar código"), 1500); });

function join() {
  channel = supabase.channel(`orb-${cfg.accessCode}`, { config: { broadcast: { self: false } } });
  channel.on("broadcast", { event: "signal" }, ({ payload }) => onSignal(payload)).subscribe();
}
function send(payload) { channel?.send({ type: "broadcast", event: "signal", payload }); }

async function onSignal(msg) {
  if (!msg || msg.to !== "agent") return;
  if (msg.type === "connect") await startStreaming();
  else if (msg.type === "select-screen") await switchScreen(msg.sourceId);
  else if (msg.type === "set-quality") await setQuality(msg.level);
  else if (msg.type === "answer") { try { await pc?.setRemoteDescription(msg.sdp); } catch {} }
  else if (msg.type === "ice" && msg.candidate) { try { await pc?.addIceCandidate(msg.candidate); } catch {} }
  else if (msg.type === "stop") cleanup();
}

async function captureScreen(sourceId) {
  const q = QUALITY[currentQuality] || QUALITY.alta;
  const video = { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId, maxWidth: q.maxWidth, maxHeight: q.maxHeight, maxFrameRate: q.maxFrameRate } };
  let ms;
  try { ms = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "desktop" } }, video }); }
  catch { ms = await navigator.mediaDevices.getUserMedia({ audio: false, video }); }
  // Nitidez de texto no trabalho; movimento no jogo.
  try { const vt = ms.getVideoTracks()[0]; if (vt) vt.contentHint = currentQuality === "game" ? "motion" : "text"; } catch {}
  return ms;
}

async function tuneVideoSender() {
  if (!videoSender) return;
  const q = QUALITY[currentQuality] || QUALITY.alta;
  const game = currentQuality === "game";
  try {
    const p = videoSender.getParameters();
    p.degradationPreference = game ? "maintain-framerate" : "maintain-resolution";
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = q.bitrate;
    p.encodings[0].maxFramerate = q.maxFrameRate;
    await videoSender.setParameters(p);
  } catch {}
}

// Prefere codecs melhores (H264 p/ decodificação por hardware → menos lag; VP9 fallback).
function preferCodecs(pc) {
  try {
    const tr = pc.getTransceivers().find((t) => t.sender && t.sender.track && t.sender.track.kind === "video");
    if (!tr || !RTCRtpSender.getCapabilities) return;
    const caps = RTCRtpSender.getCapabilities("video");
    if (!caps) return;
    const order = ["video/H264", "video/VP9", "video/VP8", "video/AV1"];
    const sorted = [...caps.codecs].sort((a, b) => order.indexOf(a.mimeType) - order.indexOf(b.mimeType));
    if (tr.setCodecPreferences) tr.setCodecPreferences(sorted);
  } catch {}
}

async function setQuality(level) {
  if (!QUALITY[level] || !videoSender || !currentSourceId) return;
  currentQuality = level;
  const old = stream;
  try {
    const ns = await captureScreen(currentSourceId);
    await videoSender.replaceTrack(ns.getVideoTracks()[0]);
    const na = ns.getAudioTracks()[0] || null;
    if (audioSender && na) { try { await audioSender.replaceTrack(na); } catch {} }
    else if (!audioSender && na && pc) { try { audioSender = pc.addTrack(na, ns); } catch {} }
    try { old?.getTracks().forEach((t) => t.stop()); } catch {}
    stream = ns;
    await tuneVideoSender();
    setStatus("Qualidade: " + level);
  } catch (e) { setStatus("Falha ao mudar qualidade: " + e.message); }
}

async function startStreaming() {
  cleanup();
  currentQuality = "alta";
  setStatus("Operador conectando… iniciando captura.");
  screens = await ipcRenderer.invoke("get-sources");
  const src = screens[0];
  if (!src) { setStatus("Nenhuma tela encontrada."); return; }
  ipcRenderer.send("set-display", src.display_id);
  currentSourceId = src.id;
  stream = await captureScreen(src.id);

  pc = new RTCPeerConnection({ iceServers: ICE });
  stream.getTracks().forEach((t) => { const s = pc.addTrack(t, stream); if (t.kind === "video") videoSender = s; if (t.kind === "audio") audioSender = s; });
  preferCodecs(pc);
  await tuneVideoSender();

  const control = pc.createDataChannel("control");
  control.onmessage = (ev) => { try { ipcRenderer.send("input", JSON.parse(ev.data)); } catch {} };

  const files = pc.createDataChannel("files");
  files.binaryType = "arraybuffer";
  files.onmessage = (ev) => handleFileOp(files, ev.data);

  pc.onicecandidate = (e) => { if (e.candidate) send({ to: "operator", type: "ice", candidate: e.candidate }); };
  pc.onconnectionstatechange = () => { setStatus("Conexão: " + pc.connectionState); if (["disconnected", "failed", "closed"].includes(pc.connectionState)) cleanup(); };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ to: "operator", type: "offer", sdp: offer });
  send({ to: "operator", type: "screens", list: screens.map((s, i) => ({ id: s.id, name: s.name || `Monitor ${i + 1}` })) });
  setStatus("Transmitindo a tela…");
}

async function switchScreen(sourceId) {
  const src = screens.find((s) => s.id === sourceId);
  if (!src || !videoSender) return;
  try {
    const ns = await captureScreen(src.id);
    await videoSender.replaceTrack(ns.getVideoTracks()[0]);
    try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
    stream = ns; currentSourceId = src.id;
    ipcRenderer.send("set-display", src.display_id);
    setStatus("Monitor trocado.");
  } catch (e) { setStatus("Falha ao trocar monitor: " + e.message); }
}

// Transferência de arquivos (operador <-> máquina) pelo data channel.
function sendChunked(ch, meta, base64) {
  const CHUNK = 12000;
  ch.send(JSON.stringify({ ...meta, kind: "begin", total: base64.length }));
  for (let i = 0; i < base64.length; i += CHUNK) ch.send(JSON.stringify({ id: meta.id, kind: "chunk", data: base64.slice(i, i + CHUNK) }));
  ch.send(JSON.stringify({ id: meta.id, kind: "end" }));
}
const incoming = new Map();
async function handleFileOp(ch, raw) {
  let m; try { m = JSON.parse(raw); } catch { return; }
  try {
    if (m.op === "list") { const res = await ipcRenderer.invoke("fs-list", m.dir); ch.send(JSON.stringify({ op: "list-result", id: m.id, ...res })); }
    else if (m.op === "get") { const { name, base64 } = await ipcRenderer.invoke("fs-read", m.path); sendChunked(ch, { op: "get-result", id: m.id, name }, base64); }
    else if (m.op === "put-begin") incoming.set(m.id, { dir: m.dir, name: m.name, buf: "" });
    else if (m.op === "put-chunk") { const it = incoming.get(m.id); if (it) it.buf += m.data; }
    else if (m.op === "put-end") { const it = incoming.get(m.id); if (it) { const saved = await ipcRenderer.invoke("fs-write", { dir: it.dir, name: it.name, base64: it.buf }); incoming.delete(m.id); ch.send(JSON.stringify({ op: "put-done", id: m.id, path: saved.path })); } }
    else if (m.op === "mkdir") { const res = await ipcRenderer.invoke("fs-mkdir", { dir: m.dir, name: m.name }); ch.send(JSON.stringify({ op: "mkdir-done", id: m.id, path: res.path })); }
    else if (m.op === "rename") { const res = await ipcRenderer.invoke("fs-rename", { fromPath: m.path, toName: m.name }); ch.send(JSON.stringify({ op: "rename-done", id: m.id, path: res.path })); }
    else if (m.op === "delete") { await ipcRenderer.invoke("fs-delete", m.path); ch.send(JSON.stringify({ op: "delete-done", id: m.id })); }
  } catch (e) { ch.send(JSON.stringify({ op: "error", id: m.id, message: e.message })); }
}

function cleanup() {
  try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
  try { pc?.close(); } catch {}
  pc = null; stream = null; videoSender = null; audioSender = null;
  setStatus("Online — pronto. Informe o código ao operador.");
}
