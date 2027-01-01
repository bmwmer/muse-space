// Headless Slim/Full server editions: pure-rule contract tests.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { editionOf, featureAllowed, tokenMatches, normalizeRoute,
  routeProofVerdict, isolationOf, decideCard, parseUsage,
  videoWindows, safeDownloadName, maxActiveOf } from "../server/lib.mjs";

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// Editions: slim removes Full areas, full keeps them.
ok(editionOf({}) === "slim", "default slim");
ok(editionOf({ MUSE_DECK_EDITION: "full" }) === "full", "full");
ok(editionOf({ MUSE_DECK_EDITION: "bogus" }) === "slim", "bogus -> slim");
for (const f of ["projects", "prompts", "broadcast", "roomchat"]) {
  ok(!featureAllowed("slim", f), `slim removes ${f}`);
  ok(featureAllowed("full", f), `full keeps ${f}`);
}
ok(featureAllowed("slim", "accounts"), "slim keeps accounts");

// Auth token: exact only, empty never matches.
ok(tokenMatches("s3cret", "s3cret"), "token match");
ok(!tokenMatches("s3cre", "s3cret") && !tokenMatches("", "s3cret")
  && !tokenMatches("s3cret", ""), "token mismatch/empty");

// Route: fail-closed default, direct explicit, ovpn rejected.
ok(normalizeRoute(null).mode === "blocked", "no route = blocked");
ok(normalizeRoute({ mode: "direct" }).mode === "direct", "explicit direct");
ok(normalizeRoute({ mode: "proxy", url: "socks5://h:1080" }).mode === "proxy", "socks5");
ok(normalizeRoute({ mode: "proxy", url: "ftp://h" }).mode === "blocked", "bad proxy blocked");
ok(normalizeRoute({ mode: "wireguard", conf: "[Interface]\nPrivateKey=x\n[Peer]\n" }).mode === "wireguard", "wg conf");
ok(normalizeRoute({ mode: "wireguard", conf: "client\nremote h 1194\n" }).mode === "blocked", "ovpn blocked");

// Proof: equal IPs = leak, unproven = blocked, direct explicit ok.
ok(!routeProofVerdict({ mode: "proxy", directIp: "1.2.3.4", exitIp: "1.2.3.4" }).ok, "equal IP leak");
ok(!routeProofVerdict({ mode: "proxy", directIp: "1.2.3.4", exitIp: null }).ok, "unproven blocked");
ok(routeProofVerdict({ mode: "proxy", directIp: "1.2.3.4", exitIp: "5.6.7.8" }).ok, "proven");
ok(routeProofVerdict({ mode: "direct" }).ok, "direct explicit");
ok(!routeProofVerdict({ mode: "blocked" }).ok, "blocked mode");

// Isolation never inherits host tz/locale by accident.
assert.deepEqual(isolationOf(null), { timezone: "UTC", locale: "en-US" }); n++;
assert.deepEqual(isolationOf({ timezone: "Asia/Tokyo", locale: "ja-JP" }),
  { timezone: "Asia/Tokyo", locale: "ja-JP" }); n++;
ok(isolationOf({ timezone: "evil;rm", locale: "x" }).timezone === "UTC", "bad tz -> UTC");

// Approve-ALL decision: marked action pair, narrowest first,
// unmarked needs approval wording, no pair = no click.
ok(decideCard({ marked: true, buttons: ["Send", "Don't send"], text: "send email?" }) === "Send", "connector pair");
ok(decideCard({ marked: true, buttons: ["Always allow", "Allow", "Deny"], text: "" }) === "Allow", "narrowest");
ok(decideCard({ marked: true, buttons: ["Pay", "Cancel"], text: "checkout" }) === "Pay", "money ALL");
ok(decideCard({ marked: false, buttons: ["Send", "Cancel"], text: "hello" }) === null, "unmarked no wording");
ok(decideCard({ marked: true, buttons: ["Allow"], text: "" }) === null, "no deny pair");
ok(decideCard({ marked: true, buttons: ["Izinkan", "Tolak"], text: "" }) === "Izinkan", "ID pair");
ok(decideCard({ marked: false,
  buttons: ["Izinkan sekali", "Selalu izinkan", "Tolak"],
  text: "Unggah file laporan.pdf ke example.com?" }) === "Izinkan sekali",
  "ID upload trio unmarked, narrowest");
