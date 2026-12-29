// Blob download capture: the page frame that owns the Blob streams
// it to native at click time. Fetching the blob: URL afterwards from
// the main frame fails when the blob was revoked right after the
// click, lives in a cross-origin iframe, or the page CSP connect-src
// has no blob: (field report: "Card final Kaggle", TypeError Failed
// to fetch, Android custom folder).
import assert from "node:assert";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const main = readFileSync(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt", "utf8");

// Extract the document-start capture script from the Kotlin source.
const marker = "DOWNLOAD_NAME_CAPTURE_SCRIPT = \"\"\"";
const start = main.indexOf(marker);
assert.ok(start >= 0, "capture script const exists");
const bodyStart = start + marker.length;
const bodyEnd = main.indexOf("\"\"\"", bodyStart);
const script = main.slice(bodyStart, bodyEnd);

// --- Simulate the owning frame -------------------------------------
const calls = [];
const listeners = {};
let urlCounter = 0;
const revoked = new Set();
const sandbox = {
  console,
  setTimeout,
  Blob,
  Uint8Array,
  btoa: (s) => Buffer.from(s, "binary").toString("base64"),
  crypto: { randomUUID: () => `id-${++urlCounter}` },
  MuseDeckDownload: {
    name: (url, name) => calls.push(["name", url, name]),
    stage: (id, url, name, mime, size) => {
      calls.push(["stage", id, url, name, mime, size]);
      return true;
    },
    chunk: (id, seq, b64) => calls.push(["chunk", id, seq, b64]),
    done: (id, bytes, chunks) => calls.push(["done", id, bytes, chunks]),
    fail: (id, reason) => calls.push(["fail", id, reason]),
  },
  document: {
    addEventListener: (type, fn, capture) => {
      (listeners[type] ??= []).push({ fn, capture });
    },
  },
};
sandbox.window = sandbox;
sandbox.URL = class extends URL {};
sandbox.URL.createObjectURL = () => `blob:https://muse.ai/${++urlCounter}`;
sandbox.URL.revokeObjectURL = (u) => revoked.add(u);
vm.createContext(sandbox);
vm.runInContext(script, sandbox);

assert.ok(listeners.click?.some((l) => l.capture),
  "click captured before default");
assert.ok(listeners.click?.some((l) => !l.capture),
  "bubble pass for late-href handlers");
const fireClick = (anchor, between) => {
  const ev = { target: { closest: () => anchor } };
  for (const l of listeners.click.filter((x) => x.capture)) l.fn(ev);
  between?.();
  for (const l of listeners.click.filter((x) => !x.capture)) l.fn(ev);
};

// Page creates a blob, clicks a download anchor, revokes immediately
// (the exact field pattern).
const payload = new Uint8Array(300_000).map((_, i) => i % 251);
const blob = new Blob([payload], { type: "image/png" });
const blobUrl = sandbox.URL.createObjectURL(blob);
const anchor = {
  href: blobUrl,
  download: "Card final Kaggle",
  hasAttribute: (n) => n === "download",
};
fireClick(anchor);
sandbox.URL.revokeObjectURL(blobUrl);
await new Promise((r) => setTimeout(r, 200));

const stage = calls.find((c) => c[0] === "stage");
assert.ok(stage, `staged at click time, calls=${JSON.stringify(calls.slice(0, 3))}`);
assert.equal(stage[3], "Card final Kaggle");
assert.equal(stage[4], "image/png");
assert.equal(stage[5], payload.length);
const chunks = calls.filter((c) => c[0] === "chunk");
assert.ok(chunks.length >= 2, "streamed in slices, not one giant chunk");
for (const [, , , b64] of chunks) {
  assert.ok(Buffer.from(b64, "base64").length <= 262_144, "chunk cap");
}
const joined = Buffer.concat(chunks.map((c) => Buffer.from(c[3], "base64")));
assert.deepEqual(joined, Buffer.from(payload), "bytes survive revoke intact");
const done = calls.find((c) => c[0] === "done");
assert.deepEqual(done.slice(2), [payload.length, chunks.length]);
assert.ok(!calls.some((c) => c[0] === "fail"), "no fail");
assert.equal(calls.filter((c) => c[0] === "stage").length, 1,
  "capture+bubble stage once, not twice");

// View-only blob click stages nothing.
const viewUrl = sandbox.URL.createObjectURL(
  new Blob([payload], { type: "image/png" }));
fireClick({ href: viewUrl, download: "", hasAttribute: () => false });
await new Promise((r) => setTimeout(r, 50));
assert.equal(calls.filter((c) => c[0] === "stage").length, 1,
  "view-only click does not stage");

// Late href: page handler sets href between capture and bubble.
const late = {
  href: "https://muse.ai/",
  download: "late.txt",
  hasAttribute: (n) => n === "download",
};
fireClick(late, () => {
  late.href = sandbox.URL.createObjectURL(
    new Blob(["late-bytes"], { type: "text/plain" }));
});
await new Promise((r) => setTimeout(r, 100));
const lateStage = calls.filter((c) => c[0] === "stage").at(-1);
assert.equal(lateStage?.[3], "late.txt", "late-href staged on bubble");

// Native side: staged bytes only save when the download listener
// claims them for the same account+URL; the fetch path is fallback.
assert.match(main, /fun stage\(/, "bridge stage()");
assert.match(main, /claimStagedBlob\(accountId, blobUrl\)/, "listener claims staged");
assert.match(main, /BlobDownloadBridge\(accountId\)/, "bridge bound to account");
assert.ok(
  main.indexOf("claimStagedBlob") < main.indexOf("fetch(${org.json.JSONObject.quote(blobUrl)})"),
  "staged claim before fetch fallback");

console.log("blob-download-capture OK");
