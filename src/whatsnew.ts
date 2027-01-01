// "What's new" tour gating.
//
// Existing users updating to a release with new features see a short
// What's-new tour exactly once; new users never see it (they get the
// language picker -> regular tour, which already covers the new
// feature, and finishing that tour marks What's-new as seen).
//
// The seen version is persisted in the Rust store
// (`whats_new_seen_version`), so it survives restarts and travels
// with backups. This module is pure logic so it can be unit-tested
// without the app: tests/whatsnew.test.mjs.

/** Release whose features the current What's-new tour describes.
 *  v0.5.6: video ledger on desktop + Android (clips
 *  recorded in Deck, blocked estimate, least-used sort;
 *  automatic-only on both platforms), desktop Downloads
 *  page, sleep-all, and the sweep fixes, on top of the
 *  v0.5.5 tour:
 *  Android one-tap downloads, clean full-screen
 *  Android chrome, and low-end perf (announced here too so
 *  desktop updaters hear it), on top of the v0.5.4 tour:
 *  password-encrypted session files (export/import one
 *  account's session from its menu > Cookie), the ultra-compact
 *  account column (search/filter/sort/pin/bulk sleep-wake,
 *  sleep-idle, virtual list), agent radar dots, decision inbox
 *  bell, full-screen account sheet, weekly tokens, Projects,
 *  and Room (Supabase setup, replies/scenarios, notifications)
 *  — plus the stability/privacy audit. The tour steps live in
 *  main.ts (WHATS_NEW_STEPS); keep them in sync with this note. */
export const WHATS_NEW_VERSION = "0.5.6";

/** Compare dotted numeric versions: -1, 0 or 1. Non-numeric or
 *  missing parts count as 0, so a damaged stored value can never
 *  crash the gate — worst case the tour shows once more. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(".");
  const pb = String(b).split(".");
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number.parseInt(pa[i] ?? "0", 10) || 0;
    const nb = Number.parseInt(pb[i] ?? "0", 10) || 0;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

export interface WhatsNewGate {
  /** True while first-run onboarding (language -> tour) is pending. */
  needsOnboarding: boolean;
  /** Version whose What's-new tour was already dismissed, if any. */
  seenVersion: string | null;
  /** Version the current What's-new tour describes. */
  currentVersion?: string;
}

export function shouldShowWhatsNew(gate: WhatsNewGate): boolean {
  // New users get the regular tour instead — never stack both.
  if (gate.needsOnboarding) return false;
  const current = gate.currentVersion ?? WHATS_NEW_VERSION;
  if (!gate.seenVersion) return true; // updating from before this existed
  return compareVersions(gate.seenVersion, current) < 0;
}
