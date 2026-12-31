// Voice-call lane: ICE-TCP-only RTCPeerConnection + browser AEC,
// full-block opt-out, signed isolation config, Android route gate.
// Executes the real generated wrapper script against fakes.
// Run: node tests/voice-call.test.mjs
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

let passed = 0;
// Objects built inside the vm realm have foreign prototypes.
const eqJson = (actual, expected, label) =>
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, label);
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const voiceJs = read("../src-tauri/src/voice_tcp.js");
const shaJs = read("../src-tauri/src/sha256_hmac.js");
const isolationRs = read("../src-tauri/src/isolation.rs");
const isolationKt = read(
  "../android/app/src/main/java/com/musedeck/app/Isolation.kt",
);
const mainKt = read(
  "../android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const storeKt = read("../android/app/src/main/java/com/musedeck/app/Store.kt");
const leakProbeKt = read(
  "../android/app/src/main/java/com/musedeck/app/LeakProbe.kt",
);
const mainTs = read("../src/main.ts");
const i18n = read("../src/i18n.ts");
const indexHtml = read("../index.html");
const announcementTs = read("../src/announcement.ts");
const readme = read("../README.md");
const announcementKt = read(
  "../android/app/src/main/java/com/musedeck/app/AnnouncementBoard.kt",
);

// The Android copy of the wrapper must be byte-identical to the
// desktop file (one lane, two embeddings, no drift).
function extractMarked(text, begin, end) {
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  assert.ok(start >= 0 && stop > start, `markers ${begin} present`);
  return text.slice(start, stop + end.length);
}
const desktopVoice = extractMarked(
  voiceJs, "// __VOICE_TCP_BEGIN__", "// __VOICE_TCP_END__",
);
const androidVoice = extractMarked(
  isolationKt, "// __VOICE_TCP_BEGIN__", "// __VOICE_TCP_END__",
);
assert.equal(androidVoice, desktopVoice, "Android voice wrapper identical");
ok("desktop/Android voice wrapper byte-identical");

// ---- Fake browser realm -------------------------------------------
const UDP_HOST =
  "candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0";
const UDP_SRFLX =
  "candidate:2 1 udp 1686052607 203.0.113.9 54322 typ srflx raddr 192.168.1.20 rport 54321 generation 0";
const UDP_RELAY =
  "candidate:6 1 udp 8331263 198.51.100.7 3478 typ relay raddr 192.168.1.20 rport 54321 generation 0";
const stripRaddr = (c) => c.replace(/\s+raddr\s+\S+/gi, "").replace(/\s+rport\s+\S+/gi, "");
const TCP_ACTIVE =
  "candidate:3 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active generation 0";
const TCP_PASSIVE =
  "candidate:4 1 tcp 1518229375 203.0.113.9 3478 typ host tcptype passive generation 0";
const TCP_RELAY =
  "candidate:5 1 tcp 8331263 198.51.100.7 3478 typ relay raddr 192.168.1.20 rport 9 tcptype passive generation 0";
const SDP = [
  "v=0",
  "o=- 4611733050430602919 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0",
  "a=rtcp:9 IN IP4 0.0.0.0",
  "a=ice-ufrag:abcd",
  "a=ice-pwd:abcdefghijklmnopqrstuv",
  "a=fingerprint:sha-256 AA:BB:CC:DD",
  "a=setup:actpass",
  "a=mid:0",
  `a=${UDP_HOST}`,
  `a=${TCP_ACTIVE}`,
  `a=${UDP_SRFLX}`,
  `a=${TCP_RELAY}`,
  "a=rtpmap:111 opus/48000/2",
  "a=sendrecv",
  "",
].join("\r\n");

function makeRealm({ blocked = () => false, gate = null, install = true, allowUdp = false } = {}) {
  const calls = { gum: [], apply: [], addIce: [], configs: [], legacy: [] };
  class FakeDesc {
    constructor(init) { this.type = init.type; this.sdp = init.sdp; }
  }
  class FakeRTC {
    constructor(config) {
      this._listeners = new Map();
      calls.configs.push(config);
      this._local = { type: "offer", sdp: SDP };
      this._remote = { type: "answer", sdp: SDP };
      this._onicecandidate = null;
      this.closed = false;
    }
    get onicecandidate() { return this._onicecandidate; }
    set onicecandidate(fn) { this._onicecandidate = fn; }
    addEventListener(type, listener) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) {
      this._listeners.get(type)?.delete(listener);
    }
    dispatchEvent(event) {
      for (const listener of [...(this._listeners.get(event.type) ?? [])]) {
        listener.call(this, event);
      }
      return true;
    }
    emitCandidate(candidate) {
      const event = new Event("icecandidate");
      event.candidate = candidate ? { candidate } : null;
      if (this._onicecandidate) this._onicecandidate(event);
      this.dispatchEvent(event);
    }
    async createOffer() { return { type: "offer", sdp: SDP }; }
    async createAnswer() { return { type: "answer", sdp: SDP }; }
    async setLocalDescription(desc) { if (desc) this._local = desc; }
    async setRemoteDescription(desc) { this._remote = desc; }
    async addIceCandidate(candidate) { calls.addIce.push(candidate); }
    setConfiguration(config) {
      calls.configs.push(config);
      this._config = config;
    }
    getConfiguration() { return this._config; }
    createDataChannel(label) { return { label }; }
    get signalingState() { return "stable"; }
    async getStats() {
      return new Map([
        ["lc-udp", { id: "lc-udp", type: "local-candidate", candidateType: "host", protocol: "udp", address: "192.168.1.20" }],
        ["lc-tcp", { id: "lc-tcp", type: "local-candidate", candidateType: "host", protocol: "tcp", address: "192.168.1.20" }],
        ["pair-udp", { id: "pair-udp", type: "candidate-pair", localCandidateId: "lc-udp", remoteCandidateId: "rc-1" }],
        ["pair-tcp", { id: "pair-tcp", type: "candidate-pair", localCandidateId: "lc-tcp", remoteCandidateId: "rc-2" }],
        ["rc-srflx", { id: "rc-srflx", type: "local-candidate", candidateType: "srflx", protocol: "udp", address: "203.0.113.9", relatedAddress: "192.168.1.20", relatedPort: 54321 }],
        ["rc-host", { id: "rc-host", type: "remote-candidate", candidateType: "host", protocol: "tcp", address: "203.0.113.9" }],
        ["pair-remote-host", { id: "pair-remote-host", type: "candidate-pair", localCandidateId: "rc-srflx", remoteCandidateId: "rc-host" }],
        ["inbound", { id: "inbound", type: "inbound-rtp", kind: "audio" }],
      ]);
    }
    get localDescription() { return this._local; }
    get currentLocalDescription() { return this._local; }
    get pendingLocalDescription() { return null; }
    get remoteDescription() { return this._remote; }
    get currentRemoteDescription() { return this._remote; }
    get pendingRemoteDescription() { return null; }
    close() { this.closed = true; }
    static async generateCertificate() { return { cert: true }; }
  }
  class FakeTrack {
    constructor(kind) { this.kind = kind; }
    async applyConstraints(constraints) { calls.apply.push(constraints); }
  }
  const sandbox = {
    console, setTimeout, Promise, Map, Set, WeakMap, Event, EventTarget,
    DOMException, Reflect, Object, Array, JSON,
  };
  sandbox.window = sandbox;
  class FakeMediaDevices {
    async getUserMedia(constraints) {
      calls.gum.push(constraints);
      return { id: "stream" };
    }
  }
  class FakeNavigator {
    getUserMedia(constraints, success) {
      calls.legacy.push(constraints);
      if (success) success({ id: "legacy-stream" });
    }
  }
  sandbox.MediaDevices = FakeMediaDevices;
  sandbox.Navigator = FakeNavigator;
  sandbox.navigator = new FakeNavigator();
  sandbox.navigator.mediaDevices = new FakeMediaDevices();
  sandbox.RTCPeerConnection = FakeRTC;
  sandbox.webkitRTCPeerConnection = FakeRTC;
  sandbox.RTCSessionDescription = FakeDesc;
  sandbox.MediaStreamTrack = FakeTrack;
  sandbox.__blocked = blocked;
  sandbox.__gate = gate;
  sandbox.__allowUdp = allowUdp;
  vm.createContext(sandbox);
  if (install) vm.runInContext(
    `${voiceJs}\ninstallVoiceTcp(` +
      `function () { return window.__blocked(); }, ` +
      `window.__gate ? function (c) { return window.__gate(c); } : null, ` +
      `function () { return window.__allowUdp; });`,
    sandbox,
  );
  return { sandbox, calls, FakeRTC, FakeTrack, FakeMediaDevices, FakeNavigator };
}

