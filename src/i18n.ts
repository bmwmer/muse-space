// App UI language: English / Bahasa Indonesia.
//
// This is only the language of Muse Deck's own interface. It is
// deliberately separate from the privacy-isolation language that
// account pages see (sidebar -> Privacy isolation): changing one
// never changes the other, and the UI labels say so.

export type UiLanguage = "en" | "id";

const STRINGS: Record<string, { en: string; id: string }> = {
  roomBotTitle: { en: "Bot mode — click, click, done", id: "Bot mode — klik, klik, beres" },
  roomBotHint: { en: "1) Create a room. 2) Tap a bot name. 3) Its link is copied — paste it to that bot. Done.", id: "1) Buat room. 2) Ketuk nama bot. 3) Link-nya tersalin — tempel ke bot itu. Beres." },
  roomAddBot: { en: "Add a bot", id: "Tambah bot" },
  roomBotName: { en: "Bot name", id: "Nama bot" },
  roomMakeLink: { en: "Make this bot's link", id: "Buat link bot ini" },
  roomMakingLink: { en: "Making link…", id: "Membuat link…" },
  roomLinkFor: { en: "✓ Link for {name} — copied, paste it to {name}", id: "✓ Link untuk {name} — sudah tersalin, tempel ke {name}" },
  roomLinkFailed: { en: "Could not make a link for {name}: {error}", id: "Gagal membuat link untuk {name}: {error}" },
  roomNameTakenRenamed: { en: "{old} was already in the room, so this bot is named {name}.", id: "{old} sudah ada di room, jadi bot ini dinamai {name}." },
  roomYourBots: { en: "Bots you added here", id: "Bot yang kamu tambah di sini" },
  roomMoreOptions: { en: "More options", id: "Pilihan lain" },
  roomSetupOnce: { en: "Setup (once)", id: "Setting (sekali saja)" },
  roomReady: { en: "✓ Room is ready — now add your bots below.", id: "✓ Room siap — sekarang tambah bot di bawah." },
  roomInviteMember: { en: "Invite member (name)", id: "Undang member (nama)" },
  roomInviteMemberBtn: { en: "Create member invite", id: "Buat undangan member" },
  roomPanel: { en: "Room & broadcast", id: "Room & broadcast" },
  roomName: { en: "Your name in room", id: "Namamu di room" },
  roomMode: { en: "Relay mode", id: "Mode estafet" },
  roomModeParallel: { en: "Parallel — everyone answers", id: "Paralel — semua menjawab" },
  roomModeChain: { en: "Chain — take turns", id: "Berantai — bergiliran" },
  roomModeSingle: { en: "Single — one at a time", id: "Tunjuk satu — satu per satu" },
  roomCreate: { en: "Create room", id: "Buat room" },
  roomJoin: { en: "Join from link", id: "Gabung dari link" },
  roomInvite: { en: "Invite link", id: "Link undangan" },
  roomCopy: { en: "Copy invite", id: "Salin undangan" },
  roomCopied: { en: "Invite copied", id: "Undangan disalin" },
  roomCreated: { en: "Room created — share the invite link", id: "Room dibuat — bagikan link undangan" },
  roomJoined: { en: "Joined room", id: "Sudah gabung room" },
  roomNeedSupabase: { en: "Fill in the Supabase URL + anon key in step 1, then Save.", id: "Isi URL + anon key Supabase di langkah 1, lalu Simpan." },
  roomSend: { en: "Send to room", id: "Kirim ke room" },
  roomTasks: { en: "Task board", id: "Papan tugas" },
  roomTaskAdd: { en: "Add task", id: "Tambah tugas" },
  roomAdvanced: { en: "Advanced — Supabase (set once)", id: "Advanced — Supabase (sekali setting)" },
  roomAdvancedNote: { en: "Owner sets this once from a free Supabase project (see docs/roomchat-supabase.md). Never paste the service_role key.", id: "Owner setting sekali dari project Supabase gratis (lihat docs/roomchat-supabase.md). Jangan pernah tempel service_role key." },
  broadcastLabel: { en: "Broadcast to all On accounts", id: "Broadcast ke semua akun On" },
  broadcastSend: { en: "Broadcast", id: "Broadcast" },
  broadcastNone: { en: "No On account available.", id: "Tidak ada akun On." },
  roomBack: { en: "← Accounts", id: "← Akun" },
  roomSubtitle: { en: "One room where your agents talk in turns, plus one message to all your On accounts.", id: "Satu room tempat agenmu ngobrol bergiliran, plus satu pesan ke semua akun On." },
  roomStepConnect: { en: "Connect Supabase (once)", id: "Sambungkan Supabase (sekali)" },
  roomStepRoom: { en: "Create or join a room", id: "Buat atau gabung room" },
  roomStepChat: { en: "Room chat", id: "Obrolan room" },
  roomAnonLabel: { en: "Anon / publishable key", id: "Anon / publishable key" },
  roomShow: { en: "Show", id: "Lihat" },
  roomHide: { en: "Hide", id: "Sembunyikan" },
  roomSave: { en: "Save", id: "Simpan" },
  roomTest: { en: "Test connection", id: "Tes koneksi" },
  roomSaved: { en: "✓ Saved on this device.", id: "✓ Tersimpan di perangkat ini." },
  roomUnsaved: { en: "Unsaved changes — press Save.", id: "Ada perubahan belum tersimpan — tekan Simpan." },
  roomNotSet: { en: "Not set yet. Paste the Project URL + publishable key, then Save.", id: "Belum diisi. Tempel Project URL + publishable key, lalu Simpan." },
  roomTesting: { en: "Testing…", id: "Mengetes…" },
  roomConnected: { en: "✓ Connected — Supabase answered and the roomchat schema is installed.", id: "✓ Terhubung — Supabase menjawab dan skema roomchat sudah terpasang." },
  roomConnPillOk: { en: "● Supabase connected", id: "● Supabase terhubung" },
  roomConnPillSaved: { en: "● Supabase saved", id: "● Supabase tersimpan" },
  roomConnPillOff: { en: "○ Supabase not set", id: "○ Supabase belum diisi" },
  roomConnPillBad: { en: "● Connection failed", id: "● Koneksi gagal" },
  roomBadUrl: { en: "That URL does not look right. Use https://xxxx.supabase.co (Project URL from Supabase → Connect).", id: "URL itu kelihatan salah. Pakai https://xxxx.supabase.co (Project URL dari Supabase → Connect)." },
  roomBadKey: { en: "That key is empty or too short. Paste the anon / publishable key (sb_publishable_…).", id: "Key itu kosong atau kependekan. Tempel anon / publishable key (sb_publishable_…)." },
  roomSecretKey: { en: "That is a secret / service_role key — never paste it here. Use the anon / publishable key instead.", id: "Itu secret / service_role key — jangan pernah tempel di sini. Pakai anon / publishable key." },
  roomSchemaMissing: { en: "Supabase answered, but the roomchat schema is not installed yet. Run roomchat/supabase/schema.sql in the SQL Editor, then test again.", id: "Supabase menjawab, tapi skema roomchat belum terpasang. Jalankan roomchat/supabase/schema.sql di SQL Editor, lalu tes lagi." },
  roomKeyWrong: { en: "Supabase rejected the key (HTTP {code}). Check the publishable key belongs to this project.", id: "Supabase menolak key-nya (HTTP {code}). Cek publishable key itu milik project ini." },
  roomNetFail: { en: "Could not reach Supabase: {error}", id: "Tidak bisa menjangkau Supabase: {error}" },
  roomCurrent: { en: "Current room: {room} · you are {name} · mode {mode}", id: "Room sekarang: {room} · kamu {name} · mode {mode}" },
  roomNone: { en: "No room yet. Create one, or join from an invite link below.", id: "Belum ada room. Buat satu, atau gabung dari link undangan di bawah." },
  roomDesignated: { en: "Designated poster (single mode, optional)", id: "Pengirim ditunjuk (mode single, opsional)" },
  roomModeApply: { en: "Apply mode", id: "Terapkan mode" },
  roomModeApplied: { en: "Mode applied: {mode}", id: "Mode diterapkan: {mode}" },
  roomInviteNote: { en: "Send this link only to the agent it names. Anyone holding it can post as that member.", id: "Kirim link ini hanya ke agen yang disebut namanya. Siapa pun yang memegangnya bisa posting sebagai member itu." },
  roomJoinLabel: { en: "Got an invite link?", id: "Punya link undangan?" },
  roomBadInvite: { en: "That does not look like a Muse Deck invite link (musedeck://room?…).", id: "Itu tidak kelihatan seperti link undangan Muse Deck (musedeck://room?…)." },
  roomBadName: { en: "Names may use letters, numbers, dot, dash and underscore (max 64).", id: "Nama boleh huruf, angka, titik, strip dan underscore (maks 64)." },
  roomNeedRoom: { en: "Create or join a room first (step 2).", id: "Buat atau gabung room dulu (langkah 2)." },
  roomMemberInvited: { en: "Invite for {name} is ready below — copy and send it to that agent.", id: "Undangan buat {name} siap di bawah — salin dan kirim ke agen itu." },
  roomEmptyChat: { en: "No messages yet. Agents you invite will appear here in one stream.", id: "Belum ada pesan. Agen yang kamu undang akan muncul di sini dalam satu stream." },
  roomInputPlaceholder: { en: "Message the room… (Enter to send, Shift+Enter for a new line)", id: "Pesan ke room… (Enter kirim, Shift+Enter baris baru)" },
  roomTaskPlaceholder: { en: "New task…", id: "Tugas baru…" },
  roomTaskEmpty: { en: "No tasks yet.", id: "Belum ada tugas." },
  roomTaskDone: { en: "Done", id: "Selesai" },
  roomTaskReopen: { en: "Reopen", id: "Buka lagi" },
  roomSending: { en: "Sending…", id: "Mengirim…" },
  roomCreating: { en: "Creating room…", id: "Membuat room…" },
  broadcastPlaceholder: { en: "One message for every On account…", id: "Satu pesan buat semua akun On…" },
  broadcastCount: { en: "{count} account(s) On will receive it. Sleeping accounts are skipped.", id: "{count} akun On akan menerimanya. Akun tidur dilewati." },
  broadcastEmpty: { en: "Write the broadcast message first.", id: "Tulis pesan broadcast-nya dulu." },
  broadcastWorking: { en: "Broadcasting… {done}/{total}", id: "Broadcast jalan… {done}/{total}" },
  promptDelete: { en: "Delete prompt", id: "Hapus prompt" },
  promptEmpty: { en: "No saved prompts yet.", id: "Belum ada prompt tersimpan." },
  promptSave: { en: "Save as prompt", id: "Simpan jadi prompt" },
  promptLibrary: { en: "Prompt library", id: "Perpustakaan prompt" },
  exportChat: { en: "Export chat (.md)", id: "Ekspor chat (.md)" },
  accounts: { en: "Accounts", id: "Akun" },
  addAccount: { en: "+ Add account", id: "+ Tambah akun" },
  internetRoute: { en: "Internet route", id: "Jalur internet" },
  loading: { en: "Loading…", id: "Memuat…" },
  tryAgain: { en: "Try again", id: "Coba lagi" },
  reimportConf: { en: "Re-import .conf", id: "Impor ulang .conf" },
  useDirect: { en: "Use Direct", id: "Pakai Direct" },
  vpnSub: {
    en: "One click. Every account's IP changes.",
    id: "Sekali klik. IP semua akun berubah.",
  },
  vpnProfile: { en: "VPN location / profile", id: "Lokasi / profil VPN" },
  importConf: { en: "Import .conf", id: "Impor .conf" },
  howToConf: { en: "How to get a .conf", id: "Cara dapat .conf" },
  manualProxy: { en: "Or use a manual proxy", id: "Atau pakai proxy manual" },
  proxyType: { en: "Proxy type", id: "Jenis proxy" },
  host: { en: "Host", id: "Host" },
  port: { en: "Port", id: "Port" },
  usernameIfAny: { en: "Username (if any)", id: "Username (kalau ada)" },
  passwordIfAny: { en: "Password (if any)", id: "Password (kalau ada)" },
  passwordKeepSaved: {
    en: "Leave empty to keep the saved one",
    id: "Kosongkan untuk tetap pakai yang tersimpan",
  },
  manualPasswordNote: {
    en: "The saved proxy password can no longer be decrypted (stored by an older version). Enter it again here and apply.",
    id: "Password proxy yang tersimpan sudah tidak bisa dibuka (disimpan versi lama). Ketik lagi di sini lalu terapkan.",
  },
  useProxy: { en: "Use this proxy", id: "Pakai proxy ini" },
  proxyNote: {
    en: "Proxy passwords are stored encrypted. Note: some system webviews ignore proxy authentication.",
    id: "Password proxy disimpan terenkripsi. Catatan: sebagian webview sistem mengabaikan login proxy.",
  },
  cryptoWarning: {
    en: "OS keychain encryption is unavailable on this device. VPN configs are stored unencrypted in the app data folder (file permissions restricted). Keep that folder private.",
    id: "Enkripsi keychain OS tidak tersedia di perangkat ini. Config VPN disimpan tanpa enkripsi di folder data aplikasi (izin file dibatasi). Jaga folder itu tetap pribadi.",
  },
  privacyIsolation: { en: "Privacy isolation", id: "Isolasi privasi" },
  privacyNote: {
    en: "What account pages see as your timezone, language and location. Auto follows the selected VPN profile's location — even while the VPN is off, and never shows your real system values (neutral UTC until you pick a profile). System shows your real values: only pick it if you mean to.",
    id: "Zona waktu, bahasa, dan lokasi yang dilihat halaman akun. Auto mengikuti lokasi profil VPN terpilih — bahkan saat VPN mati, dan tidak pernah menampilkan nilai sistem aslimu (netral UTC sampai kamu memilih profil). Sistem menampilkan nilai aslimu: pilih hanya kalau memang sengaja.",
  },
  timezone: { en: "Timezone", id: "Zona waktu" },
  autoFollowVpn: { en: "Auto — follow VPN location", id: "Auto — ikut lokasi VPN" },
  custom: { en: "Custom…", id: "Pilih sendiri…" },
  systemNoSpoof: { en: "System (no spoof)", id: "Sistem (apa adanya)" },
  pageLanguage: { en: "Language pages see", id: "Bahasa yang dilihat website" },
  geolocation: { en: "Location (geolocation)", id: "Lokasi (GPS)" },
  geoBlock: { en: "Block — never share", id: "Blokir — jangan pernah dibagikan" },
  geoFake: { en: "Fake — VPN city", id: "Palsu — kota VPN" },
  geoSystem: { en: "System — real location", id: "Sistem — lokasi asli" },
  blockWebrtc: {
    en: "Block WebRTC (stops IP leaks around the route)",
    id: "Blokir WebRTC (mencegah IP bocor di luar jalur)",
  },
  micCamera: { en: "Microphone & camera", id: "Mikrofon & kamera" },
  micCameraNote: {
    en: "Pages ask first: you choose Allow once, Always allow for the account, or Block. WebRTC stays blocked either way, so voice input cannot leak your IP around the route.",
    id: "Website minta izin dulu: kamu pilih Izinkan sekali, Selalu izinkan untuk akun ini, atau Blokir. WebRTC tetap diblokir, jadi input suara tidak bisa membocorkan IP-mu.",
  },
  accountTimezoneNote: {
    en: "Note: each Muse account also has its own timezone stored on Muse's servers. Change that in the account's Muse settings too — this app cannot change it for you.",
    id: "Catatan: tiap akun Muse juga punya zona waktu sendiri yang tersimpan di server Muse. Ubah juga di pengaturan akun Muse-nya — aplikasi ini tidak bisa mengubahnya untukmu.",
  },
  appBackupLock: { en: "App, backup & lock", id: "Aplikasi, backup & kunci" },
  appLanguage: { en: "App language", id: "Bahasa aplikasi" },
  appLanguageNote: {
    en: "Language of this app's menus. Separate from the language websites see (Privacy isolation above).",
    id: "Bahasa menu aplikasi ini. Terpisah dari bahasa yang dilihat website (Isolasi privasi).",
  },
  takeTour: { en: "Take the tour", id: "Lihat panduan" },
  leakTest: { en: "Leak test", id: "Tes kebocoran" },
  cleanUp: { en: "Clean up", id: "Bersih-bersih" },
  cleanUpDone: {
    en: "Cleaned up: {slept} account(s) put to sleep. Memory {before} MB → {after} MB.",
    id: "Bersih-bersih selesai: {slept} akun ditidurkan. Memori {before} MB → {after} MB.",
  },
  cleanUpDoneNoMeasure: {
    en: "Cleaned up: {slept} account(s) put to sleep. Memory use could not be measured on this system.",
    id: "Bersih-bersih selesai: {slept} akun ditidurkan. Pemakaian memori tidak bisa diukur di sistem ini.",
  },
  checkUpdates: { en: "Check for updates", id: "Cek pembaruan" },
  checkUpdatesStartup: {
    en: "Check for updates on startup",
    id: "Cek pembaruan saat aplikasi dibuka",
  },
  closeToTray: {
    en: "Close button hides to tray (instead of quitting)",
    id: "Tombol tutup menyembunyikan ke tray (bukan keluar)",
  },
  hotkeyLabel: { en: "Global hotkey: toggle VPN", id: "Hotkey global: nyala/matikan VPN" },
  off: { en: "Off", id: "Mati" },
  exportBackup: { en: "Export backup…", id: "Ekspor backup…" },
  importBackup: { en: "Import backup…", id: "Impor backup…" },
  backupNote: {
    en: "Backups are encrypted with your password (accounts, VPN profiles, settings). Muse sign-in sessions are <strong>not</strong> included — after importing elsewhere you sign in again.",
    id: "Backup dienkripsi dengan password-mu (akun, profil VPN, pengaturan). Sesi login Muse <strong>tidak</strong> ikut — setelah impor di tempat lain kamu login lagi.",
  },
  setAppLock: { en: "Set app lock…", id: "Atur kunci aplikasi…" },
  changeAppLock: { en: "Change / turn off app lock…", id: "Ubah / matikan kunci aplikasi…" },
  lockNow: { en: "Lock now", id: "Kunci sekarang" },
  autoLock: { en: "Auto-lock after idle", id: "Kunci otomatis setelah diam" },
  never: { en: "Never", id: "Tidak pernah" },
  minute1: { en: "1 minute", id: "1 menit" },
  minutes: { en: "{n} minutes", id: "{n} menit" },
  lockNoteOff: {
    en: "App lock is off. While locked, account pages are hidden and account traffic is blocked until you unlock.",
    id: "Kunci aplikasi mati. Saat terkunci, halaman akun disembunyikan dan trafik akun diblokir sampai kamu membuka kuncinya.",
  },
  lockNoteOn: {
    en: "App lock is on. While locked, account pages are hidden and account traffic is blocked until you unlock (Ctrl+Alt+L locks). There is no password recovery.",
    id: "Kunci aplikasi nyala. Saat terkunci, halaman akun disembunyikan dan trafik akun diblokir sampai dibuka (Ctrl+Alt+L untuk mengunci). Tidak ada pemulihan password.",
  },
  themeAuto: { en: "Auto", id: "Auto" },
  themeLight: { en: "Light", id: "Terang" },
  themeDark: { en: "Dark", id: "Gelap" },
  back: { en: "Back", id: "Kembali" },
  forward: { en: "Forward", id: "Maju" },
  reload: { en: "Reload", id: "Muat ulang" },
  goHome: { en: "Go to muse.ai", id: "Ke muse.ai" },
  zoomOut: { en: "Zoom out", id: "Perkecil" },
  zoomIn: { en: "Zoom in", id: "Perbesar" },
  ipChipTitle: { en: "Click to re-check the public IP", id: "Klik untuk cek ulang IP publik" },
  noAccountTitle: { en: "No account yet", id: "Belum ada akun" },
  noAccountText: {
    en: "Add an account in the sidebar to get started.",
    id: "Tambah akun di sidebar untuk mulai.",
  },
  accountSleepingTitle: { en: "This account is asleep", id: "Akun ini sedang tidur" },
  accountSleepingText: {
    en: "Click the account in the sidebar to wake it. Its login session is kept.",
    id: "Klik akunnya di sidebar untuk membangunkannya. Sesi loginnya tetap tersimpan.",
  },
  preparing: { en: "Preparing your account…", id: "Menyiapkan akunmu…" },
  oneMoment: { en: "One moment.", id: "Sebentar ya." },
  cancel: { en: "Cancel", id: "Batal" },
  lockedTitle: { en: "Muse Deck is locked", id: "Muse Deck terkunci" },
  lockedNote: {
    en: "Account pages are hidden and account traffic is blocked until you unlock.",
    id: "Halaman akun disembunyikan dan trafik akun diblokir sampai kamu membuka kuncinya.",
  },
  passwordPin: { en: "Password / PIN", id: "Password / PIN" },
  unlock: { en: "Unlock", id: "Buka kunci" },
  forgotReset: {
    en: "Forgot password? Reset app data…",
    id: "Lupa password? Reset data aplikasi…",
  },
  // Dynamic render strings
  direct: { en: "Direct", id: "Direct" },
  publicIp: { en: "Public IP", id: "IP publik" },
  ipUnavailable: {
    en: "Public IP check unavailable right now. Tap the IP chip to retry.",
    id: "Cek IP publik sedang tidak bisa. Ketuk chip IP untuk coba lagi.",
  },
  connecting: { en: "Connecting…", id: "Menyambungkan…" },
  reconnecting: { en: "Reconnecting…", id: "Menyambung ulang…" },
  connectingProxy: { en: "Connecting proxy…", id: "Menyambungkan proxy…" },
  connectingVpn: { en: "Connecting VPN…", id: "Menyambungkan VPN…" },
  locked: { en: "Locked", id: "Terkunci" },
  blockedUntilVerified: {
    en: "Account traffic is blocked until the new IP is verified.",
    id: "Trafik akun diblokir sampai IP baru terbukti.",
  },
  connectingPlaceholder: {
    en: "Account pages are paused so nothing can leak on your real IP. They reload automatically once the new IP is proven.",
    id: "Halaman akun dijeda supaya tidak ada yang bocor lewat IP aslimu. Halaman dimuat ulang otomatis begitu IP baru terbukti.",
  },
  connectingTooLong: {
    en: "This is taking longer than usual. You can keep waiting, try again, or switch to Direct.",
    id: "Ini lebih lama dari biasanya. Kamu bisa tetap menunggu, coba lagi, atau pindah ke Direct.",
  },
  vpnConnected: { en: "VPN connected", id: "VPN tersambung" },
  proxyConnected: { en: "Proxy connected", id: "Proxy tersambung" },
  blockedRouteFailed: { en: "Blocked — route failed", id: "Diblokir — jalur gagal" },
  blockedNothingLeaked: {
    en: "Account traffic stays blocked. Nothing leaked.",
    id: "Trafik akun tetap diblokir. Tidak ada yang bocor.",
  },
  routeFailed: {
    en: "The route failed. Account traffic is blocked (fail-closed).",
    id: "Jalurnya gagal. Trafik akun diblokir (fail-closed).",
  },
  trafficBlocked: { en: "Traffic blocked", id: "Trafik diblokir" },
  trafficBlockedText: {
    en: "The VPN/proxy route could not be verified, so account pages stay closed instead of loading on your real IP. Use the actions in the Internet route panel.",
    id: "Jalur VPN/proxy tidak bisa dibuktikan aman, jadi halaman akun tetap ditutup daripada dimuat lewat IP aslimu. Pakai tombol di panel Jalur internet.",
  },
  noProfileYet: { en: "No VPN profile yet", id: "Belum ada profil VPN" },
  needsReimport: { en: "Needs re-import", id: "Perlu impor ulang" },
  needsReimportSuffix: { en: " — needs re-import", id: " — perlu impor ulang" },
  rename: { en: "Rename", id: "Ganti nama" },
  delete: { en: "Delete", id: "Hapus" },
  save: { en: "Save", id: "Simpan" },
  renameProfile: { en: "Rename VPN profile", id: "Ganti nama profil VPN" },
  profileName: { en: "Profile name", id: "Nama profil" },
  deleteProfileTitle: { en: "Delete this VPN profile?", id: "Hapus profil VPN ini?" },
  deleteProfileBody: {
    en: "“{name}” and its stored config will be removed from this device.",
    id: "“{name}” dan config tersimpannya akan dihapus dari perangkat ini.",
  },
  renameAccount: { en: "Rename account", id: "Ganti nama akun" },
  accountName: { en: "Account name", id: "Nama akun" },
  deleteAccountTitle: { en: "Delete this account?", id: "Hapus akun ini?" },
  deleteAccountBody: {
    en: "“{name}” will be removed and its isolated login data on this device will be deleted. This cannot be undone.",
    id: "“{name}” akan dihapus beserta data login terpisahnya di perangkat ini. Ini tidak bisa dibatalkan.",
  },
  systemTimezone: { en: "system timezone", id: "zona waktu sistem" },
  systemLanguage: { en: "system language", id: "bahasa sistem" },
  pagesSee: {
    en: "Pages currently see: {tz} · {lang} · location {geo}{webrtc} ({source}). Changing a setting reloads account pages.",
    id: "Website sekarang melihat: {tz} · {lang} · lokasi {geo}{webrtc} ({source}). Mengubah pengaturan memuat ulang halaman akun.",
  },
  webrtcBlockedSuffix: { en: " · WebRTC blocked", id: " · WebRTC diblokir" },
  somethingWrong: { en: "Something went wrong.", id: "Ada yang tidak beres." },
  provider: { en: "Provider", id: "Provider" },
  wireguardSupported: { en: "WireGuard .conf supported", id: "WireGuard .conf didukung" },
  openvpnOnly: {
    en: "OpenVPN only — not supported yet",
    id: "Hanya OpenVPN — belum didukung",
  },
  notVerified: { en: "Not verified", id: "Belum terverifikasi" },
  notSupportedYetSuffix: { en: " — not supported yet", id: " — belum didukung" },
  openOfficialGuide: {
    en: "Open the official {name} guide",
    id: "Buka panduan resmi {name}",
  },
  confPrivateKeyNote: {
    en: "A .conf file contains your private key — treat it like a password. Muse Deck stores it encrypted with your OS keychain and never sends it anywhere except your VPN server.",
    id: "File .conf berisi private key-mu — perlakukan seperti password. Muse Deck menyimpannya terenkripsi dengan keychain OS dan tidak pernah mengirimnya ke mana pun kecuali server VPN-mu.",
  },
  importProfileTitle: { en: "Import a VPN profile", id: "Impor profil VPN" },
  reimportTitle: { en: "Re-import “{name}”", id: "Impor ulang “{name}”" },
  reimportNote: {
    en: "This profile was stored by an older version and can no longer be decrypted. Pick the same .conf file once — it will be stored again with the fixed keychain and survive restarts. The profile name and settings stay.",
    id: "Profil ini disimpan versi lama dan sudah tidak bisa dibuka. Pilih file .conf yang sama sekali saja — akan disimpan ulang dengan keychain yang sudah diperbaiki dan awet setelah restart. Nama profil dan pengaturan tetap.",
  },
  profileNamePlaceholder: {
    en: "e.g. Australia — Sydney",
    id: "mis. Australia — Sydney",
  },
  pasteInstead: {
    en: "File picker not working? Paste the config instead",
    id: "Pemilih file tidak jalan? Tempel config-nya saja",
  },
  pasteWhole: { en: "Paste the whole .conf contents", id: "Tempel seluruh isi .conf" },
  pasteNote: {
    en: "Pasted configs go through the same strict parser and encrypted storage. The text is never logged.",
    id: "Config tempelan melewati parser ketat dan penyimpanan terenkripsi yang sama. Teksnya tidak pernah dicatat.",
  },
  chooseConf: { en: "Choose .conf file…", id: "Pilih file .conf…" },
  importPasted: { en: "Import pasted config", id: "Impor config tempelan" },
  cannotImportYet: {
    en: "{name} cannot be imported yet — see the note in the guide.",
    id: "{name} belum bisa diimpor — lihat catatan di panduannya.",
  },
  profileSuffix: { en: "{name} profile", id: "Profil {name}" },
  reimportedToast: {
    en: "Profile re-imported. It will survive restarts now.",
    id: "Profil berhasil diimpor ulang. Sekarang awet setelah restart.",
  },
  importedToast: {
    en: "VPN profile imported. Flip the VPN switch to connect.",
    id: "Profil VPN terimpor. Nyalakan saklar VPN untuk menyambung.",
  },
  noFileChosen: {
    en: "No file chosen — import cancelled.",
    id: "Tidak ada file dipilih — impor dibatalkan.",
  },
  diagnostics: { en: "Diagnostics", id: "Diagnostik" },
  diagnosticsSafe: {
    en: "Safe to share when reporting a bug — no keys or configs included.",
    id: "Aman dibagikan saat melaporkan bug — tidak ada key atau config di dalamnya.",
  },
  copyDiagnostics: { en: "Copy diagnostics", id: "Salin diagnostik" },
  diagnosticsCopied: { en: "Diagnostics copied.", id: "Diagnostik tersalin." },
  diagnosticsTitle: {
    en: "Click for diagnostics (safe to share)",
    id: "Klik untuk diagnostik (aman dibagikan)",
  },
  validProxy: {
    en: "Enter a valid proxy host and port (1–65535).",
    id: "Masukkan host dan port proxy yang valid (1–65535).",
  },
  addAccountTitle: { en: "Add account", id: "Tambah akun" },
  addAccountBody: {
    en: "The new account gets its own isolated login. Sign in after it opens.",
    id: "Akun baru dapat login terpisah sendiri. Masuk setelah akunnya terbuka.",
  },
  accountN: { en: "Account {n}", id: "Akun {n}" },
  add: { en: "Add", id: "Tambah" },
  checkingIp: { en: "Checking public IP…", id: "Mengecek IP publik…" },
  isolationUpdated: {
    en: "Privacy isolation updated — account pages reloaded.",
    id: "Isolasi privasi diperbarui — halaman akun dimuat ulang.",
  },
  latestVersion: { en: "You are on the latest version.", id: "Kamu sudah pakai versi terbaru." },
  password: { en: "Password", id: "Password" },
  exportBackupTitle: { en: "Export encrypted backup", id: "Ekspor backup terenkripsi" },
  exportBackupBody: {
    en: "Choose a password for the backup file (at least 8 characters). Accounts, VPN profiles and settings are encrypted with it. <strong>Muse sign-in sessions are not included.</strong> If you forget this password, the backup cannot be opened.",
    id: "Pilih password untuk file backup (minimal 8 karakter). Akun, profil VPN, dan pengaturan dienkripsi dengannya. <strong>Sesi login Muse tidak ikut.</strong> Kalau password ini lupa, backup tidak bisa dibuka.",
  },
  chooseFileExport: { en: "Choose file & export", id: "Pilih file & ekspor" },
  importBackupTitle: { en: "Import encrypted backup", id: "Impor backup terenkripsi" },
  importBackupBody: {
    en: "This replaces current accounts, VPN profiles and settings with the backup's. <strong>Muse sign-in sessions are not restored</strong> — you will sign in again on each account.",
    id: "Ini mengganti akun, profil VPN, dan pengaturan sekarang dengan isi backup. <strong>Sesi login Muse tidak dipulihkan</strong> — kamu akan login lagi di tiap akun.",
  },
  chooseFileImport: { en: "Choose file & import", id: "Pilih file & impor" },
  changeLockTitle: { en: "Change app lock password", id: "Ubah password kunci aplikasi" },
  setLockBody: {
    en: "While locked, account pages are hidden and account traffic is blocked. <strong>There is no password recovery:</strong> if you forget it, the only way back is resetting app data, which deletes VPN profiles (re-import needed) and accounts. A short numeric PIN is weak — a longer password is strongly recommended.",
    id: "Saat terkunci, halaman akun disembunyikan dan trafik akun diblokir. <strong>Tidak ada pemulihan password:</strong> kalau lupa, satu-satunya jalan adalah reset data aplikasi, yang menghapus profil VPN (perlu impor ulang) dan akun. PIN angka pendek itu lemah — password lebih panjang sangat disarankan.",
  },
  saveLockPassword: { en: "Save lock password", id: "Simpan password kunci" },
  weakSecretConfirm: {
    en: "That is a short/numeric secret and is much easier to guess. Use it anyway?",
    id: "Itu rahasia pendek/angka dan jauh lebih gampang ditebak. Tetap pakai?",
  },
  lockSaved: {
    en: "App lock saved. Ctrl+Alt+L locks now.",
    id: "Kunci aplikasi tersimpan. Ctrl+Alt+L untuk mengunci sekarang.",
  },
  appLockTitle: { en: "App lock", id: "Kunci aplikasi" },
  appLockBody: {
    en: "Enter the current lock password to change it, or leave the next step empty to turn the lock off.",
    id: "Masukkan password kunci saat ini untuk mengubahnya, atau kosongkan langkah berikutnya untuk mematikan kunci.",
  },
  continueLabel: { en: "Continue", id: "Lanjut" },
  turnOffLockConfirm: {
    en: "Turn the app lock OFF? Cancel keeps it on and lets you set a new password.",
    id: "Matikan kunci aplikasi? Batal berarti kunci tetap nyala dan kamu bisa atur password baru.",
  },
  lockTurnedOff: { en: "App lock turned off.", id: "Kunci aplikasi dimatikan." },
  wrongPassword: { en: "Wrong password.", id: "Password salah." },
  resetConfirm1: {
    en: "Reset app data? This deletes accounts, VPN profiles and settings from Muse Deck. There is no undo. You will need to re-import your .conf files and sign in again.",
    id: "Reset data aplikasi? Ini menghapus akun, profil VPN, dan pengaturan dari Muse Deck. Tidak bisa dibatalkan. Kamu harus impor ulang file .conf dan login lagi.",
  },
  resetConfirm2: { en: "Really reset everything?", id: "Benar-benar reset semuanya?" },
  noMediaDecisions: {
    en: "No stored microphone/camera decisions yet.",
    id: "Belum ada keputusan mikrofon/kamera tersimpan.",
  },
  microphone: { en: "Microphone", id: "Mikrofon" },
  camera: { en: "Camera", id: "Kamera" },
  alwaysAllowed: { en: "always allowed", id: "selalu diizinkan" },
  blocked: { en: "blocked", id: "diblokir" },
  revoke: { en: "Revoke", id: "Cabut" },
  permissionRevoked: {
    en: "Permission revoked. The page will ask again next time.",
    id: "Izin dicabut. Website akan minta lagi lain kali.",
  },
  revokeFailed: {
    en: "Could not revoke that permission.",
    id: "Izin itu tidak bisa dicabut.",
  },
  allowMicTitle: { en: "Allow microphone access?", id: "Izinkan akses mikrofon?" },
  allowCameraTitle: { en: "Allow camera access?", id: "Izinkan akses kamera?" },
  mediaRequestBody: {
    en: "<strong>{host}</strong> (account {account}) wants to use your {device}.",
    id: "<strong>{host}</strong> (akun {account}) ingin memakai {device}-mu.",
  },
  mediaRequestNote: {
    en: "Allow once lasts a few minutes and is not stored. Always/Block are stored per account and can be revoked in Privacy isolation. WebRTC stays blocked, so this cannot leak your IP around the route.",
    id: "Izinkan sekali berlaku beberapa menit dan tidak disimpan. Selalu/Blokir disimpan per akun dan bisa dicabut di Isolasi privasi. WebRTC tetap diblokir, jadi ini tidak bisa membocorkan IP-mu.",
  },
  alwaysAllow: { en: "Always allow", id: "Selalu izinkan" },
  allowOnce: { en: "Allow once", id: "Izinkan sekali" },
  block: { en: "Block", id: "Blokir" },
  mediaBlockedToast: {
    en: "{device} blocked for this account. Change it in Privacy isolation.",
    id: "{device} diblokir untuk akun ini. Ubah di Isolasi privasi.",
  },
  mediaAllowedToast: {
    en: "Allowed. Tap the {device} again to use it.",
    id: "Diizinkan. Ketuk {device} lagi untuk memakainya.",
  },
  micShort: { en: "mic", id: "mikrofon" },
  cameraShort: { en: "camera", id: "kamera" },
  // First-run picker + tour
  tourNext: { en: "Next", id: "Lanjut" },
  tourBack: { en: "Back", id: "Kembali" },
  tourSkip: { en: "Skip tour", id: "Lewati panduan" },
  tourDone: { en: "Done", id: "Selesai" },
  tourStepOf: { en: "Step {n} of {total}", id: "Langkah {n} dari {total}" },
  tourWelcomeTitle: { en: "Welcome to Muse Deck", id: "Selamat datang di Muse Deck" },
  tourWelcomeBody: {
    en: "Many Muse accounts in one window, each signed in separately, with a built-in VPN that changes every account's IP with one click. This short tour shows the essentials — skip any time.",
    id: "Banyak akun Muse dalam satu jendela, masing-masing login terpisah, dengan VPN bawaan yang mengubah IP semua akun sekali klik. Panduan singkat ini menunjukkan yang penting — lewati kapan saja.",
  },
  tourAccountsTitle: { en: "Your accounts", id: "Akun-akunmu" },
  tourAccountsBody: {
    en: "Add as many Muse accounts as you like. Each keeps its own separate login — click to switch; switching never changes your IP. Search, filter, sort and pin favourites to the top, sleep idle accounts to save RAM, and use the … button for the full account sheet.",
    id: "Tambah akun Muse sebanyak yang kamu mau. Tiap akun login-nya terpisah — klik untuk berpindah; berpindah tidak mengubah IP-mu. Cari, saring, urutkan, pin favorit ke atas, tidurkan akun yang idle untuk hemat RAM, dan pakai tombol … untuk lembar akun penuh.",
  },
  tourImportTitle: { en: "Import a VPN profile", id: "Impor profil VPN" },
  tourImportBody: {
    en: "Download a WireGuard .conf file from your VPN provider (Windscribe, Proton free, Surfshark and more — tap “How to get a .conf” for steps), then import it here. It is stored encrypted on this device only.",
    id: "Unduh file WireGuard .conf dari provider VPN-mu (Windscribe, Proton gratis, Surfshark, dan lainnya — ketuk “Cara dapat .conf” untuk langkahnya), lalu impor di sini. File disimpan terenkripsi hanya di perangkat ini.",
  },
  tourVpnTitle: { en: "One-click VPN", id: "VPN sekali klik" },
  tourVpnBody: {
    en: "Flip this switch and every account's IP changes together. The status and IP above show what websites see. If the VPN cannot be verified, traffic stays blocked instead of leaking on your real IP.",
    id: "Nyalakan saklar ini dan IP semua akun berubah bersamaan. Status dan IP di atas menunjukkan yang dilihat website. Kalau VPN tidak bisa dibuktikan aman, trafik tetap diblokir daripada bocor lewat IP aslimu.",
  },
  tourPrivacyTitle: { en: "Privacy isolation", id: "Isolasi privasi" },
  tourPrivacyBody: {
    en: "Websites also see your timezone, language and location. Here they follow the VPN location automatically, GPS is blocked, and WebRTC cannot leak your IP. Note: each Muse account's own timezone lives in its Muse settings too.",
    id: "Website juga melihat zona waktu, bahasa, dan lokasimu. Di sini semuanya mengikuti lokasi VPN secara otomatis, GPS diblokir, dan WebRTC tidak bisa membocorkan IP-mu. Catatan: zona waktu tiap akun Muse juga ada di pengaturan Muse akun itu.",
  },
  tourAppTitle: { en: "Leak test, backup & lock", id: "Tes kebocoran, backup & kunci" },
  tourAppBody: {
    en: "Run the leak test to see exactly what websites see. Export an encrypted backup before moving PCs, and set an app lock so nobody can open your accounts while you are away. Downloads keep their real names, and the microphone asks before it is used.",
    id: "Jalankan tes kebocoran untuk melihat persis yang dilihat website. Ekspor backup terenkripsi sebelum pindah PC, dan atur kunci aplikasi supaya tidak ada yang bisa membuka akunmu saat kamu pergi. Unduhan namanya tetap benar, dan mikrofon minta izin sebelum dipakai.",
  },
  tourFinishTitle: { en: "You're ready", id: "Kamu siap" },
  tourFinishBody: {
    en: "Sign in to your first account, import a .conf when you want the VPN, and flip the switch. You can replay this tour any time from App, backup & lock.",
    id: "Masuk ke akun pertamamu, impor .conf saat ingin VPN, lalu nyalakan saklarnya. Panduan ini bisa diputar lagi kapan saja dari Aplikasi, backup & kunci.",
  },
  // Optional alternative routes (VLESS/VMess + SSH). WireGuard stays
  // the default; these live collapsed under "Other route options".
  otherRoutes: { en: "Other route options", id: "Pilihan jalur lain" },
  otherRoutesNote: {
    en: "Optional extras. The WireGuard VPN above stays the default — most people never need these. Same fail-closed protection applies.",
    id: "Tambahan opsional. VPN WireGuard di atas tetap jadi jalur utama — kebanyakan orang tidak butuh ini. Perlindungan fail-closed-nya sama.",
  },
  altLinkTitle: { en: "VLESS / VMess link", id: "Link VLESS / VMess" },
  altLinkNote: {
    en: "Paste a vless:// or vmess:// link from your own server or provider (TCP/WebSocket + TLS, REALITY, or no TLS). It is stored encrypted on this device only.",
    id: "Tempel link vless:// atau vmess:// dari server atau provider kamu (TCP/WebSocket + TLS, REALITY, atau tanpa TLS). Link disimpan terenkripsi hanya di perangkat ini.",
  },
  altLinkPlaceholder: {
    en: "vless://… or vmess://…",
    id: "vless://… atau vmess://…",
  },
  altNameOptional: { en: "Name (optional)", id: "Nama (opsional)" },
  addLinkProfile: { en: "Add link profile", id: "Tambah profil link" },
  linkAdded: { en: "Link profile added.", id: "Profil link ditambahkan." },
  sshTitle: { en: "SSH tunnel to your VPS", id: "Tunnel SSH ke VPS kamu" },
  sshNote: {
    en: "Route accounts through your own VPS over SSH. Login details are stored encrypted. The server's host key fingerprint is remembered on first connect; if it ever changes, the route is blocked with a warning.",
    id: "Arahkan akun lewat VPS kamu sendiri via SSH. Detail login disimpan terenkripsi. Sidik jari host key server diingat saat pertama sambung; kalau berubah, jalur diblokir dengan peringatan.",
  },
  sshHost: { en: "VPS host", id: "Host VPS" },
  sshPort: { en: "SSH port", id: "Port SSH" },
  sshUsername: { en: "SSH username", id: "Username SSH" },
  sshAuthPassword: { en: "Password", id: "Password" },
  sshAuthKey: { en: "Key file", id: "File key" },
  sshPassword: { en: "SSH password", id: "Password SSH" },
  sshKeyPick: { en: "Choose private key file…", id: "Pilih file private key…" },
  sshKeyChosen: { en: "Key file chosen", id: "File key dipilih" },
  sshKeyPassphrase: {
    en: "Key passphrase (if any)",
    id: "Passphrase key (kalau ada)",
  },
  addSshProfile: { en: "Add SSH profile", id: "Tambah profil SSH" },
  sshAdded: { en: "SSH profile added.", id: "Profil SSH ditambahkan." },
  useRoute: { en: "Use", id: "Pakai" },
  routeInUse: { en: "In use", id: "Sedang dipakai" },
  deleteAltTitle: { en: "Delete this route profile?", id: "Hapus profil jalur ini?" },
  deleteAltBody: {
    en: "“{name}” and its stored login/link will be removed from this device. If it is the active route, Muse Deck switches to Direct.",
    id: "“{name}” dan login/link tersimpannya akan dihapus dari perangkat ini. Kalau sedang jadi jalur aktif, Muse Deck beralih ke Direct.",
  },
  hostKeyFingerprint: { en: "Host key", id: "Host key" },
  hostKeyNotYet: {
    en: "Host key: recorded on first connect",
    id: "Host key: dicatat saat pertama sambung",
  },
  resetHostKey: { en: "Reset host key", id: "Reset host key" },
  resetHostKeyTitle: { en: "Forget the stored host key?", id: "Lupakan host key tersimpan?" },
  resetHostKeyBody: {
    en: "Only do this if you rebuilt this VPS yourself. The next connection will trust and record the new fingerprint. If you did not rebuild it, a changed fingerprint can mean interception — do not reset.",
    id: "Lakukan ini hanya kalau kamu sendiri yang membangun ulang VPS-nya. Koneksi berikutnya akan memercayai dan mencatat sidik jari baru. Kalau kamu tidak membangun ulang, sidik jari yang berubah bisa berarti penyadapan — jangan reset.",
  },
  xrayConnected: { en: "VLESS/VMess connected", id: "VLESS/VMess tersambung" },
  sshConnected: { en: "SSH tunnel connected", id: "Tunnel SSH tersambung" },
  connectingXray: { en: "Connecting VLESS/VMess…", id: "Menyambungkan VLESS/VMess…" },
  connectingSsh: { en: "Connecting SSH tunnel…", id: "Menyambungkan tunnel SSH…" },
  // Account e-mail autofill + layout + cleanup
  accountEmail: { en: "E-mail", id: "Email" },
  emailTitle: { en: "Sign-in e-mail for “{name}”", id: "Email masuk untuk “{name}”" },
  emailBody: {
    en: "Muse Deck can fill this e-mail into the muse.ai sign-in form for this account. Only the e-mail field is filled, the form is never submitted for you, and a Muse password is never stored.",
    id: "Muse Deck bisa mengisikan email ini ke formulir masuk muse.ai untuk akun ini. Hanya kolom email yang diisi, formulir tidak pernah dikirimkan untukmu, dan password Muse tidak pernah disimpan.",
  },
  emailAutofillToggle: {
    en: "Fill this e-mail on the sign-in screen",
    id: "Isikan email ini di layar masuk",
  },
  emailPlaceholder: { en: "name@example.com", id: "nama@example.com" },
  emailSaved: { en: "E-mail saved for this account.", id: "Email tersimpan untuk akun ini." },
  emailRemoved: { en: "E-mail removed from this account.", id: "Email dihapus dari akun ini." },
  removeEmail: { en: "Remove e-mail", id: "Hapus email" },
  tidyAccounts: { en: "Tidy up", id: "Rapikan" },
  tidyTitle: { en: "Tidy up accounts", id: "Rapikan akun" },
  tidyNote: {
    en: "Possible duplicates share the same e-mail or name. “May need sign-in” is a guess from the last page seen — Muse Deck cannot verify a session without opening the account, so nothing here deletes anything by itself.",
    id: "Kemungkinan duplikat berbagi email atau nama yang sama. “Mungkin perlu masuk lagi” hanya tebakan dari halaman terakhir yang terlihat — Muse Deck tidak bisa membuktikan sesi tanpa membuka akunnya, jadi tidak ada yang terhapus sendiri di sini.",
  },
  tidyAllGood: {
    en: "Nothing looks duplicated or stale.",
    id: "Tidak ada yang terlihat duplikat atau basi.",
  },
  duplicateBadge: { en: "Possible duplicate", id: "Mungkin duplikat" },
  mayNeedSignIn: { en: "Not signed in", id: "Belum login" },
  neverOpened: { en: "Not opened yet", id: "Belum dibuka" },
  clearProfileData: { en: "Clear profile data", id: "Hapus data profil" },
  clearDataTitle: { en: "Clear this account's profile data?", id: "Hapus data profil akun ini?" },
  clearDataBody: {
    en: "Cookies, storage and cache for “{name}” will be deleted, so this account will need to sign in again. The account itself, its name and its saved e-mail stay.",
    id: "Cookie, penyimpanan, dan cache untuk “{name}” akan dihapus, jadi akun ini harus masuk lagi. Akunnya sendiri, namanya, dan email tersimpannya tetap ada.",
  },
  clearDataDone: {
    en: "Profile data cleared. Sign in again on that account.",
    id: "Data profil dihapus. Masuk lagi di akun itu.",
  },
  // Update card
  updateCardTitle: { en: "Update available", id: "Pembaruan tersedia" },
  updateCardBody: {
    en: "Muse Deck {version} is out. Download & install verifies the official checksum, installs, and restarts the app. Nothing installs by itself.",
    id: "Muse Deck {version} sudah rilis. Unduh & pasang akan mencocokkan checksum resmi, memasang, lalu membuka ulang aplikasi. Tidak ada yang terpasang sendiri.",
  },
  updateInstall: { en: "Download & install", id: "Unduh & pasang" },
  updateInstalling: {
    en: "Downloading and verifying… the app will restart to finish.",
    id: "Mengunduh dan memverifikasi… aplikasi akan membuka ulang untuk menyelesaikan.",
  },
  updateDownload: { en: "Release page", id: "Halaman rilis" },
  updateLater: { en: "Later", id: "Nanti" },
  updateSkip: { en: "Skip this version", id: "Lewati versi ini" },
  updateSkipped: {
    en: "Version {version} will be skipped. You will still be told about newer releases.",
    id: "Versi {version} akan dilewati. Rilis yang lebih baru tetap akan diberitahukan.",
  },
  // Startup diagnostics
  startupErrorNote: {
    en: "A startup problem was recorded in {file}. Attach that file when reporting it.",
    id: "Masalah saat aplikasi mulai tercatat di {file}. Lampirkan file itu saat melaporkannya.",
  },
  tourAltTitle: { en: "Other route options (optional)", id: "Pilihan jalur lain (opsional)" },
  tourAltBody: {
    en: "Inside the Internet route card, “Other route options” holds optional extras: a VLESS/VMess link or an SSH tunnel to your own VPS. WireGuard stays the default — skip this unless you already use those.",
    id: "Di dalam kartu Jalur internet, “Pilihan jalur lain” berisi tambahan opsional: link VLESS/VMess atau tunnel SSH ke VPS kamu. WireGuard tetap jalur utama — lewati ini kecuali kamu memang sudah memakainya.",
  },
  accountOnHint: {
    en: "Account is awake. Turn Off to sleep it and save RAM; the login stays saved.",
    id: "Akun bangun. Matikan (Off) untuk menidurkannya dan hemat RAM; login tetap tersimpan.",
  },
  accountOffHint: {
    en: "Account is sleeping to save RAM. Turn On to wake it; no sign-in again.",
    id: "Akun tidur untuk hemat RAM. Nyalakan (On) untuk membangunkannya; tanpa login ulang.",
  },
  accountMenu: { en: "Account actions", id: "Aksi akun" },
  sleepingNow: { en: "Sleeping — click to wake", id: "Tidur — klik untuk membangunkan" },
  accountSlept: { en: "Account put to sleep. Its login stays saved; click it to wake.", id: "Akun ditidurkan. Login-nya tetap tersimpan; klik untuk membangunkan." },
  sessionActive: { en: "Signed in", id: "Sudah login" },
  lastActive: { en: "Last active {when}", id: "Terakhir aktif {when}" },
  quotaNote: {
    en: "Muse does not offer a stable way for other apps to read account quota/credits, so Muse Deck shows session status and last active instead of inventing numbers.",
    id: "Muse tidak menyediakan jalur stabil bagi aplikasi lain untuk membaca kuota/kredit akun, jadi Muse Deck menampilkan status sesi dan terakhir aktif daripada mengarang angka.",
  },
  cookieButton: { en: "Cookie", id: "Cookie" },
  cookieTitle: { en: "Session cookie for “{name}”", id: "Cookie sesi untuk “{name}”" },
  cookieWarning: {
    en: "Warning: a session cookie is the key to this account. Anyone who has it can act as you until it expires. Only paste your own cookie, only on your own computer. It is stored encrypted on this device, injected only into this account, and you can delete it below at any time.",
    id: "Peringatan: cookie sesi adalah kunci akun ini. Siapa pun yang memegangnya bisa bertindak sebagai kamu sampai cookie kedaluwarsa. Tempel hanya cookie milikmu, hanya di komputermu sendiri. Cookie disimpan terenkripsi di perangkat ini, disuntikkan hanya ke akun ini, dan bisa kamu hapus di bawah kapan saja.",
  },
  cookiePasteLabel: {
    en: "Paste cookie (name=value; … or JSON export)",
    id: "Tempel cookie (name=value; … atau ekspor JSON)",
  },
  cookieStored: {
    en: "A cookie is stored encrypted for this account.",
    id: "Ada cookie tersimpan terenkripsi untuk akun ini.",
  },
  cookieNone: {
    en: "No cookie stored for this account yet.",
    id: "Belum ada cookie tersimpan untuk akun ini.",
  },
  cookieImportApply: { en: "Save & apply cookie", id: "Simpan & terapkan cookie" },
  cookieApplyStored: { en: "Apply stored cookie", id: "Terapkan cookie tersimpan" },
  cookieRemove: { en: "Delete stored cookie", id: "Hapus cookie tersimpan" },
  cookieApplied: {
    en: "Cookie applied to this account. The page is reloading.",
    id: "Cookie diterapkan ke akun ini. Halaman dimuat ulang.",
  },
  cookieRemoved: {
    en: "Stored cookie deleted from this device and this account.",
    id: "Cookie tersimpan dihapus dari perangkat ini dan akun ini.",
  },
  downloadFolder: { en: "Download folder", id: "Folder unduhan" },
  downloadFolderDefault: {
    en: "System Downloads folder",
    id: "Folder Downloads sistem",
  },
  chooseFolder: { en: "Choose folder…", id: "Pilih folder…" },
  useDefaultFolder: { en: "Use default", id: "Pakai bawaan" },
  notificationsLabel: {
    en: "System notifications (route drop/reconnect, update, download finished)",
    id: "Notifikasi sistem (jalur putus/sambung lagi, pembaruan, unduhan selesai)",
  },
  notificationSoundLabel: {
    en: "Play a short sound with notifications",
    id: "Putar suara pendek bersama notifikasi",
  },
  autoApproveLabel: {
    en: "Auto-approve Muse prompts (clicks Allow/Approve for you)",
    id: "Auto-approve prompt Muse (klik Izinkan/Setujui untukmu)",
  },
  autoApproveNote: {
    en: "Off by default. Only approve buttons next to a deny button on a Muse approval card are clicked; microphone, camera, location and notification prompts are never touched. Pauses by itself after 20 approvals per hour per account.",
    id: "Bawaan mati. Hanya tombol setujui yang bersebelahan dengan tombol tolak pada kartu persetujuan Muse yang diklik; prompt mikrofon, kamera, lokasi, dan notifikasi tidak pernah disentuh. Berhenti sendiri setelah 20 persetujuan per jam per akun.",
  },
  autoApproveTitle: {
    en: "Turn on Auto-Approve?",
    id: "Nyalakan Auto-Approve?",
  },
  autoApproveWarning: {
    en: "Muse Deck will click Allow/Approve on approval prompts in every awake account without asking you first. Only turn this on if you trust every account's agent. You can turn it off at any time.",
    id: "Muse Deck akan mengklik Izinkan/Setujui pada prompt persetujuan di setiap akun yang bangun tanpa bertanya dulu. Nyalakan hanya jika kamu memercayai agent di setiap akun. Bisa dimatikan kapan saja.",
  },
  autoApproveTurnOn: { en: "Turn on", id: "Nyalakan" },
  autoApproveOnToast: { en: "Auto-approve is on", id: "Auto-approve aktif" },
  autoApproveOffToast: { en: "Auto-approve is off", id: "Auto-approve nonaktif" },
  shortcutsNote: {
    en: "Shortcuts: Ctrl+1…9 switch account, Ctrl+Tab next account, Ctrl+Shift+Tab previous.",
    id: "Shortcut: Ctrl+1…9 pindah akun, Ctrl+Tab akun berikutnya, Ctrl+Shift+Tab sebelumnya.",
  },
  vpnSwitchLabel: { en: "Turn VPN on or off", id: "Nyalakan atau matikan VPN" },
  menuLabel: { en: "Menu", id: "Menu" },
  drawerStepTitle: { en: "Menu & small windows", id: "Menu & jendela kecil" },
  drawerStepBody: {
    en: "The ☰ button hides or shows the account column; the icon rail on the left switches between Accounts, Internet route, Privacy and Settings. Shrink the window as narrow as a phone and the column becomes a drawer over the page.",
    id: "Tombol ☰ menyembunyikan atau menampilkan kolom akun; rail ikon di kiri berpindah antara Akun, Jalur internet, Privasi, dan Pengaturan. Kecilkan jendela sesempit HP dan kolomnya jadi drawer di atas halaman.",
  },
  themeLabel: { en: "Theme", id: "Tema" },
  pageZoom: { en: "Page zoom", id: "Zoom halaman" },
  sshAuthMethod: { en: "SSH sign-in method", id: "Cara masuk SSH" },
  customTimezone: { en: "Custom timezone", id: "Zona waktu pilihan sendiri" },
  customLanguage: { en: "Custom language", id: "Bahasa pilihan sendiri" },
  zoomOutTitle: { en: "Zoom out (Ctrl+-)", id: "Perkecil (Ctrl+-)" },
  zoomInTitle: { en: "Zoom in (Ctrl++)", id: "Perbesar (Ctrl++)" },
  zoomResetTitle: { en: "Reset zoom (Ctrl+0)", id: "Zoom normal (Ctrl+0)" },
  nameRequired: { en: "Type a name first.", id: "Ketik namanya dulu." },
  passwordRequired: { en: "Type a password first.", id: "Ketik password-nya dulu." },
  backupPasswordShort: {
    en: "Use at least 8 characters for the backup password.",
    id: "Pakai minimal 8 karakter untuk password backup.",
  },
  cookiePasteRequired: {
    en: "Paste the cookie first, or cancel.",
    id: "Tempel cookie-nya dulu, atau batalkan.",
  },
  fillRequired: {
    en: "Fill in the required fields first.",
    id: "Isi kolom yang wajib dulu.",
  },
  // What's new (v0.4.0) — shown once to existing users after updating
  whatsNewSkip: { en: "Skip", id: "Lewati" },
  whatsNewTitle: { en: "What's new in v0.4.1", id: "Yang baru di v0.4.1" },
  whatsNewBody: {
    en: "Room & broadcast is now its own full page: numbered Supabase setup with Save + Test connection, and the agent stream in one chat box. This takes 30 seconds — skip any time, it will not show again.",
    id: "Room & broadcast sekarang halaman penuh sendiri: setup Supabase bernomor dengan Simpan + Tes koneksi, dan stream agen dalam satu kotak chat. Ini cuma 30 detik — lewati kapan saja, tidak akan tampil lagi.",
  },
  whatsNewPrivacyTitle: { en: "Privacy, tightened", id: "Privasi diperketat" },
  whatsNewPrivacyBody: {
    en: "Your real timezone offset no longer leaks through date formats, sign-in e-mail autofill stays on Muse pages only, and switching or deleting the active VPN profile blocks pages instantly until the new route is proven.",
    id: "Offset timezone aslimu tidak lagi bocor lewat format tanggal, autofill e-mail login hanya di halaman Muse, dan mengganti/menghapus profil VPN aktif langsung memblokir halaman sampai jalur baru terbukti.",
  },
  whatsNewStabilityTitle: { en: "Sturdier everywhere", id: "Lebih kokoh di mana-mana" },
  whatsNewStabilityBody: {
    en: "Downloads keep the right name and extension for every file type, backups are validated before import, the app lock can no longer be bypassed by shortcuts, and changing your lock password works again.",
    id: "Unduhan menjaga nama dan ekstensi yang benar untuk semua jenis file, backup divalidasi sebelum impor, kunci aplikasi tidak bisa lagi ditembus shortcut, dan mengganti password kunci berfungsi lagi.",
  },
  whatsNewFinishTitle: { en: "That's it", id: "Itu saja" },
  whatsNewFinishBody: {
    en: "That is it — same app, fewer surprises. The full list is in the changelog on GitHub.",
    id: "Itu saja — aplikasi yang sama, lebih sedikit kejutan. Daftar lengkapnya ada di changelog di GitHub.",
  },
  tourOfferToast: {
    en: "New here? Take the tour in App, backup & lock — or set your app language there.",
    id: "Baru di sini? Lihat panduan di Aplikasi, backup & kunci — atau atur bahasa aplikasi di sana.",
  },
  // Compact profile hub + agent radar + decision inbox.
  // No token/quota numbers anywhere: session + agent status only.
  chipSleeping: { en: "Sleeping", id: "Tidur" },
  railLabel: { en: "Panels", id: "Panel" },
  accountSummary: {
    en: "{active} active · {sleeping} sleeping",
    id: "{active} aktif · {sleeping} tidur",
  },
  sleepIdle: { en: "Sleep idle accounts", id: "Tidurkan yang idle" },
  sleepIdleDone: {
    en: "{n} idle account(s) put to sleep.",
    id: "{n} akun idle ditidurkan.",
  },
  activitySleepIdle: {
    en: "Put {n} idle account(s) to sleep",
    id: "Menidurkan {n} akun idle",
  },
  statusVpnOn: { en: "VPN connected", id: "VPN terhubung" },
  statusProxyOn: { en: "Proxy connected", id: "Proxy terhubung" },
  statusXrayOn: { en: "VLESS/VMess connected", id: "VLESS/VMess terhubung" },
  statusSshOn: { en: "SSH connected", id: "SSH terhubung" },
  statusDirect: { en: "Direct (no VPN)", id: "Direct (tanpa VPN)" },
  statusConnecting: { en: "Connecting…", id: "Menghubungkan…" },
  statusBlocked: { en: "Blocked — route failed", id: "Terblokir — jalur gagal" },
  statusIpVerified: { en: "IP verified {ip}", id: "IP terverifikasi {ip}" },
  statusIpPublic: { en: "Public IP {ip}", id: "IP publik {ip}" },
  statusIpUnverified: {
    en: "IP not verified yet — traffic blocked",
    id: "IP belum terverifikasi — trafik diblokir",
  },
  statusIpUnknown: { en: "IP unknown", id: "IP belum diketahui" },
  statusFollowsRoute: {
    en: "{tz} · {lang} follows route",
    id: "{tz} · {lang} ikut route",
  },
  statusRamMeasured: { en: "RAM ±{mb} MB", id: "RAM ±{mb} MB" },
  statusRamUnknown: { en: "RAM —", id: "RAM —" },
  statusRamTitle: {
    en: "Memory is only measured by Clean up (Settings). Run it to update this number; nothing is invented in between.",
    id: "Memori hanya diukur oleh Bersih-bersih (Pengaturan). Jalankan untuk memperbarui angka ini; tidak ada angka karangan di antaranya.",
  },
  statusLastDownload: {
    en: "Last download .{ext} · {time}",
    id: "Unduhan terakhir .{ext} · {time}",
  },
  statusNoDownload: { en: "No downloads yet", id: "Belum ada unduhan" },
  statusWarnings: { en: "⚠ {n} warning(s)", id: "⚠ {n} peringatan" },
  vpnOnShort: { en: "VPN on", id: "VPN on" },
  vpnOffShort: { en: "VPN off", id: "VPN off" },
  searchAccounts: { en: "Search accounts…", id: "Cari akun…" },
  accountFilterLabel: { en: "Filter accounts", id: "Saring akun" },
  filterAll: { en: "All", id: "Semua" },
  filterOn: { en: "Active", id: "Aktif" },
  filterSleeping: { en: "Sleep", id: "Tidur" },
  filterPinned: { en: "Pinned", id: "Pin" },
  sortLabel: { en: "Sort accounts", id: "Urutkan akun" },
  sortName: { en: "Name", id: "Nama" },
  sortRecent: { en: "Last active", id: "Terakhir aktif" },
  sortPinned: { en: "Pinned first", id: "Pin dulu" },
  bulkSleep: { en: "Sleep shown", id: "Tidurkan tampil" },
  bulkWake: { en: "Wake shown", id: "Bangunkan tampil" },
  bulkSleepDone: { en: "{n} account(s) put to sleep.", id: "{n} akun ditidurkan." },
  bulkWakeDone: { en: "{n} account(s) woken.", id: "{n} akun dibangunkan." },
  bulkFailed: {
    en: "{n} account(s) could not be changed.",
    id: "{n} akun tidak bisa diubah.",
  },
  bulkWakeConfirmTitle: { en: "Wake {n} accounts?", id: "Bangunkan {n} akun?" },
  bulkWakeConfirmBody: {
    en: "Each awake account keeps its page in memory, so waking many at once can use a lot of RAM and slow the app down. Sleeping accounts keep their login either way.",
    id: "Tiap akun yang bangun menyimpan halamannya di memori, jadi membangunkan banyak sekaligus bisa memakai banyak RAM dan memperlambat aplikasi. Akun tidur tetap menyimpan login-nya.",
  },
  shownCount: { en: "{shown} of {total} shown", id: "Menampilkan {shown} dari {total}" },
  noAccountsMatch: {
    en: "No accounts match this search/filter.",
    id: "Tidak ada akun yang cocok dengan pencarian/saringan ini.",
  },
  azRailLabel: { en: "Jump to letter", id: "Lompat ke huruf" },
  pinAccount: { en: "Pin to top", id: "Pin ke atas" },
  unpinAccount: { en: "Unpin", id: "Lepas pin" },
  pinnedLabel: { en: "Pinned", id: "Terpin" },
  agentWorking: { en: "Working", id: "Sedang bekerja" },
  agentDone: { en: "Done", id: "Selesai" },
  // "Stuck" is an inference from page signals, never a certainty —
  // the label says so in both languages.
  agentStuck: { en: "Possibly stuck (guess)", id: "Mungkin macet (dugaan)" },
  agentWaitingApproval: {
    en: "Waiting for approval",
    id: "Menunggu persetujuan",
  },
  decisionInbox: { en: "Needs your decision", id: "Perlu keputusanmu" },
  decisionInboxNote: {
    en: "Approvals are never executed here. Tap an account to open it and decide there.",
    id: "Persetujuan tidak pernah dieksekusi di sini. Ketuk akun untuk membukanya dan memutuskan di sana.",
  },
  decisionInboxEmpty: {
    en: "Nothing needs your decision right now.",
    id: "Tidak ada yang perlu keputusanmu saat ini.",
  },
  decisionBellCount: {
    en: "Needs your decision ({n})",
    id: "Perlu keputusanmu ({n})",
  },
  closeLabel: { en: "Close", id: "Tutup" },
  accountDetails: { en: "Account", id: "Akun" },
  statusLabel: { en: "Status", id: "Status" },
  agentStatusLabel: { en: "Agent", id: "Agen" },
  lastActiveLabel: { en: "Last active", id: "Terakhir aktif" },
  neverActive: { en: "Never active yet", id: "Belum pernah aktif" },
  openAccount: { en: "Open account", id: "Buka akun" },
  sleepAccount: { en: "Sleep (save RAM)", id: "Tidurkan (hemat RAM)" },
  wakeAccount: { en: "Wake", id: "Bangunkan" },
  activityLog: { en: "Activity", id: "Aktivitas" },
  activityEmpty: {
    en: "Nothing yet this session.",
    id: "Belum ada aktivitas sesi ini.",
  },
  activitySwitched: { en: "Opened {name}", id: "Membuka {name}" },
  activitySlept: { en: "Put {name} to sleep", id: "Menidurkan {name}" },
  activityWoke: { en: "Woke {name}", id: "Membangunkan {name}" },
  activityBulkSlept: {
    en: "Put {n} shown account(s) to sleep",
    id: "Menidurkan {n} akun tampil",
  },
  activityBulkWoke: {
    en: "Woke {n} shown account(s)",
    id: "Membangunkan {n} akun tampil",
  },
  activityPinned: { en: "Pinned {name}", id: "Mem-pin {name}" },
  activityUnpinned: { en: "Unpinned {name}", id: "Melepas pin {name}" },
  activityAgent: { en: "{name}: {status}", id: "{name}: {status}" },
  activityAccountAdded: { en: "Added {name}", id: "Menambah {name}" },
  activityAccountDeleted: { en: "Deleted an account", id: "Menghapus akun" },
  activityRouteChange: { en: "Route changed ({detail})", id: "Jalur berubah ({detail})" },
  activityProfileImport: {
    en: "Imported a route profile ({detail})",
    id: "Mengimpor profil jalur ({detail})",
  },
  activityUpdateFound: {
    en: "Update found: v{detail}",
    id: "Pembaruan ditemukan: v{detail}",
  },
  activityDownloadDone: {
    en: "Download finished ({detail})",
    id: "Unduhan selesai ({detail})",
  },
  activityAutoApproved: {
    en: "{name}: approval clicked automatically",
    id: "{name}: persetujuan diklik otomatis",
  },
  whatsNewHubTitle: {
    en: "Ultra-compact account column",
    id: "Kolom akun ultra-ringkas",
  },
  whatsNewHubBody: {
    en: "Accounts now live in one ultra-compact column: search, filter, sort, pin favourites to the top, sleep idle accounts or everything shown at once, and jump A–Z. Even 50+ accounts stay smooth, and sleeping accounts use no page memory.",
    id: "Akun sekarang tinggal di satu kolom ultra-ringkas: cari, saring, urutkan, pin favorit ke atas, tidurkan akun idle atau semua yang tampil sekaligus, dan lompat A–Z. 50+ akun tetap mulus, dan akun tidur tidak memakai memori halaman.",
  },
  whatsNewInboxTitle: {
    en: "Radar & decision inbox",
    id: "Radar & kotak keputusan",
  },
  whatsNewInboxBody: {
    en: "A small dot on each avatar shows the agent state — working, done, possibly stuck (a guess), or waiting for approval. The bell in the left rail counts accounts that need you; tapping one opens that account. Approvals are never executed from the inbox.",
    id: "Titik kecil di avatar menunjukkan keadaan agen tiap akun — sedang bekerja, selesai, mungkin macet (dugaan), atau menunggu persetujuan. Lonceng di rail kiri menghitung akun yang membutuhkanmu; ketuk satu untuk membuka akun itu. Persetujuan tidak pernah dieksekusi dari kotak keputusan.",
  },
};

let current: UiLanguage =
  typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("id")
    ? "id"
    : "en";

export function uiLanguage(): UiLanguage {
  return current;
}

export function setUiLanguage(language: UiLanguage) {
  current = language;
  document.documentElement.lang = language === "id" ? "id" : "en";
  applyStaticI18n();
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const entry = STRINGS[key];
  let text = entry ? entry[current] : key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

/** Translate static shell text marked with data-i18n attributes. */
export function applyStaticI18n() {
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n ?? "");
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml ?? "");
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle ?? "");
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria ?? ""));
  });
  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder ?? "");
  });
}