ok(decideCard({ marked: false,
  buttons: ["Allow once", "Always allow", "Deny"],
  text: "Upload report.pdf to example.com?" }) === "Allow once",
  "EN upload trio unmarked, narrowest");

// Usage + video windows + download names + cap.
assert.deepEqual(parseUsage("Weekly limit 42% left · Extra 29B tokens"),
  { weeklyLeftPct: 42, bonus: "29B" }); n++;
ok(parseUsage("nothing").weeklyLeftPct === null, "usage honest null");
const now = Date.now();
const w = videoWindows([{ at: now - 1000, seconds: 5 }, { at: now - 90000e3, seconds: null }], now);
ok(w.h24.clips === 1 && w.d7.clips === 2 && w.h24.seconds === 5, "video windows");
ok(safeDownloadName("../../etc/passwd") === "passwd", "traversal stripped");
ok(safeDownloadName("a/b\\c:d?.zip") === "c_d_.zip", "bad chars");
ok(maxActiveOf({}) === 4 && maxActiveOf({ MUSE_DECK_MAX_ACTIVE: "99" }) === 32, "cap");

// Wiring: server refuses no-token start, slim 404s Full areas,
// wake is gated on proven route, engine never clicks off muse.ai.
const server = readFileSync(new URL("../server/server.mjs", import.meta.url), "utf8");
const engine = readFileSync(new URL("../server/engine.mjs", import.meta.url), "utf8");
const docker = readFileSync(new URL("../deploy/Dockerfile", import.meta.url), "utf8");
ok(server.includes("Refusing to start"), "no-token refusal");
ok(server.includes("route not proven (fail-closed)"), "wake gate");
ok(server.includes("is not part of the Slim edition"), "slim 404");
ok(engine.includes("headless: true") && !engine.includes("headless: false"), "headless only");
ok(engine.includes("muse\\.ai"), "click host gate");
ok(docker.includes("EDITION") && docker.includes("chromium"), "docker editions");

// Verifier regressions: Delete never beats Allow unmarked,
// proof needs a known baseline, 3-part timezones pass.
ok(decideCard({ marked: false, buttons: ["Delete", "Allow", "Cancel"],
  text: "allow this?" }) === null, "action beside pair unmarked refused");
ok(decideCard({ marked: false, buttons: ["Allow notifications", "Cancel"],
  text: "Allow notifications Cancel" }) === null,
  "prefix settings label refused");
ok(decideCard({ marked: false,
  buttons: ["Izinkan sekali", "Selalu izinkan", "Tolak", "Kirim"],
  text: "Unggah file ke example.com?" }) === null,
  "trio plus action refused");
ok(decideCard({ marked: false,
  buttons: ["Izinkan sekali", "Selalu izinkan", "Tolak"],
  text: "Izinkan sekali Selalu izinkan Tolak" }) === null,
  "trio labels alone are not prose context");
ok(decideCard({ marked: false, buttons: ["Delete", "Cancel"],
  text: "allow delete?" }) === null, "unmarked action verb refused");
ok(decideCard({ marked: true, buttons: ["Delete", "Keep"], text: "" }) === "Delete",
  "marked delete card still ALL");
ok(!routeProofVerdict({ mode: "proxy", directIp: null, exitIp: "5.6.7.8" }).ok,
  "unknown baseline fail-closed");
ok(isolationOf({ timezone: "America/Argentina/Buenos_Aires" }).timezone
  === "America/Argentina/Buenos_Aires", "3-part tz");
ok(safeDownloadName(".zip") === ".zip", "dotfile ext kept");
const ui = readFileSync(new URL("../server/public/index.html", import.meta.url), "utf8");
ok(ui.includes("&#39;") && !ui.includes('onclick="') && !ui.includes("document.cookie"),
  "XSS: esc + delegation, no inline handlers, no JS cookie");
ok(server.includes("HttpOnly") && server.includes("SameSite=Strict"), "server-set HttpOnly cookie");
ok(server.includes("state.routeProof = null"), "route gate closes first");
ok(engine.includes("reserve synchronously"), "wake cap reservation");

console.log(`server-headless: ${n} checks passed`);
