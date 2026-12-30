// Verifier sweep-aa2 regressions:
// I5. Auto-approve visibleNow ignored aria-hidden / inert
//     ancestors: a card inside a collapsed/hidden panel (or a
//     modal-inert background) was clicked even though no user
//     could see or reach it. Below-fold / scroll-clipped cards
//     must still click (sweep-aa), and a collapsed
//     overflow-hidden panel (clipped dimension smaller than
//     the button) must not.
// I2. A getUserMedia({audio,video}) still pending at account
//     switch leaked the other kind: the rejecting lane stopped
//     only its own tracks (camera lane video-only, voice lane
//     audio-only) and the stream never reached the other lane,
//     so mic or camera stayed live in the background account.
//     The rejecting lane must stop ALL tracks of the stream,
//     modern + legacy forms, both twins. A live stream's
//     release still stops only that lane's kind (the other
//     lane owns the rest).
// Run: node tests/qa-verifier-sweep-aa2.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// ---------- I5: finder core, both twins ----------
const rust = read("src-tauri/src/autoapprove.rs");
const kotlin = read("android/app/src/main/java/com/musedeck/app/AutoApprove.kt");
const cores = {
  desktop: rust.split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0],
  android: kotlin
    .split('private val PAGE_CORE = """')[1]
    .split('""".trimIndent()')[0]
    .replaceAll("\\u0024", "$"),
};