function assertTcpOnlySdp(sdp, label) {
  assert.ok(!sdp.includes(" udp "), `${label}: no UDP candidate`);
  assert.ok(!sdp.includes(UDP_HOST), `${label}: UDP host stripped`);
  assert.ok(!sdp.includes(UDP_SRFLX), `${label}: UDP srflx stripped`);
  assert.ok(sdp.includes(TCP_ACTIVE), `${label}: TCP active kept`);
  assert.ok(sdp.includes(stripRaddr(TCP_RELAY)), `${label}: TCP relay kept`);
  assert.ok(!sdp.includes("raddr"), `${label}: raddr LAN stripped`);
  assert.ok(sdp.includes("a=ice-ufrag:abcd"), `${label}: ufrag untouched`);
  assert.ok(
    sdp.includes("a=fingerprint:sha-256 AA:BB:CC:DD"),
    `${label}: fingerprint untouched`,
  );
  assert.ok(
    sdp.includes("m=audio 9 UDP/TLS/RTP/SAVPF 111"),
    `${label}: m-line untouched`,
  );
  assert.ok(sdp.includes("a=rtpmap:111 opus/48000/2"), `${label}: codec kept`);
}

// Local candidates + SDP munging + config munging.
{
  const { sandbox, calls, FakeRTC } = makeRealm();
  const pc = new sandbox.RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.example.com:19302" },
      { urls: ["stun:a.example.com", "turn:turn.example.com:3478?transport=udp&x=1"], username: "u", credential: "p" },
      { urls: "turns:turn.example.com:5349?transport=udp&x=2" },
      { url: "stun:legacy.example.com:3478" },
      { url: "turn:legacy-turn.example.com:3478?transport=udp" },
      { urls: "turn:plain.example.com:3478" },
    ],
    iceTransportPolicy: "all",
    bundlePolicy: "max-bundle",
  });
  assert.ok(pc instanceof sandbox.RTCPeerConnection, "instanceof wrapper");
  const config = calls.configs[0];
  assert.equal(config.iceTransportPolicy, "all", "relay never forced");
  assert.equal(config.bundlePolicy, "max-bundle");
  const urls = config.iceServers.flatMap((s) =>
    Array.isArray(s.urls) ? s.urls : [s.urls]);
  assert.ok(!urls.some((u) => u.startsWith("stun")), "STUN dropped");
  assert.ok(urls.includes("turn:turn.example.com:3478?x=1&transport=tcp"),
    "TURN forced to TCP, other params kept");
  assert.ok(urls.includes("turns:turn.example.com:5349?x=2"),
    "TURNS kept, transport=udp stripped, other params kept");
  assert.ok(!urls.some((u) => u.includes("transport=udp")),
    "no transport=udp survives anywhere");
  assert.ok(urls.includes("turn:legacy-turn.example.com:3478?transport=tcp"),
    "legacy singular url sanitised like urls");
  assert.ok(config.iceServers.every((srv) => !("url" in srv)),
    "legacy url key never survives unsanitised");
  assert.ok(urls.includes("turn:plain.example.com:3478?transport=tcp"));
  assert.equal(config.iceServers[0].username, "u", "TURN credentials kept");

  const seen = [];
  pc.onicecandidate = (e) => seen.push(e.candidate?.candidate ?? null);
  const listened = [];
  const listener = (e) => listened.push(e.candidate?.candidate ?? null);
  pc.addEventListener("icecandidate", listener);
  // The native side emits through the handler the wrapper installed;
  // in the fake that handler is _onicecandidate after patching.
  const nativeHandler = pc._onicecandidate;
  const emit = (candidate) => {
    const event = new Event("icecandidate");
    event.candidate = candidate ? { candidate } : null;
    nativeHandler(event);
    pc.dispatchEvent(event);
  };
  emit(UDP_HOST);
  emit(TCP_ACTIVE);
  // Local TCP passive host advertises a reachable LAN
  // endpoint: dropped on desktop too (direction-aware; the
  // remote passive VIP still passes via addIceCandidate).
  emit(TCP_PASSIVE);
  emit(null);
  assert.deepEqual(seen, [TCP_ACTIVE, null],
    "onicecandidate: UDP + local passive host dropped, TCP active + end kept");
  assert.deepEqual(listened, [TCP_ACTIVE, null],
    "addEventListener: UDP + local passive host dropped, TCP active + end kept");
  pc.removeEventListener("icecandidate", listener);
  emit(TCP_ACTIVE);
  assert.equal(listened.length, 2, "removeEventListener unwraps");

  assertTcpOnlySdp((await pc.createOffer()).sdp, "createOffer");
  assertTcpOnlySdp((await pc.createAnswer()).sdp, "createAnswer");
  assertTcpOnlySdp(pc.localDescription.sdp, "localDescription");
  assertTcpOnlySdp(pc.currentLocalDescription.sdp, "currentLocalDescription");
  assertTcpOnlySdp(pc.remoteDescription.sdp, "remoteDescription");

  // Remote side: UDP candidates swallowed, TCP + end pass through.
  await pc.addIceCandidate({ candidate: UDP_SRFLX, sdpMid: "0" });
  await pc.addIceCandidate({ candidate: TCP_PASSIVE, sdpMid: "0" });
  await pc.addIceCandidate(null);
  await pc.addIceCandidate({ candidate: "" });
  assert.equal(calls.addIce.length, 3, "remote UDP candidate not added");
  assert.equal(calls.addIce[0].candidate, TCP_PASSIVE);
  // Getter TOCTOU: TCP on first read, UDP after — native must
  // receive the plain copy, never the flipping object.
  let reads = 0;
  const flip = { sdpMid: "0", get candidate() { return ++reads === 1 ? TCP_PASSIVE : UDP_SRFLX; } };
  await pc.addIceCandidate(flip);
  assert.equal(calls.addIce.at(-1).candidate, TCP_PASSIVE, "getter-flip candidate copied once");
  assert.notEqual(calls.addIce.at(-1), flip);
  // toString-flip: check sees TCP, sanitize must not re-read
  // the object and hand native a UDP candidate instead.
  let stringReads = 0;
  const flipString = {
    sdpMid: "0",
    candidate: { toString() {
      return ++stringReads === 1 ? TCP_PASSIVE : UDP_SRFLX;
    } },
  };
  await pc.addIceCandidate(flipString);
  assert.equal(calls.addIce.at(-1).candidate, TCP_PASSIVE,
    "toString-flip candidate coerced once");

  await pc.setRemoteDescription({ type: "answer", sdp: SDP });
  assertTcpOnlySdp(pc._remote.sdp, "setRemoteDescription stored");
  await pc.setLocalDescription({ type: "offer", sdp: SDP });
  assertTcpOnlySdp(pc._local.sdp, "setLocalDescription stored");

  const stats = await pc.getStats();
  assert.ok(!stats.has("lc-udp"), "getStats drops UDP local candidate");
  assert.ok(!stats.has("pair-udp"), "getStats drops UDP pair");
  assert.ok(stats.has("lc-tcp") && stats.has("pair-tcp") && stats.has("inbound"));

  // Tamper: constructor is locked, page cannot restore native.
  const desc = Object.getOwnPropertyDescriptor(sandbox, "RTCPeerConnection");
  assert.equal(desc.writable, false);
  assert.equal(desc.configurable, false);
  assert.throws(() => { sandbox.RTCPeerConnection = function () {}; },
    TypeError);
  // setConfiguration gets the constructor sanitiser (the
  // critical bypass: re-adding STUN/UDP TURN after construction).
  pc.setConfiguration({
    iceServers: [
      { urls: "stun:stun.example.com:19302" },
      { urls: "turn:turn.example.com:3478?transport=udp" },
      { urls: "turns:turn.example.com:5349?transport=udp" },
    ],
    iceTransportPolicy: "all",
  });
  const reconfigured = calls.configs.at(-1);
  const reUrls = reconfigured.iceServers.flatMap((srv) =>
    Array.isArray(srv.urls) ? srv.urls : [srv.urls]);
  assert.ok(!reUrls.some((u) => u.startsWith("stun")),
    "setConfiguration drops STUN");
  assert.ok(reUrls.includes("turn:turn.example.com:3478?transport=tcp"),
    "setConfiguration forces TURN to TCP");
  assert.ok(reUrls.includes("turns:turn.example.com:5349"),
    "setConfiguration strips turns transport=udp");
  assert.equal(reconfigured.iceTransportPolicy, "all");
  assert.equal(JSON.stringify(pc.getConfiguration()),
    JSON.stringify(reconfigured),
    "getConfiguration returns the sanitised config");

  // Prototype chain must not hand back the native constructor
  // or unwrapped native methods.
  const chain = [];
  for (let level = Object.getPrototypeOf(pc); level;
       level = Object.getPrototypeOf(level)) chain.push(level);
  assert.equal(chain[0].constructor, sandbox.RTCPeerConnection,
    "instance prototype constructor is the wrapper");
  assert.ok(chain.every((level) => level.constructor !== FakeRTC),
    "no prototype level exposes the native constructor");
  assert.ok(!chain.includes(FakeRTC.prototype),
    "native prototype is not in the chain");
  assert.notEqual(pc.setConfiguration, FakeRTC.prototype.setConfiguration);
  assert.notEqual(pc.createOffer, FakeRTC.prototype.createOffer);
  assert.equal(pc.signalingState, "stable",
    "copied native accessors still delegate");
  assert.equal(pc.createDataChannel("x").label, "x",
    "copied native methods still delegate");
  assert.throws(() => { delete pc.onicecandidate; }, TypeError,
    "onicecandidate accessor cannot be deleted to bypass filtering");

  sandbox.__museDeckCloseVoiceCalls();
  assert.equal(pc.closed, true, "close-all closes live PCs");
  ok("ICE-TCP only: local/remote/SDP/stats, STUN dropped, TURN-TCP, locked");
}

