import os, socket, subprocess, time, sys
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent
with socket.socket() as s: s.bind(("127.0.0.1",0)); port=s.getsockname()[1]
server=subprocess.Popen([sys.executable,"-m","http.server",str(port),"--bind","127.0.0.1","--directory",str(root.parent)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
origin=f"http://127.0.0.1:{port}"
try:
 for i in range(20):
  try: urlopen(origin+"/orb.html",timeout=.5).close(); break
  except OSError: time.sleep(.1)
 with sync_playwright() as p:
  chrome=os.environ.get("ORB_CHROME","/tmp/chromium")
  browser=p.chromium.launch(executable_path=chrome,args=["--no-sandbox","--disable-webrtc-hide-local-ips-with-mdns"])
  context=browser.new_context()
  context.route("**/*",lambda r:r.continue_() if r.request.url.startswith(origin) else r.abort())
  context.add_init_script(r'''window.RTCPeerConnection=class extends EventTarget {
    constructor(config){ super(); this.config=config; this.iceGatheringState="complete"; this.signalingState="stable"; this.connectionState="new";this.transceivers=[]; }
    addTransceiver(track,{direction}){this.transceivers.push({currentDirection:direction});}
    async createOffer(){return {type:'offer',sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fingerprint:sha-256 00\r\na=sendonly\r\n'};}
    async createAnswer(){return {type:'answer',sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fingerprint:sha-256 01\r\na=recvonly\r\n'};}
    async setLocalDescription(desc){this.localDescription=desc;this.signalingState=desc.type==='offer'?'have-local-offer':'stable';}
    async setRemoteDescription(desc){this.remoteDescription=desc;if(desc.type==='offer')this.transceivers.push({currentDirection:'recvonly'});}
    getTransceivers(){return this.transceivers;}
    close(){this.connectionState="closed";}
  };''')
  one=context.new_page(); other=context.new_page()
  errors=[]
  for page in (one,other): page.on("pageerror",lambda e: errors.append(str(e)))
  one.add_init_script("""(() => {
    window.surface='window';
    navigator.mediaDevices.getDisplayMedia=async ()=>{
      const c=document.createElement('canvas'); c.width=320;c.height=180;
      const g=c.getContext('2d'); let frames=0;
      g.fillRect(0,0,320,180);
      const s=c.captureStream(18);const t=s.getVideoTracks()[0];
      const render=setInterval(()=>{g.fillStyle=++frames%2?'#57d9a9':'#805dee';g.fillRect(0,0,320,180);},55);
      const settings=t.getSettings.bind(t);
      t.getSettings=()=>({...settings(),displaySurface:window.surface});
      window.syntheticTrack=t;
      window.syntheticInterval=render;
      return s;
    };
  })()""")
  one.goto(origin+"/orb.html");other.goto(origin+"/orb.html")
  one.set_default_timeout(8000);other.set_default_timeout(8000)
  one.locator("#choose-send").click();one.locator("#pick").click()
  one.wait_for_function("document.querySelector('#status').textContent.includes('não uma janela')",timeout=5000)
  assert one.evaluate("syntheticTrack.readyState")=="ended"
  one.evaluate("clearInterval(syntheticInterval); window.surface='browser'")
  one.locator("#pick").click()
  one.wait_for_function("document.querySelector('#invite').value.startsWith('ORB1.')")
  invite=one.locator("#invite").input_value()
  other.locator("#choose-watch").click()
  other.locator("#received").fill(invite); other.locator("#answer").click()
  other.wait_for_function("document.querySelector('#answer-code').value.startsWith('ORB1.')")
  reply=other.locator("#answer-code").input_value()
  one.locator("#reply").fill(reply);one.locator("#start").click()
  one.wait_for_function("document.querySelector('#status').textContent.includes('Conectando')",timeout=5000)
  assert one.evaluate("current.peer.remoteDescription.type") == "answer"
  assert one.evaluate("current.peer.config.iceServers.length") == 0
  assert one.evaluate("current.peer.getTransceivers().length") == 1
  assert one.evaluate("current.peer.getTransceivers()[0].currentDirection")=="sendonly"
  assert other.evaluate("current.peer.getTransceivers()[0].currentDirection")=="recvonly"
  one.evaluate("window.firstPeer=current.peer; firstPeer.connectionState='connected'; firstPeer.onconnectionstatechange()")
  one.locator("#renew").click()
  one.wait_for_function("document.querySelector('#invite').value.startsWith('ORB1.')")
  new_invite=one.locator("#invite").input_value()
  assert new_invite != invite
  assert one.evaluate("current.peer===firstPeer && firstPeer.connectionState==='connected'")
  one.locator("#reply").fill(reply);one.locator("#start").click()
  assert "não pertence" in one.locator("#status").inner_text()
  assert one.evaluate("current.peer===firstPeer && firstPeer.connectionState==='connected'")
  other.locator("#end").click()
  other.locator("#received").fill(new_invite);other.locator("#answer").click()
  other.wait_for_function("document.querySelector('#answer-code').value.startsWith('ORB1.')")
  one.locator("#reply").fill(other.locator("#answer-code").input_value());one.locator("#start").click()
  assert one.evaluate("firstPeer.connectionState==='closed' && current.peer!==firstPeer")
  one.locator("#end").click()
  assert one.evaluate("syntheticTrack.readyState")=="ended"
  assert one.evaluate("current===null")
  assert not errors, errors
  print("PASS: janela recusada, uma única trilha WebRTC, convite/resposta e autorização explícita, renovação não derrubou o espectador, código antigo recusado, troca explícita encerrou o anterior (mídia e transporte simulados).")
  browser.close()
except Exception:
 try: print("host:",one.locator("#status").inner_text(timeout=2000),"viewer:",other.locator("#status").inner_text(timeout=2000), "errors:",errors,flush=True)
 except Exception: pass
 raise
finally:
 server.terminate()
 server.wait(4)
