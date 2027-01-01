// Bulk media attach (2027-01-01): Muse's composer file
// input is single-mode, so attaching media meant one
// picker trip per file. The shared snippet arms multiple
// on media inputs on muse.ai only; Android FileChooser
// is the native belt. Snippet copies must stay identical.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
function snippet(src) {
  const a = src.indexOf("// __MULTI_ATTACH_BEGIN__");
  const b = src.indexOf("// __MULTI_ATTACH_END__");
  assert.ok(a >= 0 && b > a, "markers present");
  return src.slice(a, b);
}
const desktop = snippet(read("src-tauri/src/radar.rs"));
const android = snippet(
  read("android/app/src/main/java/com/musedeck/app/Isolation.kt"));
assert.equal(desktop, android, "snippet twins identical");

function run(hostname) {
  class FakeInput {
    constructor(type, accept) {
      this.type = type; this.accept = accept;
      this.multiple = false; this.clicked = 0;
    }
    click() { this.clicked++; }
    showPicker() { this.clicked++; }
  }
  const listeners = [];
  const sandbox = {
    location: { hostname },
    window: { HTMLInputElement: FakeInput },
    document: {
      addEventListener: (name, fn, capture) =>
        listeners.push({ name, fn, capture }),
    },
  };
  sandbox.window.HTMLInputElement = FakeInput;
  vm.createContext(sandbox);
  vm.runInContext(desktop, sandbox);
  return { FakeInput, listeners };
}

{
  const { FakeInput, listeners } = run("muse.ai");
  const media = new FakeInput("file", "image/*,video/*");
  media.click();
  assert.equal(media.multiple, true, "media input arms multiple");
  assert.equal(media.clicked, 1, "original click still runs");
  const any = new FakeInput("file", "");
  any.showPicker();
  assert.equal(any.multiple, true, "empty accept arms multiple");
  const avatar = new FakeInput("file", "image/png");
  avatar.click();
  assert.equal(avatar.multiple, false, "specific image stays single");
  const doc = new FakeInput("file", "application/pdf");
  doc.click();
  assert.equal(doc.multiple, false, "specific doc stays single");
  const text = new FakeInput("text", "");
  text.click();
  assert.equal(text.multiple, false, "non-file untouched");
  // Capture listener arms a label-targeted input too.
  const viaLabel = new FakeInput("file", ".png,.jpg");
  for (const l of listeners) l.fn({ target: viaLabel });
  assert.equal(viaLabel.multiple, true, "capture click arms");
}
{
  const { FakeInput } = run("www.muse.ai");
  const media = new FakeInput("file", "image/*");
  media.click();
  assert.equal(media.multiple, true, "subdomain arms");
}
{
  const { FakeInput } = run("example.com");
  const media = new FakeInput("file", "image/*");
  media.click();
  assert.equal(media.multiple, false, "non-muse host untouched");
}
{
  const chooser = read(
    "android/app/src/main/java/com/musedeck/app/FileChooser.kt");
  assert.match(chooser, /multiple \|\| media/,
    "Android native belt: media accept picks many");
  assert.match(chooser, /EXTRA_ALLOW_MULTIPLE/);
}
console.log("ok - multi-attach snippet twins + media-only + host gate");