// Android full-tunnel lane (allowUdp): UDP media rides the tunnel.
// The Muse media server advertises passive ICE-TCP candidates of
// type host (its VIP) in the remote SDP, and the client's own
// usable local candidate is the TCP host tcptype active one.
// Filtering by type alone (host never passes) therefore removed
// BOTH ends of the only pair: empty local offer, no remote
// target, "voice connected, audio connection failed" on device
// while desktop (TCP host passes) worked. Direction matters:
// local UDP host / TCP passive host carry the LAN address and
// stay stripped; local TCP active (outbound connect, port 9)
// and every remote candidate (the server's address, not ours)
// must pass.
{
  const { sandbox, calls } = makeRealm({ allowUdp: true });
  const config = {
    iceServers: [
      { urls: "stun:stun.example.com:19302" },
      { urls: "turn:turn.example.com:3478?transport=udp", username: "u", credential: "p" },
    ],
    iceTransportPolicy: "all",
  };
  const pc = new sandbox.RTCPeerConnection(config);
  assert.equal(calls.configs[0], config,
    "allowUdp: config untouched (STUN/TURN-UDP ride the tunnel)");
  const seen = [];
  pc.onicecandidate = (e) => seen.push(e.candidate?.candidate ?? null);
  const listened = [];
  pc.addEventListener("icecandidate",
    (e) => listened.push(e.candidate?.candidate ?? null));
  const nativeHandler = pc._onicecandidate;
  const emit = (candidate) => {
    const event = new Event("icecandidate");
    event.candidate = candidate ? { candidate } : null;
    nativeHandler(event);
    pc.dispatchEvent(event);
  };
  emit(UDP_HOST);
  emit(TCP_ACTIVE);
  emit(TCP_PASSIVE);
  emit("candidate:8 1 tcp 1 192.168.1.20 9 typ host tcptype passive generation 0 tcptype active");
  emit(UDP_SRFLX);
  emit(UDP_RELAY);
  emit("candidate:7 1 udp 1 203.0.113.9 9 typ bogus generation 0");
  emit("garbage");
  emit(null);
  const localKept = [TCP_ACTIVE, stripRaddr(UDP_SRFLX),
    stripRaddr(UDP_RELAY), null];
  assert.deepEqual(seen, localKept,
    "allowUdp trickle: TCP active + srflx/relay pass, UDP/passive host dropped");
  assert.deepEqual(listened, localKept,
    "allowUdp listener: same filter as onicecandidate");
  const offer = (await pc.createOffer()).sdp;
  assert.ok(!offer.includes(UDP_HOST), "allowUdp SDP: UDP host stripped");
  assert.ok(offer.includes(TCP_ACTIVE),
    "allowUdp SDP: TCP active host kept (only local ICE-TCP candidate)");
  assert.ok(offer.includes(stripRaddr(UDP_SRFLX)), "allowUdp SDP: srflx kept");
  assert.ok(!offer.includes("raddr"), "allowUdp SDP: raddr LAN stripped");
  assert.ok(offer.includes(stripRaddr(TCP_RELAY)), "allowUdp SDP: relay kept");
  assert.ok(pc.localDescription.sdp.includes(TCP_ACTIVE),
    "allowUdp localDescription: TCP active kept");
  assert.ok(!pc.localDescription.sdp.includes(UDP_HOST),
    "allowUdp localDescription: UDP host stripped");
  // Remote direction: the server's host candidates are the call
  // target, not a leak. Passive TCP host is the Muse media VIP.
  await pc.addIceCandidate({ candidate: UDP_SRFLX, sdpMid: "0" });
  await pc.addIceCandidate({ candidate: UDP_HOST, sdpMid: "0" });
  await pc.addIceCandidate({ candidate: TCP_PASSIVE, sdpMid: "0" });
  await pc.addIceCandidate({ candidate: UDP_RELAY, sdpMid: "0" });
  await pc.addIceCandidate(
    { candidate: "candidate:7 1 udp 1 203.0.113.9 9 typ bogus", sdpMid: "0" });
  assert.deepEqual(calls.addIce.map((c) => c.candidate),
    [stripRaddr(UDP_SRFLX), UDP_HOST, TCP_PASSIVE, stripRaddr(UDP_RELAY)],
    "allowUdp remote: server host/passive candidates added, bogus dropped");
  await pc.setRemoteDescription({ type: "answer", sdp: SDP });
  assert.ok(pc._remote.sdp.includes(UDP_HOST),
    "allowUdp remote SDP: server UDP host kept");
  assert.ok(pc._remote.sdp.includes(TCP_ACTIVE),
    "allowUdp remote SDP: server TCP host kept");
  assert.ok(pc.remoteDescription.sdp.includes(UDP_HOST),
    "allowUdp remoteDescription getter: server host kept");
  await pc.setLocalDescription({ type: "offer", sdp: SDP });
  assert.ok(!pc._local.sdp.includes(UDP_HOST),
    "allowUdp local SDP stored: UDP host stripped");
  assert.ok(pc._local.sdp.includes(TCP_ACTIVE),
    "allowUdp local SDP stored: TCP active kept for native agent");
  const stats = await pc.getStats();
  assert.ok(!stats.has("lc-udp"),
    "allowUdp stats: local host candidate (LAN IP) filtered");
  assert.ok(!stats.has("pair-udp"),
    "allowUdp stats: pair naming the local host candidate filtered");
  assert.ok(stats.has("rc-host"),
    "allowUdp stats: remote host candidate (server) kept");
  assert.ok(stats.has("pair-remote-host"),
    "allowUdp stats: pair naming remote host kept");
  assert.ok(stats.has("inbound"), "allowUdp stats: media stats kept");
  assert.equal(stats.get("rc-srflx").address, "203.0.113.9",
    "allowUdp stats: srflx stat kept");
  assert.ok(!("relatedAddress" in stats.get("rc-srflx")),
    "allowUdp stats: relatedAddress LAN stripped");
  ok("Android allowUdp: local active + remote host pass, LAN host never leaks");
}

