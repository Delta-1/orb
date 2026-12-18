import os, socket, subprocess, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
from time import sleep
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
root = Path(__file__).resolve().parents[1]
proc=subprocess.Popen(["node","console/server.js"], cwd=root, env=dict(os.environ,PORT=str(port)), stdout=subprocess.DEVNULL)
try:
    origin=f"http://127.0.0.1:{port}"
    for _ in range(12):
        try:
            urllib.request.urlopen(origin, timeout=1).close()
            break
        except OSError: sleep(.15)
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"),args=["--no-sandbox"])
        page=browser.new_page(viewport={"width":390,"height":844})
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(origin) else r.abort())
        page.add_init_script("""
          window.signals=[]; window.channels=[];
          const mock = {
            auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>{}},
            channel:()=>{
              const ch = {on(_e,_f,cb){this.receive=cb; return this;},
                subscribe(cb){this.state=cb; queueMicrotask(()=>cb('SUBSCRIBED')); return this;},
                send(msg){signals.push(msg.payload); return Promise.resolve('ok');}};
              channels.push(ch); return ch;
            },
            removeChannel(ch){ch.removed=true;return Promise.resolve();}
          };
          window.supabase={createClient:()=>mock};
          window.RTCPeerConnection=class {
            close(){this.closed=true;} async setRemoteDescription(sdp){this.remoteDescription=sdp;} 
            async createAnswer(){return {sdp:"mock",type:"answer"}} async setLocalDescription(){}
            async addIceCandidate(c){(this.ice ||= []).push(c);}
          };
        """)
        page.goto(origin+"/?code=123456789", wait_until="domcontentloaded")
        assert page.locator("#code").input_value()=="123456789"
        assert page.evaluate("signals.length")==0, "opening QR URL must not initiate a session"
        page.locator("#connectBtn").click()
        page.wait_for_function("signals.length===1 && signals[0].type==='connect'")
        id1=page.evaluate("signals[0].requestId")
        page.evaluate("""id=>{
          channels[0].receive({payload:{to:"operator",type:"ice",candidate:"test",requestId:id}});
          channels[0].receive({payload:{to:"operator",type:"offer",sdp:{type:"offer",sdp:"mock"},requestId:id}});
        }""",id1)
        page.wait_for_function("signals.some(s=>s.type==='answer') && pc.ice.length===1")
        page.evaluate("pc.ontrack({streams:[new MediaStream()]})")
        assert page.locator("#session").is_visible()
        page.locator("#hang").click()
        page.wait_for_function("channels[0].removed && !pc")
        assert page.locator("#connectBtn").is_visible()
        page.locator("#connectBtn").click()
        page.wait_for_function("signals.filter(s=>s.type==='connect').length===2")
        assert page.evaluate("signals.filter(s=>s.type==='connect')[1].requestId")!=id1
        page.evaluate("""id=>channels[1].receive({payload:{to:"operator",type:"host-ended",requestId:id}})""",id1)
        assert page.evaluate("!!pc"), "stale signal must not end a new session"
        page.goto(origin+"/?app=1&mycode=123456789", wait_until="domcontentloaded")
        qr = page.locator("#myqr")
        assert qr.is_visible()
        assert qr.get_attribute("src").startswith("data:image/png;base64,")
        with page.expect_download() as download:
            page.locator("#saveMyQr").click()
        assert download.value.suggested_filename == "orb-suporte.png"
        assert Path(download.value.path()).read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        assert not errors, errors
        print("PASS: QR requires click, session connects, queued ICE applied, ends/reopens without reload, stale signal ignored (mock transport).")
        browser.close()
finally:
    proc.terminate()
    proc.wait(timeout=5)
