const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const src = fs.readFileSync(require("node:path").join(__dirname, "../agent/src/renderer.js"), "utf8");
function fixture(overrides = {}) {
  const states = Object.create(null);
  const events = [];
  const timeout = new Map();
  const ctx = vm.createContext({
    document: { getElementById: () => null },
    require: (id) => id === "electron" ? {
      ipcRenderer: {
        on(name, fn) { states[name] = fn; },
        invoke: overrides.invoke || (async () => false),
        send(name) { events.push(name); },
      },
    } : {},
    navigator: {mediaDevices:{getUserMedia: async () => { throw Error("unexpected capture"); }}},
    setTimeout: (fn) => { const k = Symbol(); timeout.set(k, fn); return k; },
    clearTimeout: (k) => timeout.delete(k),
  });
  const call = (code) => vm.runInContext(code, ctx);
  call(src);
  return {call, states, events, timeout};
}
const id = "a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a9a9";
test("changing quality preserves the original video and audio", async () => {
  const {call} = fixture();
  call(`
    var constraints, parameters;
    var activeTrack = {readyState:"live", async applyConstraints(c) {constraints=c;}};
    var peer = pc = {};
    var sender = videoSender = {track:activeTrack,getParameters:()=>({encodings:[{}]}),async setParameters(p){parameters=p;}};
    var preservedAudio = audioSender = {};
    currentSourceId = "monitor";
  `);
  await call('setQuality("leve")');
  assert.equal(call("constraints.width.max"), 854);
  assert.equal(call("parameters.encodings[0].maxBitrate"), 1200000);
  assert.equal(call("videoSender.track === activeTrack && audioSender === preservedAudio && pc === peer"), true);
});
test("capture never begins before local consent", async () => {
  const calls = [];
  const {call} = fixture({invoke: async (name) => { calls.push(name); return false; }});
  await call(`onSignal({to:"agent",type:"connect",requestId:"${id}"})`);
  assert.deepEqual(calls, ["approve-support"]);
  assert.equal(call("pc === null && !streaming && requestId === null"), true);
});
test("ending while consent pending cannot start capture later", async () => {
  let done;
  const calls = [];
  const {call, states} = fixture({invoke: (name) => { calls.push(name); return new Promise(r => {done=r;}); }});
  const pending = call(`onSignal({to:"agent",type:"connect",requestId:"${id}"})`);
  states["end-support"]();
  done(true);
  await pending;
  assert.deepEqual(calls, ["approve-support"]);
  assert.equal(call("pc === null && !streaming"), true);
});
test("a second attempt cannot reset the current attempt", async () => {
  const {call} = fixture();
  call(`streaming=true; requestId="${id}";`);
  await call('onSignal({to:"agent",type:"connect",requestId:"11223344-1122-1122-1122-112233441122"})');
  await call('onSignal({to:"agent",type:"stop",requestId:"11223344-1122-1122-1122-112233441122"})');
  assert.equal(call(`requestId==="${id}" && streaming`), true);
});
test("cleanup clears the peer and media; a new attempt can open", async () => {
  const {call} = fixture();
  call(`var closed=0, stopped=0; streaming=true; pc={close(){closed++}};
        stream={getTracks:()=>[{stop(){stopped++}}]}; cleanup();`);
  assert.equal(call("closed===1 && stopped===1 && !pc && !streaming && !stream"), true);
  await call(`onSignal({to:"agent",type:"connect",requestId:"${id}"})`);
  assert.equal(call("!streaming"), true);
});