// Full-block opt-out + live flip.
{
  let blocked = true;
  const { sandbox } = makeRealm({ blocked: () => blocked });
  assert.throws(() => new sandbox.RTCPeerConnection(),
    (e) => e.name === "NotAllowedError");
  blocked = false;
  const pc = new sandbox.RTCPeerConnection();
  blocked = true;
  await assert.rejects(pc.createOffer(),
    (e) => e.name === "NotAllowedError");
  await assert.rejects(pc.setRemoteDescription({ type: "answer", sdp: SDP }),
    (e) => e.name === "NotAllowedError");
  assert.throws(() => pc.setConfiguration({ iceServers: [] }),
    (e) => e.name === "NotAllowedError",
    "blocked lane refuses setConfiguration");
  ok("full-block throws; live flip rejects offer/remote description");
}

// AEC merging.
{
  const { sandbox, calls, FakeTrack } = makeRealm();
  const gum = sandbox.navigator.mediaDevices.getUserMedia;
  await gum({ audio: true, video: true });
  eqJson(calls.gum.at(-1), {
    audio: {
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true },
    },
    video: true,
  });
  await gum({
    audio: {
      deviceId: { exact: "mic-1" },
      echoCancellation: false,
      noiseSuppression: { exact: false },
      sampleRate: 48000,
      advanced: [{ echoCancellation: false }, { latency: 0.01 }],
    },
  });
  const merged = calls.gum.at(-1).audio;
  eqJson(merged.deviceId, { exact: "mic-1" }, "deviceId preserved");
  eqJson(merged.echoCancellation, { ideal: true });
  eqJson(merged.noiseSuppression, { ideal: true },
    "exact:false downgraded to ideal:true, never exact");
  assert.equal(merged.sampleRate, 48000);
  eqJson(merged.advanced[0].echoCancellation, { ideal: true });
  eqJson(merged.advanced[1], { latency: 0.01 });
  await gum({ audio: { echoCancellation: true, noiseSuppression: { ideal: false } } });
  assert.equal(calls.gum.at(-1).audio.echoCancellation, true);
  eqJson(calls.gum.at(-1).audio.noiseSuppression, { ideal: true });
  const untouched = { audio: false, video: { width: 640 } };
  await gum(untouched);
  assert.equal(calls.gum.at(-1), untouched, "audio:false untouched");
  const videoOnly = { video: true };
  await gum(videoOnly);
  assert.equal(calls.gum.at(-1), videoOnly, "no-audio untouched");

  const track = new FakeTrack("audio");
  await track.applyConstraints({ echoCancellation: false, deviceId: "m" });
  eqJson(calls.apply.at(-1), {
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
    deviceId: "m",
  });
  await track.applyConstraints();
  eqJson(calls.apply.at(-1), {
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
  }, "applyConstraints() cannot reset AEC off");
  const video = new FakeTrack("video");
  await video.applyConstraints({ width: 320 });
  eqJson(calls.apply.at(-1), { width: 320 }, "video track untouched");
  ok("AEC ideal:true merged, exact:false downgraded, deviceId kept");
}

