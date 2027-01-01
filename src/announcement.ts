// v0.5.6 announcement board structure.
//
// Deliberately NOT gated by a persisted "seen" flag (unlike the
// What's-new tour in whatsnew.ts): the board shows on every app
// launch while this release ships, closing it only hides it for
// the current session, and the small megaphone button in the rail
// reopens it any time. A later release replaces or removes this
// board instead of the user dismissing it forever.
//
// Copy lives in i18n.ts (EN/ID, follows the app UI language);
// this module only fixes the section/item order so the board can
// be unit-tested without the app: tests/announcement-board.test.mjs.
// The Android twin is AnnouncementBoard.kt — keep ids in sync.

export const ANNOUNCEMENT_VERSION = "0.5.6";

/** Community join link, opened in the system browser. */
export const ANNOUNCEMENT_JOIN_URL = "https://lynk.id/morphosis";

export interface AnnouncementItem {
  id: string;
  titleKey: string;
  bodyKey: string;
}

export interface AnnouncementSection {
  id: string;
  titleKey: string;
  items: AnnouncementItem[];
}

function item(id: string, key: string): AnnouncementItem {
  return { id, titleKey: `${key}Title`, bodyKey: `${key}Body` };
}

export const ANNOUNCEMENT_SECTIONS: AnnouncementSection[] = [
  {
    id: "v056",
    titleKey: "announcementSectionV056",
    items: [
      item("video-ledger-auto", "announcementVideoLedger"),
      item("downloads-page", "announcementDownloadsPage"),
      item("sweep-fixes", "announcementSweepFixes"),
    ],
  },
  {
    id: "v055",
    titleKey: "announcementSectionV055",
    items: [
      item("downloads-one-tap", "announcementOneTap"),
      item("fullscreen-chrome", "announcementFullscreenChrome"),
      item("low-end-perf", "announcementLowEndPerf"),
    ],
  },
  {
    id: "v054",
    titleKey: "announcementSectionV054",
    items: [
      item("downloads-fixed", "announcementDownloadsFixed"),
      item("space-loads", "announcementSpaceLoads"),
      item("voice-call-fixed", "announcementVoiceFixed"),
      item("keep-alive", "announcementKeepAlive"),
      item("session-transfer", "announcementSessionTransfer"),
      item("tour-placement", "announcementTourPlacement"),
      item("stale-waiting", "announcementStaleWaiting"),
    ],
  },
  {
    id: "room",
    titleKey: "announcementSectionRoom",
    items: [
      item("both-active", "announcementBothActive"),
      item("dm-roles-permissions", "announcementDmRoles"),
      item("commander", "announcementCommander"),
      item("auto-invite", "announcementAutoInvite"),
      item("generic-ai", "announcementGenericAi"),
      item("media", "announcementMedia"),
      item("import-export-invite", "announcementImportExport"),
      item("roomy-ui", "announcementRoomyUi"),
      item("schema-note", "announcementSchema"),
    ],
  },
  {
    id: "accounts-projects",
    titleKey: "announcementSectionAccounts",
    items: [
      item("folders", "announcementFolders"),
      item("project-meta", "announcementProjectMeta"),
      item("token-info", "announcementTokenInfo"),
    ],
  },
  {
    id: "connection-approvals",
    titleKey: "announcementSectionConnection",
    items: [
      item("no-vpn", "announcementNoVpn"),
      item("smart-approve", "announcementSmartApprove"),
      item("voice-call", "announcementVoiceCall"),
      item("no-freeze", "announcementNoFreeze"),
      item("linux-arm64", "announcementLinuxArm64"),
    ],
  },
  {
    id: "android-tour",
    titleKey: "announcementSectionAndroidTour",
    items: [
      item("android-fullscreen", "announcementAndroidFullscreen"),
      item("android-room-tab", "announcementAndroidRoom"),
      item("complete-tour", "announcementCompleteTour"),
    ],
  },
  {
    id: "open-source",
    titleKey: "announcementSectionOpenSource",
    items: [item("bring-your-own", "announcementBringYourOwn")],
  },
];
