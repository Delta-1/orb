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
const qrEl = document.getElementById("qr");
const remoteEl = document.getElementById("remote");
const connectBtn = document.getElementById("connect");
const connStatus = document.getElementById("connStatus");
const setStatus = (t) => { if (statusEl) statusEl.textContent = t; };
const fmt = (c) => String(c || "").replace(/(\d{3})(?=\d)/g, "$1 ").trim();
const SITE = "https://orb.uwy.app";
let QR = null; try { QR = require("qrcode"); } catch (e) {}

function flashCopied() {
  if (!codeEl) return; const prev = codeEl.textContent;
  codeEl.classList.add("copied"); codeEl.textContent = "Copiado!";
  setTimeout(() => { codeEl.classList.remove("copied"); codeEl.textContent = prev; }, 1200);
}
function copyMyCode() { ipcRenderer.send("copy-code", cfg?.accessCode); flashCopied(); }
codeEl?.addEventListener("click", copyMyCode);
qrEl?.addEventListener("click", copyMyCode);

function doConnect() {
  const code = (remoteEl?.value || "").replace(/\D/g, "");
  if (code.length < 6) { if (connStatus) connStatus.textContent = "Digite um código válido."; return; }
  if (connStatus) connStatus.textContent = "Abrindo controle…";
  ipcRenderer.send("open-operator", code);
  setTimeout(() => { if (connStatus) connStatus.textContent = ""; }, 1500);
}
connectBtn?.addEventListener("click", doConnect);
remoteEl?.addEventListener("keydown", (e) => { if (e.key === "Enter") doConnect(); });

let supabase = null, cfg = null, channel = null, pc = null, stream = null;
let videoSender = null, audioSender = null;
let sessionGeneration = 0, disconnectTimer = null, qualityWork = Promise.resolve();
let streaming = false, pendingQuality = null, requestId = null, queuedIce = [];
ipcRenderer.on("end-support", () => { send({to:"operator", type:"host-ended"}); cleanup(); });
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
  const shareUrl = SITE + "/?code=" + encodeURIComponent(cfg.accessCode);
  if (qrEl && QR) {
    try { qrEl.src = await QR.toDataURL(shareUrl, { margin: 1, width: 192, color: { dark: "#0b0f16", light: "#ffffff" } }); } catch (e) {}
  }
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) { setStatus("Configuração ausente (config.json)."); return; }
  supabase = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: false } });
  join();
  setStatus("Online — pronto. Compartilhe seu código para receber suporte.");
});

function join() {
  channel = supabase.channel(`orb-${cfg.accessCode}`, { config: { broadcast: { self: false } } });
  channel.on("broadcast", { event: "signal" }, ({ payload }) => onSignal(payload)).subscribe();
}
function send(payload) {
  if (requestId) channel?.send({ type: "broadcast", event: "signal", payload: { ...payload, requestId } });
}