// Stored mic Block gate still rejects before capture.
{
  const { sandbox, calls } = makeRealm({
    gate: (c) => !!(c && c.audio),
  });
  await assert.rejects(
    sandbox.navigator.mediaDevices.getUserMedia({ audio: true }),
    (e) => e.name === "NotAllowedError",
  );
  assert.equal(calls.gum.length, 0);
  ok("mic Block gate rejects getUserMedia");
}

// getUserMedia locked on the prototypes too: extracting it via
// Object.getPrototypeOf(...) must not recover the native,
// AEC-free function. Same for the legacy navigator entry.
{
  const { sandbox, calls, FakeMediaDevices, FakeNavigator } = makeRealm();
  const protoGum = Object.getPrototypeOf(sandbox.navigator.mediaDevices)
    .getUserMedia;
  assert.equal(protoGum, FakeMediaDevices.prototype.getUserMedia);
  assert.equal(
    Object.getOwnPropertyDescriptor(FakeMediaDevices.prototype, "getUserMedia")
      .configurable,
    false,
    "MediaDevices.prototype.getUserMedia locked",
  );
  await protoGum.call(sandbox.navigator.mediaDevices, { audio: true });
  eqJson(calls.gum.at(-1).audio, {
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
  }, "prototype-extracted getUserMedia still merges AEC");
  const legacyProto = Object.getPrototypeOf(sandbox.navigator).getUserMedia;
  assert.equal(legacyProto, FakeNavigator.prototype.getUserMedia);
  assert.equal(
    Object.getOwnPropertyDescriptor(FakeNavigator.prototype, "getUserMedia")
      .configurable,
    false,
    "Navigator.prototype legacy getUserMedia locked",
  );
  await new Promise((resolve) =>
    legacyProto.call(sandbox.navigator, { audio: true }, resolve));
  eqJson(calls.legacy.at(-1).audio, {
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
  }, "legacy prototype getUserMedia still merges AEC");
  ok("getUserMedia wrappers locked on MediaDevices/Navigator prototypes");
}