class El {
  constructor(tag, text = "", attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
    this.attrs = attrs;
    this.children = [];
    this.parentElement = null;
    this.disabled = !!attrs.disabled;
  }
  add(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  get innerText() {
    return [this.ownText, ...this.children.map((c) => c.innerText)]
      .filter(Boolean)
      .join(" ");
  }
  get textContent() {
    return this.innerText;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getClientRects() {
    return this.attrs.hidden ? [] : [{}];
  }
  getBoundingClientRect() {
    return this.attrs.rect ??
      { width: 80, height: 32, left: 0, top: 0, right: 80, bottom: 32 };
  }
  matches(selector) {
    return (
      selector === '[data-testid="hatch-inline-approval-card"]' &&
      this.attrs["data-testid"] === "hatch-inline-approval-card"
    );
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (selector === '[role="log"]' && node.attrs.role === "log") return node;
      if (selector.includes("hatch-inline") && node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (selector.includes("button") && child.tagName === "BUTTON") out.push(child);
        if (selector.includes("hatch-inline-approval-card") && child.matches(selector)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}
const btn = (text, attrs) => new El("button", text, attrs);
const marked = { "data-testid": "hatch-inline-approval-card" };
const card = (buttons, attrs = {}) => {
  const el = new El("div", "Allow Muse to open example.com?", attrs);
  for (const b of buttons) el.add(b);
  return el;
};

function runFinder(core, body) {
  const document = {
    body,
    documentElement: body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const sandbox = {
    document,
    location: { pathname: "/chat/abc" },
    window: { innerWidth: 800, innerHeight: 600 },
    getComputedStyle: (el) => ({
      display: el.attrs?.display ?? "block",
      visibility: el.attrs?.visibility ?? "visible",
      opacity: el.attrs?.opacity ?? "1",
      pointerEvents: el.attrs?.pointerEvents ?? "auto",
      overflow: el.attrs?.overflow ?? "visible",
      overflowX: el.attrs?.overflowX ?? el.attrs?.overflow ?? "visible",
      overflowY: el.attrs?.overflowY ?? el.attrs?.overflow ?? "visible",
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(`${core}\nthis.__find = findCards;`, sandbox);
  return sandbox.__find();
}

for (const [twin, core] of Object.entries(cores)) {
  const wrapCase = (wrapAttrs, cardAttrs = {}, btnAttrs = {}) => {
    const body = new El("body");
    const wrap = body.add(new El("div", "", wrapAttrs));
    wrap.add(card(
      [btn("Allow", btnAttrs), btn("Deny", btnAttrs)],
      { ...marked, ...cardAttrs },
    ));
    return runFinder(core, body).length;
  };

  // aria-hidden: ancestor, card, or button itself vetoes; a
  // descendant aria-hidden=false cannot re-show the subtree.
  assert.equal(wrapCase({ "aria-hidden": "true" }), 0, `${twin} aria-hidden ancestor`);
  assert.equal(wrapCase({}, { "aria-hidden": "true" }), 0, `${twin} aria-hidden card`);
  assert.equal(wrapCase({}, {}, { "aria-hidden": "true" }), 0, `${twin} aria-hidden button`);
  assert.equal(
    wrapCase({ "aria-hidden": "true" }, { "aria-hidden": "false" }), 0,
    `${twin} aria-hidden ancestor not overridden by descendant false`,
  );
  assert.equal(wrapCase({ "aria-hidden": "false" }), 1, `${twin} aria-hidden=false ancestor ok`);

  // inert: attribute or property, ancestor or button.
  assert.equal(wrapCase({ inert: "" }), 0, `${twin} inert attribute ancestor`);
  assert.equal(wrapCase({ inert: "false" }), 0, `${twin} inert=false still inerts (boolean attr)`);
  assert.equal(wrapCase({}, {}, { inert: "" }), 0, `${twin} inert button`);
  {
    const body = new El("body");
    const wrap = body.add(new El("div"));
    wrap.inert = true;
    wrap.add(card([btn("Allow"), btn("Deny")], marked));
    assert.equal(runFinder(core, body).length, 0, `${twin} inert property ancestor`);
  }

  // Deep ancestor beyond the old 16-level walk still vetoes.
  {
    const body = new El("body");
    let node = body.add(new El("div", "", { "aria-hidden": "true" }));
    for (let i = 0; i < 24; i++) node = node.add(new El("div"));
    node.add(card([btn("Allow"), btn("Deny")], marked));
    assert.equal(runFinder(core, body).length, 0, `${twin} deep aria-hidden ancestor`);
  }

  // Sweep-aa kept: below-fold in a large overflow-hidden
  // scroller, and pointer/visibility self-override, still click.
  const below = { rect: { width: 80, height: 32, left: 10, top: 5000, right: 90, bottom: 5032 } };
  assert.equal(
    wrapCase(
      { overflow: "hidden", rect: { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 } },
      {}, below,
    ),
    1, `${twin} below-fold overflow-hidden scroller still clicks`,
  );
  assert.equal(
    wrapCase({ pointerEvents: "none", visibility: "hidden" }, {},
      { pointerEvents: "auto", visibility: "visible" }),
    1, `${twin} pointer/visibility override still clicks`,
  );

  // Collapsed panel: non-scrollable clip whose dimension is
  // smaller than the button (height 0 / 20 < 32, width 0 < 80)
  // hides the card; a scrollable small viewport does not.
  assert.equal(
    wrapCase({ overflow: "hidden", rect: { width: 800, height: 0, left: 0, top: 0, right: 800, bottom: 0 } }),
    0, `${twin} collapsed height-0 overflow-hidden panel`,
  );
  assert.equal(
    wrapCase({ overflowY: "clip", rect: { width: 800, height: 20, left: 0, top: 0, right: 800, bottom: 20 } }),
    0, `${twin} collapsed height-20 overflow-clip panel`,
  );
  assert.equal(
    wrapCase({ overflowX: "hidden", rect: { width: 0, height: 600, left: 0, top: 0, right: 0, bottom: 600 } }),
    0, `${twin} collapsed width-0 overflow-hidden panel`,
  );
  assert.equal(
    wrapCase(
      { overflow: "auto", rect: { width: 800, height: 20, left: 0, top: 0, right: 800, bottom: 20 } },
      {}, { rect: { width: 80, height: 32, left: 10, top: 500, right: 90, bottom: 532 } },
    ),
    1, `${twin} small scrollable viewport below-fold still clicks`,
  );
  ok(`I5 ${twin}: aria-hidden/inert/collapsed veto, below-fold kept`);
}

// ---------- I2: camera lane, both twins ----------
const isolationRs = read("src-tauri/src/isolation.rs");
const isolationKt = read("android/app/src/main/java/com/musedeck/app/Isolation.kt");
const cameraBlocks = {
  desktop: isolationRs
    .slice(
      isolationRs.indexOf("  // --- Camera release"),
      isolationRs.indexOf("  // --- Voice call"),
    )
    .replaceAll("{{", "{")
    .replaceAll("}}", "}"),
  android: isolationKt.slice(
    isolationKt.indexOf("    // --- Camera release"),
    isolationKt.indexOf("    // Voice lane"),
  ),
};

const mkTrack = (kind) => ({
  kind,
  stopped: false,
  stop() { this.stopped = true; },
  addEventListener() {},
});
// Stream fake WITHOUT getTracks: the lane must still stop
// every kind via getAudioTracks/getVideoTracks.
const mkStream = (audio, video) => ({
  getAudioTracks: () => audio,
  getVideoTracks: () => video,
});

for (const [twin, block] of Object.entries(cameraBlocks)) {
  assert.ok(block.includes("__museDeckReleaseCamera"), `${twin} camera block extracted`);
  const liveAudio = mkTrack("audio");
  const liveVideo = mkTrack("video");
  const pendingAudio = mkTrack("audio");
  const pendingVideo = mkTrack("video");
  const legacyAudio = mkTrack("audio");
  const legacyVideo = mkTrack("video");
  let resolvePending;
  let legacySuccess;
  let call = 0;
  const mediaDevices = {
    getUserMedia() {
      call++;
      if (call === 1) return Promise.resolve(mkStream([liveAudio], [liveVideo]));
      return new Promise((resolve) => {
        resolvePending = () => resolve(mkStream([pendingAudio], [pendingVideo]));
      });
    },
  };
  const sandbox = {
    console, Set, Array, Promise, Error,
    navigator: {
      mediaDevices,
      getUserMedia(constraints, success) { legacySuccess = success; },
    },
    window: {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);

  await sandbox.navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  const pending = sandbox.navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  sandbox.__museDeckReleaseCamera();
  assert.equal(liveVideo.stopped, true, `${twin} live video stopped on release`);
  assert.equal(liveAudio.stopped, false, `${twin} live audio owned by mic lane`);
  resolvePending();
  await assert.rejects(pending, /Permission denied/, `${twin} pending AV denied`);
  assert.equal(pendingVideo.stopped, true, `${twin} pending video stopped`);
  assert.equal(pendingAudio.stopped, true, `${twin} pending audio NOT leaked by camera lane`);

  // Legacy form pending at release: same all-tracks stop.
  let legacyError = null;
  sandbox.navigator.getUserMedia(
    { audio: true, video: true },
    () => assert.fail(`${twin} legacy pending must not succeed`),
    (e) => { legacyError = e; },
  );
  sandbox.__museDeckReleaseCamera();
  legacySuccess(mkStream([legacyAudio], [legacyVideo]));
  assert.ok(legacyError, `${twin} legacy pending denied`);
  assert.equal(legacyVideo.stopped, true, `${twin} legacy pending video stopped`);
  assert.equal(legacyAudio.stopped, true, `${twin} legacy pending audio NOT leaked`);
  ok(`I2 camera lane ${twin}: rejecting pending AV stops all tracks`);
}

// ---------- I2: voice lane (byte-identical twin) ----------
{
  const voiceJs = read("src-tauri/src/voice_tcp.js");
  const extract = (text) => text.slice(
    text.indexOf("// __VOICE_TCP_BEGIN__"),
    text.indexOf("// __VOICE_TCP_END__") + "// __VOICE_TCP_END__".length,
  );
  assert.equal(extract(isolationKt), extract(voiceJs), "voice twin byte-identical");

  const liveAudio = mkTrack("audio");
  const liveVideo = mkTrack("video");
  const pendingAudio = mkTrack("audio");
  const pendingVideo = mkTrack("video");
  const legacyAudio = mkTrack("audio");
  const legacyVideo = mkTrack("video");
  let resolvePending;
  let legacySuccess;
  let call = 0;
  function MediaDevices() {}
  MediaDevices.prototype.getUserMedia = function () {
    call++;
    if (call === 1) return Promise.resolve(mkStream([liveAudio], [liveVideo]));
    return new Promise((resolve) => {
      resolvePending = () => resolve(mkStream([pendingAudio], [pendingVideo]));
    });
  };
  function Navigator() {}
  Navigator.prototype.getUserMedia = function (constraints, success) {
    legacySuccess = success;
  };
  class FakeRTC {}
  const sandbox = {
    console, Set, Map, Array, Promise, Error, DOMException, Object,
    MediaDevices, Navigator,
    RTCPeerConnection: FakeRTC,
    navigator: Object.create(Navigator.prototype),
  };
  sandbox.navigator.mediaDevices = Object.create(MediaDevices.prototype);
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    `${voiceJs}\ninstallVoiceTcp(function () { return false; }, null, null);`,
    sandbox,
  );

  await sandbox.navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  const pending = sandbox.navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  sandbox.__museDeckReleaseMic();
  assert.equal(liveAudio.stopped, true, "live audio stopped on release");
  assert.equal(liveVideo.stopped, false, "live video owned by camera lane");
  resolvePending();
  await assert.rejects(pending, /Permission denied|blocked/, "pending AV denied");
  assert.equal(pendingAudio.stopped, true, "pending audio stopped");
  assert.equal(pendingVideo.stopped, true, "pending video NOT leaked by voice lane");

  let legacyError = null;
  sandbox.navigator.getUserMedia(
    { audio: true, video: true },
    () => assert.fail("legacy pending must not succeed"),
    (e) => { legacyError = e; },
  );
  sandbox.__museDeckReleaseMic();
  legacySuccess(mkStream([legacyAudio], [legacyVideo]));
  assert.ok(legacyError, "legacy pending denied");
  assert.equal(legacyAudio.stopped, true, "legacy pending audio stopped");
  assert.equal(legacyVideo.stopped, true, "legacy pending video NOT leaked");
  ok("I2 voice lane: rejecting pending AV stops all tracks");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