async function onSignal(msg) {
  if (!msg || msg.to !== "agent") return;
  if (msg.type === "connect") {
    if (typeof msg.requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(msg.requestId)) return;
    if (streaming || pc) {
      if (requestId !== msg.requestId) channel?.send({
        type:"broadcast", event:"signal", payload:{to:"operator", type:"busy", requestId:msg.requestId},
      });
      return;
    }
    requestId = msg.requestId;
    await startStreaming();
    return;
  }
  if (!requestId || msg.requestId !== requestId) return;
  const peer = pc;
  if (msg.type === "stop") cleanup();
  else if (msg.type === "select-screen") await switchScreen(msg.sourceId);
  else if (msg.type === "set-quality") await setQuality(msg.level);
  else if (msg.type === "answer" && peer) {
    try {
      await peer.setRemoteDescription(msg.sdp);
      if (peer !== pc) return;
      for (const candidate of queuedIce.splice(0)) {
        try { await peer.addIceCandidate(candidate); } catch {}
      }
    } catch {}
  } else if (msg.type === "ice" && peer && msg.candidate) {
    if (!peer.remoteDescription) { if (queuedIce.length < 64) queuedIce.push(msg.candidate); }
    else try { await peer.addIceCandidate(msg.candidate); } catch {}
  }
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

function setQuality(level) {
  if (!Object.hasOwn(QUALITY, level) || !videoSender || !pc || switching) return;
  pendingQuality = level;
  const peer = pc;
  const sender = videoSender;
  qualityWork = qualityWork.catch(() => {}).then(async () => {
    if (pc !== peer || videoSender !== sender || pendingQuality === null) return;
    const requested = pendingQuality;
    pendingQuality = null;
    if (requested === currentQuality) return;
    const q = QUALITY[requested];
    const track = sender.track;
    if (!track || track.readyState !== "live") return;
    // Keep the same track and audio. Reacquiring screen capture here can
    // disrupt the desktop stream and race with disconnect/monitor changes.
    if (typeof track.applyConstraints === "function") {
      try {
        await track.applyConstraints({
          width: { max: q.maxWidth }, height: { max: q.maxHeight },
          frameRate: { max: q.maxFrameRate },
        });
      } catch {}
    }
    if (pc !== peer || videoSender !== sender || sender.track !== track) return;
    currentQuality = requested;
    try { track.contentHint = requested === "game" ? "motion" : "text"; } catch {}
    await tuneVideoSender();
    if (pc === peer && videoSender === sender) setStatus("Qualidade: " + requested);
  });
  return qualityWork;
}

async function startStreaming() {
  if (streaming || pc) return;
  streaming = true;
  const generation = ++sessionGeneration;
  try {
    if (!(await ipcRenderer.invoke("approve-support")) || generation !== sessionGeneration) {
      if (generation === sessionGeneration) { send({to:"operator", type:"declined"}); cleanup(); }
      return;
    }
    currentQuality = "alta";
    setStatus("Operador conectando… iniciando captura.");
    screens = await ipcRenderer.invoke("get-sources");
    if (generation !== sessionGeneration) return;
    const src = screens[0];
    if (!src) { cleanup(); setStatus("Nenhuma tela encontrada."); return; }
    ipcRenderer.send("set-display", src.display_id);
    currentSourceId = src.id;
    const captured = await captureScreen(src.id);
    if (generation !== sessionGeneration) { stopTracks(captured); return; }
    stream = captured;

    const peer = pc = new RTCPeerConnection({ iceServers: ICE });
    stream.getTracks().forEach((t) => { const s = pc.addTrack(t, stream); if (t.kind === "video") videoSender = s; if (t.kind === "audio") audioSender = s; });
    preferCodecs(pc);
    await tuneVideoSender();
    if (pc !== peer) return;

    const control = pc.createDataChannel("control");
    control.onmessage = (ev) => { if (pc !== peer) return; try { ipcRenderer.send("input", JSON.parse(ev.data)); } catch {} };

    const files = pc.createDataChannel("files");
    files.binaryType = "arraybuffer";
    files.onmessage = (ev) => { if (pc === peer) handleFileOp(files, ev.data); };

    pc.onicecandidate = (e) => { if (e.candidate) send({ to: "operator", type: "ice", candidate: e.candidate }); };
    peer.onconnectionstatechange = () => {
      if (pc !== peer) return;
      const state = peer.connectionState;
      clearTimeout(disconnectTimer);
      if (state === "failed" || state === "closed") cleanup();
      else if (state === "disconnected") {
        setStatus("Conexão instável. Aguardando a rede…");
        disconnectTimer = setTimeout(() => {
          if (pc === peer && peer.connectionState === "disconnected") cleanup();
        }, 8000);
      } else setStatus("Conexão: " + state);
    };

    const offer = await pc.createOffer();
    if (pc !== peer) return;
    await peer.setLocalDescription(offer);
    if (pc !== peer) return;
    send({ to: "operator", type: "offer", sdp: offer });
    send({ to: "operator", type: "screens", list: screens.map((s, i) => ({ id: s.id, name: s.name || `Monitor ${i + 1}` })) });
    setStatus("Transmitindo a tela…");
  } catch {
    if (generation === sessionGeneration) {
      cleanup();
      setStatus("Não foi possível compartilhar a tela. Tente novamente.");
    }
  }
}

let switching = false;
async function switchScreen(sourceId) {
  const src = screens.find((s) => s.id === sourceId);
  if (!src || !videoSender || switching || sourceId === currentSourceId) return;
  const peer = pc, sender = videoSender, original = stream;
  switching = true;
  let captured;
  try {
    await qualityWork.catch(() => {});
    if (pc !== peer || videoSender !== sender) return;
    captured = await captureScreen(src.id);
    if (pc !== peer || videoSender !== sender) return;
    const newVideo = captured.getVideoTracks()[0];
    if (!newVideo) throw new Error("Tela indisponível");
    await sender.replaceTrack(newVideo);
    if (pc !== peer || videoSender !== sender) return;
    const oldAudio = original?.getAudioTracks() || [];
    stream = new MediaStream([newVideo, ...oldAudio]);
    original?.getVideoTracks().forEach((t) => t.stop());
    currentSourceId = src.id;
    ipcRenderer.send("set-display", src.display_id);
    setStatus("Monitor trocado.");
  } catch {
    if (pc === peer) setStatus("Falha ao trocar monitor. A tela anterior foi mantida.");
  } finally {
    for (const track of captured?.getTracks() || []) {
      if (!stream?.getTracks().includes(track)) track.stop();
    }
    switching = false;
  }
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

function stopTracks(media) {
  for (const track of media?.getTracks() || []) track.stop();
}
function cleanup() {
  sessionGeneration++;
  clearTimeout(disconnectTimer);
  const peer = pc, media = stream;
  pc = null; stream = null; videoSender = null; audioSender = null;
  currentSourceId = null; streaming = false; pendingQuality = null; requestId = null; queuedIce = [];
  incoming.clear();
  ipcRenderer.send("support-ended");
  if (peer) {
    peer.onconnectionstatechange = null;
    peer.onicecandidate = null;
    peer.close();
  }
  stopTracks(media);
  setStatus("Online — pronto. Informe o código ao operador.");
}