// Block latch: closes live calls and refuses new ones in the
// same page, with no page-visible way to unlatch.
{
  const { sandbox } = makeRealm();
  const pc = new sandbox.RTCPeerConnection();
  sandbox.__museDeckBlockVoiceCalls();
  assert.equal(pc.closed, true, "block latch closes live PCs");
  assert.throws(() => new sandbox.RTCPeerConnection(),
    (e) => e.name === "NotAllowedError",
    "block latch refuses new PCs in the old page");
  assert.throws(() => pc.setConfiguration({ iceServers: [] }),
    (e) => e.name === "NotAllowedError");
  const desc = Object.getOwnPropertyDescriptor(
    sandbox, "__museDeckBlockVoiceCalls");
  assert.equal(desc.writable, false);
  assert.equal(desc.configurable, false);
  ok("block latch closes live calls and blocks new ones in-page");
}

// HMAC-SHA256 JS matches node:crypto (Rust signs the same way).
{
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(shaJs, sandbox);
  const key = "0123456789abcdef".repeat(4);
  for (const text of ["", "abc", '{"gen":1,"blockVoiceCall":true}',
                      "x".repeat(200)]) {
    const expected = createHmac("sha256", Buffer.from(key, "hex"))
      .update(text, "ascii").digest("hex");
    assert.equal(sandbox.museDeckHmacSha256Hex(key, text), expected);
  }
  ok("JS HMAC-SHA256 matches reference vectors");
}


// ---- Generated desktop isolation script, executed -----------------
// Rebuild the exact init script isolation.rs emits (undouble the
// format! braces, substitute config/key/snippets) and run it in a
// fake realm: a localStorage generation-plant or page tamper must
// not weaken blockVoiceCall/geolocation, a signed native update
// must apply, and flipping to blocked closes live calls.
function generatedInitScript(config, keyHex) {
  const start = isolationRs.indexOf('r#"(function(){{');
  const end = isolationRs.indexOf('})();"#', start);
  assert.ok(start >= 0 && end > start, "init script template found");
  let script = isolationRs.slice(start + 3, end + 5);
  script = script.replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  return script
    .replace("{config}", JSON.stringify(config))
    .replace("{key}", keyHex)
    .replace("{sha_js}", shaJs)
    .replace("{voice_js}", voiceJs);
}

