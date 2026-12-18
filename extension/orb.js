"use strict";
const el = id => document.getElementById(id);
const say = message => { el("status").textContent = message; };
const codeTtl = 5 * 60 * 1000;
const connectionTtl = 15 * 60 * 1000;
const MAX_CODE = 32000;
let current = null;
function stop(message) {
  const old = current;
  current = null;
  if (old) {
    discardInvitation(old);
    clearTimeout(old.timer); clearTimeout(old.network);
    old.peer?.close();
    old.stream?.getTracks().forEach(track => track.stop());
  }
  for (const id of ["invite", "reply", "received", "answer-code"]) el(id).value = "";
  for (const id of ["preview", "remote"]) el(id).srcObject = null;
  for (const id of ["preview-area","remote","end"]) el(id).hidden = true;
  for (const id of ["start","copy-invite","copy-answer","renew"]) el(id).disabled = true;
  for (const id of ["pick","answer"]) el(id).disabled = false;
  if (message) say(message);
}
function role(mode) {
  stop();
  el("send").hidden = mode !== "send";
  el("watch").hidden = mode !== "watch";
  say(mode==="send" ? "A imagem só sai daqui depois que você confirmar a resposta." : "Você só recebe vídeo; nada do seu computador é compartilhado.");
}
function newSession(mode) {
  const f = {mode,id:crypto.randomUUID(),expires:Date.now()+codeTtl,peer:null,stream:null,timer:null,network:null};
  current=f; el("end").hidden=false;
  return f;
}
function expires(f, time, message) {
  clearTimeout(f.timer);
  f.timer=setTimeout(()=>{if(current===f) stop(message);},Math.max(0,time-Date.now()));
}
function connectPeer(f, invitation=null) {
  const peer=new RTCPeerConnection({iceServers:[],bundlePolicy:"max-bundle"});
  if (!invitation) f.peer=peer;
  peer.onconnectionstatechange = () => {
    if(current!==f || f.peer!==peer) return;
    clearTimeout(f.network);
    if(peer.connectionState==="connected") say(f.mode==="send" ? "Transmitindo somente a aba escolhida." : "Assistindo à aba compartilhada.");
    if(peer.connectionState==="failed" || peer.connectionState==="closed") stop("Conexão encerrada. Gere um novo convite.");
    if(peer.connectionState==="disconnected") {
      say("Rede instável. Aguardando a conexão voltar.");
      f.network=setTimeout(()=>{if(current===f && f.peer===peer && peer.connectionState==="disconnected") stop("A conexão caiu. Verifique a rede e faça um novo convite.");},12000);
    }
  };
  return peer;
}
// A code is transferred manually. It is for one video-only peer, never a command or URL.
function encode(f, description) {
  return "ORB1." + btoa(JSON.stringify({id:f.id,expires:f.expires,type:description.type,sdp:description.sdp}));
}
function decode(raw, type) {
  const s=raw.trim();
  if(s.length>MAX_CODE || !/^ORB1\.[A-Za-z0-9+/=]+$/.test(s)) throw Error("Código inválido. Copie o código inteiro de uma conversa privada.");
  let c;
  try { c=JSON.parse(atob(s.slice(5))); } catch { throw Error("Código inválido ou incompleto."); }
  if(!c || c.type!==type || !/^[a-f0-9-]{36}$/i.test(c.id) || !Number.isSafeInteger(c.expires)
      || c.expires<=Date.now() || c.expires>Date.now()+codeTtl+60000 || typeof c.sdp!=="string")
    throw Error("Esse código é do outro tipo ou já venceu. Gere um novo convite.");
  const lines=c.sdp.split(/\r?\n/), media=lines.filter(line=>line.startsWith("m="));
  const expected=type==="offer"?"a=sendonly":"a=recvonly";
  if(media.length!==1 || !media[0].startsWith("m=video ") || !lines.includes(expected) ||
     !lines.some(line=>line.startsWith("a=fingerprint:sha-256 ")))
    throw Error("Só são aceitos códigos de vídeo sem áudio ou controle.");
  return c;
}
function waitIce(peer) {
  return new Promise((resolve,reject)=>{
    const finish=()=>{
      if(peer.iceGatheringState!=="complete") return;
      clearTimeout(timer);peer.removeEventListener("icegatheringstatechange",finish);resolve();
    };
    const timer=setTimeout(()=>{
      peer.removeEventListener("icegatheringstatechange",finish);
      reject(Error("Não deu para preparar a conexão local. Tente de novo na mesma rede."));
    },6000);
    peer.addEventListener("icegatheringstatechange",finish);
    finish();
  });
}
function clearInvitationFields() {
  el("invite").value=""; el("reply").value="";
  el("copy-invite").disabled=true; el("start").disabled=true;
}
function discardInvitation(f, keepPeer=false) {
  const invite = f.invitation;
  if(!invite) return;
  f.invitation=null;
  clearTimeout(invite.timer);
  if(!keepPeer) invite.peer?.close();
}
async function generateInvitation(f) {
  if(current!==f || !f.stream?.getVideoTracks().some(track=>track.readyState==="live")) return;
  discardInvitation(f);
  clearInvitationFields();
  el("renew").disabled=true;
  const invite={id:crypto.randomUUID(),expires:Date.now()+codeTtl,peer:null,timer:null};
  f.invitation=invite;
  invite.timer=setTimeout(()=>{
    if(current!==f || f.invitation!==invite)return;
    discardInvitation(f); clearInvitationFields(); el("renew").disabled=false;
    if(f.peer) say("O convite venceu. Quem já está assistindo continua na sessão.");
    else stop("O convite venceu. Escolha a aba novamente para compartilhar.");
  },codeTtl);
  try {
    const peer=invite.peer=connectPeer(f, invite);
    peer.addTransceiver(f.stream.getVideoTracks()[0],{direction:"sendonly",streams:[f.stream]});
    await peer.setLocalDescription(await peer.createOffer());
    await waitIce(peer);
    if(current!==f || f.invitation!==invite)return;
    el("invite").value=encode(invite,peer.localDescription);
    el("copy-invite").disabled=false; el("start").disabled=false;
    el("start").textContent=f.peer ? "Trocar pessoa que está assistindo" : "Confirmar e transmitir";
    say(f.peer ? "Novo convite pronto. Quem já está assistindo continua conectado até você confirmar a troca." : "Aba escolhida. Compartilhe o convite em privado e aguarde a resposta.");
  } catch(e) {
    if(current!==f || f.invitation!==invite)return;
    discardInvitation(f); clearInvitationFields();
    if(f.peer) say("Não deu para gerar outro convite. A sessão atual não foi alterada.");
    else stop(e.message);
  } finally {
    if(current===f) el("renew").disabled=false;
  }
}
async function copy(id) {
  try { await navigator.clipboard.writeText(el(id).value); say("Copiado. Envie apenas para a outra pessoa do teste."); }
  catch { el(id).select(); say("Selecione e copie com Ctrl+C."); }
}
el("choose-send").onclick=()=>role("send");
el("choose-watch").onclick=()=>role("watch");
el("end").onclick=()=>stop("Sessão encerrada. Nenhuma aba está sendo transmitida.");
el("copy-invite").onclick=()=>copy("invite");
el("copy-answer").onclick=()=>copy("answer-code");
el("renew").onclick=()=>{ if(current?.mode==="send") void generateInvitation(current); };
el("pick").onclick=async()=>{
  stop(); const f=newSession("send"); el("pick").disabled=true;
  try {
    const stream=await navigator.mediaDevices.getDisplayMedia({
      video:{displaySurface:"browser",width:{ideal:1280},frameRate:{ideal:15,max:24}},audio:false,
      monitorTypeSurfaces:"exclude",surfaceSwitching:"exclude",selfBrowserSurface:"exclude"
    });
    if(current!==f){stream.getTracks().forEach(t=>t.stop());return;}
    f.stream=stream;
    const track=stream.getVideoTracks()[0];
    if(!track || track.getSettings().displaySurface!=="browser" || stream.getAudioTracks().length)
      throw Error("Escolha uma aba do navegador, não uma janela nem a tela inteira.");
    track.addEventListener("ended",()=>{if(current===f)stop("O navegador encerrou o compartilhamento.");},{once:true});
    el("preview").srcObject=stream;
    el("preview-area").hidden=false;
    await generateInvitation(f);
  } catch(e) { if(current===f) stop(e.name==="NotAllowedError"?"Nenhuma aba autorizada. Você pode tentar de novo.":e.message); }
};
el("answer").onclick=async()=>{
  let offer;
  try { offer=decode(el("received").value,"offer"); }
  catch(e) { say(e.message); return; }
  stop();
  const f=newSession("watch"); f.id=offer.id; f.expires=offer.expires; el("answer").disabled=true;
  expires(f,f.expires,"O convite venceu antes da confirmação.");
  try{
    const peer=connectPeer(f);
    peer.ontrack=ev=>{
      if(current!==f || ev.track.kind!=="video")return;
      el("remote").srcObject=ev.streams[0] || new MediaStream([ev.track]);
      el("remote").hidden=false;
      expires(f,Date.now()+connectionTtl,"A sessão de teste atingiu o limite de 15 minutos.");
    };
    await peer.setRemoteDescription({type:"offer",sdp:offer.sdp});
    await peer.setLocalDescription(await peer.createAnswer());
    await waitIce(peer);
    if(current!==f)return;
    el("answer-code").value=encode(f,peer.localDescription);
    el("copy-answer").disabled=false;
    say("Devolva a resposta ao anfitrião e aguarde a confirmação.");
  }catch(e){if(current===f)stop(e.message);}
};
el("start").onclick=async()=>{
  const f=current, invite=f?.invitation;
  if(!f || f.mode!=="send" || invite?.peer?.signalingState!=="have-local-offer")return;
  try {
    const c=decode(el("reply").value,"answer");
    if(c.id!==invite.id || c.expires!==invite.expires || Date.now()>=invite.expires)throw Error("A resposta não pertence ao convite atual. Use o mais recente.");
    el("start").disabled=true; el("renew").disabled=true;
    // Confirming a replacement intentionally ends the previous viewer.
    // Until this click, the pending peer hasn't received any remote answer.
    clearTimeout(f.network);
    f.peer?.close();
    f.peer=invite.peer;
    discardInvitation(f,true);
    clearInvitationFields();
    await f.peer.setRemoteDescription({type:"answer",sdp:c.sdp});
    if(current!==f)return;
    expires(f,Date.now()+connectionTtl,"A sessão de teste atingiu o limite de 15 minutos.");
    f.network=setTimeout(()=>{if(current===f && f.peer.connectionState!=="connected")stop("Não conectou. Confirme que os dois PCs estão na mesma rede.");},25000);
    say("Conectando com a pessoa confirmada…");
  }catch(e){
    if(current===f){
      if(!f.invitation)stop(e.message);
      else {el("start").disabled=false;say(e.message);}
    }
  }finally{
    if(current===f)el("renew").disabled=false;
  }
};
window.addEventListener("pagehide",()=>stop());