function isolationRealm({ config, keyHex, stored }) {
  const { sandbox, calls } = makeRealm({ install: false });
  const storage = new Map(stored ? [["__museDeckIsolation", stored]] : []);
  sandbox.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
  };
  sandbox.sessionStorage = sandbox.localStorage;
  sandbox.Intl = Intl;
  sandbox.Date = Date;
  sandbox.location = { reload() {}, assign() {} };
  sandbox.history = { back() {}, forward() {} };
  sandbox.document = {
    querySelectorAll: () => [],
    documentElement: {},
    addEventListener() {},
  };
  sandbox.MutationObserver = class { observe() {} };
  sandbox.addEventListener = () => {};
  sandbox.navigator = {
    language: "id-ID",
    languages: ["id-ID"],
    geolocation: {
      getCurrentPosition(success) {
        success({ coords: { latitude: 1, longitude: 2 } });
      },
      watchPosition() { return 1; },
      clearWatch() {},
    },
    permissions: { query: async () => ({ state: "granted" }) },
    mediaDevices: {
      getUserMedia: async (constraints) => {
        calls.gum.push(constraints);
        return { id: "stream" };
      },
    },
  };
  sandbox.Navigator = class Navigator {};
  Object.setPrototypeOf(sandbox.navigator, sandbox.Navigator.prototype);
  // Real browsers expose geolocation/language on the prototype;
  // own properties would shadow the init script's locked getters.
  sandbox.Navigator.prototype.geolocation = sandbox.navigator.geolocation;
  delete sandbox.navigator.geolocation;
  delete sandbox.navigator.language;
  delete sandbox.navigator.languages;
  vm.runInContext(generatedInitScript(config, keyHex), sandbox);
  return { sandbox, calls, storage };
}

{
  const keyHex = "ab".repeat(32);
  const embedded = {
    gen: 1000, timezone: "Asia/Singapore", language: "en-SG",
    geolocation: "block", latitude: null, longitude: null,
    blockVoiceCall: true, microphone: "prompt", camera: "prompt",
  };
  const sign = (cfg) => JSON.stringify({
    cfg: JSON.stringify(cfg),
    sig: createHmac("sha256", Buffer.from(keyHex, "hex"))
      .update(JSON.stringify(cfg), "ascii").digest("hex"),
  });
  // Generation-plant: forged envelope, huge gen, weakened fields.
  const plant = JSON.stringify({
    cfg: JSON.stringify({
      ...embedded, gen: 9999999999999,
      blockVoiceCall: false, geolocation: "system",
    }),
    sig: "00".repeat(32),
  });
  const { sandbox } = isolationRealm({
    config: embedded, keyHex, stored: plant,
  });
  assert.equal(sandbox.__museDeckIsolation.blockVoiceCall, true,
    "plant cannot unblock voice call");
  assert.equal(sandbox.__museDeckIsolation.geolocation, "block",
    "plant cannot weaken geolocation");
  assert.throws(() => new sandbox.RTCPeerConnection(),
    (e) => e.name === "NotAllowedError");
  let geoError = null;
  sandbox.navigator.geolocation.getCurrentPosition(
    () => { geoError = "success"; },
    (e) => { geoError = e.code; },
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(geoError, 1, "geolocation still denied after plant");
  // Page tamper: locked getter, frozen copy, forged apply.
  assert.throws(() => {
    sandbox.__museDeckIsolation = { blockVoiceCall: false };
  }, TypeError);
  assert.equal(
    sandbox.__museDeckApplyIsolation(plant), false,
    "forged live apply rejected",
  );
  assert.equal(sandbox.__museDeckIsolation.blockVoiceCall, true);
  // Signed native update applies and unblocks; signed re-block
  // closes the live call.
  const unblocked = { ...embedded, gen: 2000, blockVoiceCall: false };
  assert.equal(sandbox.__museDeckApplyIsolation(sign(unblocked)), true);
  const pc = new sandbox.RTCPeerConnection();
  assert.equal(pc.closed, false);
  const reblocked = { ...embedded, gen: 3000, blockVoiceCall: true };
  assert.equal(sandbox.__museDeckApplyIsolation(sign(reblocked)), true);
  assert.equal(pc.closed, true, "flip to blocked closes live call");
  // Replay of the older signed unblock is rejected by generation.
  assert.equal(sandbox.__museDeckApplyIsolation(sign(unblocked)), false);
  assert.equal(sandbox.__museDeckIsolation.blockVoiceCall, true);
  ok("generated init script: plant/tamper fail, signed update applies");
}

// Signed-envelope replay on reload: a captured, validly signed
// pre-block envelope with a generation NEWER than the embedded
// config, planted in localStorage, must not win at boot. The
// embedded config always boots; native reassert (live apply)
// is authoritative, and after it the replay is stale.
{
  const keyHex = "cd".repeat(32);
  const embedded = {
    gen: 1000, timezone: "Asia/Tokyo", language: "ja-JP",
    geolocation: "block", latitude: null, longitude: null,
    blockVoiceCall: true, microphone: "prompt", camera: "prompt",
  };
  const sign = (cfg) => JSON.stringify({
    cfg: JSON.stringify(cfg),
    sig: createHmac("sha256", Buffer.from(keyHex, "hex"))
      .update(JSON.stringify(cfg), "ascii").digest("hex"),
  });
  const replay = sign({
    ...embedded, gen: 5000, timezone: "Asia/Singapore",
    blockVoiceCall: false, geolocation: "system",
  });
  const { sandbox } = isolationRealm({
    config: embedded, keyHex, stored: replay,
  });
  assert.equal(sandbox.__museDeckIsolation.blockVoiceCall, true,
    "replayed signed envelope cannot unblock at boot");
  assert.equal(sandbox.__museDeckIsolation.geolocation, "block",
    "replayed signed envelope cannot weaken geolocation at boot");
  assert.equal(sandbox.__museDeckIsolation.timezone, "Asia/Tokyo",
    "embedded timezone boots, not the replayed one");
  assert.throws(() => new sandbox.RTCPeerConnection(),
    (e) => e.name === "NotAllowedError");
  // Native reassert (newer signed apply) is authoritative;
  // replaying the captured envelope after it is rejected.
  const reassert = sign({ ...embedded, gen: 6000 });
  assert.equal(sandbox.__museDeckApplyIsolation(reassert), true);
  assert.equal(sandbox.__museDeckApplyIsolation(replay), false,
    "stale replay rejected after native reassert");
  assert.equal(sandbox.__museDeckIsolation.blockVoiceCall, true);
  ok("signed envelope replay loses at boot; native reassert authoritative");
}

// ---- Contract: desktop settings migration + signed config ---------
assert.match(isolationRs, /pub block_voice_call: bool/);
assert.match(isolationRs, /block_voice_call: false/);
assert.match(isolationRs, /rename = "blockWebrtc"/,
  "legacy field recognised only to be ignored");
assert.match(isolationRs, /legacy_block_webrtc/);
assert.doesNotMatch(isolationRs, /pub block_webrtc: bool/);
assert.match(isolationRs, /museDeckHmacSha256Hex/);
assert.match(isolationRs, /__museDeckApplyIsolation/);
assert.match(isolationRs, /configurable: false/);
assert.match(mainTs, /blockVoiceCall: boolean/);
assert.doesNotMatch(mainTs, /blockWebrtc/);
assert.match(indexHtml, /id="iso-voice-block"/);
assert.doesNotMatch(indexHtml, /iso-webrtc/);
ok("desktop: block_voice_call default off, legacy ignored, signed conf");

// ---- Contract: Android route gate + settings ----------------------
assert.match(isolationKt, /val blockVoiceCall: Boolean = false/);
assert.match(isolationKt, /fun voiceCallAllowed\(/);
assert.match(storeKt, /isolationBlockVoiceCall/);
assert.match(mainKt, /currentVoiceAllowed\(\)/);
assert.match(mainKt, /__museDeckCloseVoiceCalls/);
assert.match(mainKt, /__museDeckBlockVoiceCalls/,
  "Android revocation latches old page blocked, not just close");
assert.match(mainKt, /blockVoiceCalls\(\)/);
assert.match(leakProbeKt, /tcp-only|tcpOnly/);
ok("Android: blockVoiceCall setting, route gate, close on drop");

// ---- Contract: honest copy EN/ID, tour + announcement -------------
for (const phrase of [
  "voice call", "TCP-only", "UDP", "DWYOR",
]) {
  assert.ok(i18n.toLowerCase().includes(phrase.toLowerCase()),
    `i18n mentions ${phrase}`);
}
assert.match(i18n, /announcementVoiceCallTitle/);
assert.match(announcementTs, /"voice-call"/);
assert.match(announcementKt, /id = "voice-call"/);
assert.match(mainTs, /tourVoiceTitle/);
assert.match(mainTs, /whatsNewVoiceTitle/);
assert.doesNotMatch(i18n, /WebRTC stays blocked/);
assert.doesNotMatch(mainKt, /WebRTC stays blocked|WebRTC tetap diblokir/);
ok("copy: voice call TCP-only EN/ID, tour + announcement both platforms");

// README attributes released work honestly: v0.5.6 is the
// headline (video ledger/Downloads page/fixes), v0.5.5 keeps
// one-tap/fullscreen/perf, voice calls stay
// credited to v0.5.4, and auto-approve ALL stays credited
// to v0.5.3, not re-announced as new. The residual
// embedded-frame limit is stated honestly.
assert.match(readme, /New in \*\*v0\.5\.6\*\*:/);
assert.match(readme, /Since v0\.5\.5: Android downloads/);
assert.match(readme, /Since v0\.5\.4:\ndownloads fixed/);
assert.match(readme, /voice calls work on\nAndroid and desktop/);
assert.match(readme, /Since v0\.5\.3:\nauto-approve approves \*\*ALL\*\*/);
assert.doesNotMatch(readme, /New in \*\*v0\.5\.6\*\*: auto-approve approves/);
assert.match(readme, /embedded frame on macOS\/Linux/);
assert.match(i18n, /embedded frame on macOS\/Linux/);
ok("README v0.5.6 attribution honest; residual frame limit in copy");

console.log(`\nALL ${passed} CHECKS PASSED`);
