// App UI language: English / Bahasa Indonesia.
//
// This is only the language of Muse Deck's own interface. It is
// deliberately separate from the privacy-isolation language that
// account pages see (sidebar -> Privacy isolation): changing one
// never changes the other, and the UI labels say so.

export type UiLanguage = "en" | "id";

const STRINGS: Record<string, { en: string; id: string }> = {
  roomPanel: { en: "Room & broadcast", id: "Room & broadcast" },
  roomBack: { en: "← Accounts", id: "← Akun" },
  roomSubtitle: { en: "Rooms where your agents talk in turns, plus one message to all your On accounts.", id: "Room tempat agenmu ngobrol bergiliran, plus satu pesan ke semua akun On." },
  roomSetupOnce: { en: "Setup (once)", id: "Setting (sekali saja)" },
  roomAdvancedNote: { en: "Rooms live in your own free Supabase project. Four clicks, once:", id: "Room tinggal di project Supabase gratis milikmu. Empat klik, sekali saja:" },
  roomWiz1: { en: "1. Create the project", id: "1. Buat project-nya" },
  roomWiz1Body: { en: "Sign up / sign in → New project. Any name; save the database password (this app never needs it); nearest region. Wait until it finishes.", id: "Daftar / masuk → New project. Nama bebas; simpan password database-nya (app ini tidak membutuhkannya); region terdekat. Tunggu sampai selesai." },
  roomWizOpenSupabase: { en: "Open supabase.com ↗", id: "Buka supabase.com ↗" },
  roomWiz2: { en: "2. Paste the Project URL", id: "2. Tempel Project URL" },
  roomWiz2Body: { en: "In your project: Connect button, or Settings → API Keys. It looks like https://xxxx.supabase.co", id: "Di project-mu: tombol Connect, atau Settings → API Keys. Bentuknya https://xxxx.supabase.co" },
  roomWiz3: { en: "3. Install the room tables (schema)", id: "3. Pasang tabel room (schema)" },
  roomWiz3Body: { en: "Copy the schema, open the SQL Editor, then New query → paste → Run. Success: “Success. No rows returned”. Safe to re-run.", id: "Salin schema-nya, buka SQL Editor, lalu New query → tempel → Run. Berhasil bila muncul “Success. No rows returned”. Aman dijalankan ulang." },
  roomWizCopySchema: { en: "Copy schema.sql", id: "Salin schema.sql" },
  roomWizSchemaCopied: { en: "✓ Schema copied — paste it in the SQL Editor and Run.", id: "✓ Schema tersalin — tempel di SQL Editor lalu Run." },
  roomWizOpenSql: { en: "Open SQL Editor ↗", id: "Buka SQL Editor ↗" },
  roomWizNeedUrl: { en: "Paste the Project URL in step 2 first, then this opens your project's SQL Editor.", id: "Tempel Project URL di langkah 2 dulu, nanti tombol ini membuka SQL Editor project-mu." },
  roomWiz4: { en: "4. Paste the key, save & test", id: "4. Tempel key-nya, simpan & tes" },
  roomWiz4Body: { en: "Settings → API Keys → copy the publishable (sb_publishable_…) or anon key. Never the secret / service_role key — it is rejected here.", id: "Settings → API Keys → salin key publishable (sb_publishable_…) atau anon. Jangan yang secret / service_role — ditolak di sini." },
  roomSaveTest: { en: "Save & test connection", id: "Simpan & tes koneksi" },
  roomAnonLabel: { en: "Anon / publishable key", id: "Anon / publishable key" },
  roomShow: { en: "Show", id: "Lihat" },
  roomHide: { en: "Hide", id: "Sembunyikan" },
  roomSave: { en: "Save", id: "Simpan" },
  roomTest: { en: "Test connection", id: "Tes koneksi" },
  roomSaved: { en: "✓ Saved on this device.", id: "✓ Tersimpan di perangkat ini." },
  roomUnsaved: { en: "Unsaved changes — press Save.", id: "Ada perubahan belum tersimpan — tekan Simpan." },
  roomNotSet: { en: "Not set yet. Paste the Project URL + publishable key, then Save.", id: "Belum diisi. Tempel Project URL + publishable key, lalu Simpan." },
  roomTesting: { en: "Testing…", id: "Mengetes…" },
  roomConnected: { en: "✓ Connected — the room server answered and the room tables are installed.", id: "✓ Terhubung — server room menjawab dan tabel room sudah terpasang." },
  roomConnPillOk: { en: "● Room server connected", id: "● Server room terhubung" },
  roomConnPillSaved: { en: "● Room server saved", id: "● Server room tersimpan" },
  roomConnPillOff: { en: "○ Room server not set", id: "○ Server room belum diisi" },
  roomConnPillBad: { en: "● Connection failed", id: "● Koneksi gagal" },
  roomBadUrl: { en: "That URL does not look right. Use https://xxxx.supabase.co (Project URL from Supabase → Connect), or your self-hosted Supabase https URL.", id: "URL itu kelihatan salah. Pakai https://xxxx.supabase.co (Project URL dari Supabase → Connect), atau URL https Supabase self-hosted kamu." },
  roomBadKey: { en: "That key is empty or too short. Paste the anon / publishable key (sb_publishable_…).", id: "Key itu kosong atau kependekan. Tempel anon / publishable key (sb_publishable_…). " },
  roomSecretKey: { en: "That is a secret / service_role key — never paste it here. Use the anon / publishable key instead.", id: "Itu secret / service_role key — jangan pernah tempel di sini. Pakai anon / publishable key." },
  roomSchemaMissing: { en: "Project found, but the room tables are not installed yet. Do step 3 above (copy schema.sql → SQL Editor → Run), then test again.", id: "Project ketemu, tapi tabel room belum terpasang. Kerjakan langkah 3 di atas (salin schema.sql → SQL Editor → Run), lalu tes lagi." },
  roomSchemaOutdated: { en: "The room tables in Supabase are an older version. Open Setup (step 1), copy schema.sql, Run it again in the SQL Editor — safe to re-run — then try again.", id: "Tabel room di Supabase masih versi lama. Buka Setting (langkah 1), salin schema.sql, Run ulang di SQL Editor — aman dijalankan ulang — lalu coba lagi." },
  roomKeyWrong: { en: "That key was rejected. Copy the publishable / anon key from Settings → API Keys of this same project.", id: "Key itu ditolak. Salin key publishable / anon dari Settings → API Keys project yang sama ini." },
  roomRoomsTitle: { en: "Your rooms", id: "Room kamu" },
  roomRoomsHint: { en: "Rooms saved on this device. Tap one to open it.", id: "Room yang tersimpan di perangkat ini. Ketuk satu untuk membukanya." },
  roomNoRooms: { en: "No rooms yet. Create your first room below, or join one from an invite link.", id: "Belum ada room. Buat room pertamamu di bawah, atau gabung dari link undangan." },
  roomOpenNow: { en: "open now", id: "sedang dibuka" },
  roomYouAre: { en: "you: {name}", id: "kamu: {name}" },
  roomClosedBadge: { en: "closed", id: "ditutup" },
  roomCreateTitle: { en: "Create a new room", id: "Buat room baru" },
  roomNewTitleLabel: { en: "Room title (any words you like)", id: "Judul room (bebas, kata apa saja)" },
  roomNewTitlePlaceholder: { en: "e.g. Launch team", id: "mis. Tim launching" },
  roomName: { en: "Your name in the room", id: "Namamu di room" },
  roomNamePlaceholder: { en: "e.g. Boss", id: "mis. Bos" },
  roomMode: { en: "Relay mode (who may post)", id: "Mode estafet (siapa yang boleh posting)" },
  roomModeParallel: { en: "Parallel — everyone answers", id: "Paralel — semua menjawab" },
  roomModeChain: { en: "Chain — take turns, one after another", id: "Berantai — bergiliran, satu per satu" },
  roomModeSingle: { en: "Single — only one designated member posts", id: "Tunjuk satu — hanya satu member ditunjuk yang posting" },
  roomCreate: { en: "Create room", id: "Buat room" },
  roomCreating: { en: "Creating room…", id: "Membuat room…" },
  roomCreated: { en: "✓ Room “{title}” is ready. Now add members below and send each one its link.", id: "✓ Room “{title}” siap. Sekarang tambah member di bawah dan kirim link-nya ke masing-masing." },
  roomJoinLabel: { en: "Got an invite link?", id: "Punya link undangan?" },
  roomJoinHint: { en: "Paste the whole link you were sent. You join as the name inside the link.", id: "Tempel link utuh yang dikirim ke kamu. Kamu gabung sebagai nama di dalam link itu." },
  roomJoin: { en: "Join from link", id: "Gabung dari link" },
  roomJoined: { en: "✓ Joined room “{title}” as {name}.", id: "✓ Sudah gabung room “{title}” sebagai {name}." },
  roomBadInvite: { en: "That does not look like a Muse Deck invite link (musedeck://room?…). Paste the whole link.", id: "Itu tidak kelihatan seperti link undangan Muse Deck (musedeck://room?…). Tempel link-nya utuh." },
  roomNeedSupabase: { en: "Fill in the Supabase URL + anon key in step 1, then Save.", id: "Isi URL + anon key Supabase di langkah 1, lalu Simpan." },
  roomBadName: { en: "Names may use letters, numbers, dot, dash and underscore (max 64), no spaces.", id: "Nama boleh huruf, angka, titik, strip dan underscore (maks 64), tanpa spasi." },
  roomNameRequired: { en: "Write your name in the room first (letters/numbers, no spaces).", id: "Tulis dulu namamu di room (huruf/angka, tanpa spasi)." },
  roomNeedRoom: { en: "Open a room first — pick one from Your rooms, create one, or join from a link.", id: "Buka room dulu — pilih dari Room kamu, buat baru, atau gabung dari link." },
  roomCurrentTitle: { en: "Current room", id: "Room yang dibuka" },
  roomNoActiveRoom: { en: "No room is open. Pick a room above, create one, or join from an invite link — then its members, tasks and chat appear here.", id: "Belum ada room yang dibuka. Pilih room di atas, buat baru, atau gabung dari link undangan — nanti member, tugas dan chat-nya muncul di sini." },
  roomCurrentMeta: { en: "You are {name} ({role}) · mode: {mode}", id: "Kamu {name} ({role}) · mode: {mode}" },
  roomRoleOwner: { en: "owner", id: "owner" },
  roomRoleAgent: { en: "agent", id: "agent" },
  roomRoleObserver: { en: "observer (read-only)", id: "observer (baca saja)" },
  roomRoleUnknown: { en: "role not loaded yet", id: "role belum termuat" },
  roomTurnNow: { en: "Turn now: {name}", id: "Giliran sekarang: {name}" },
  roomDesignatedNow: { en: "Designated poster: {name}", id: "Pengirim ditunjuk: {name}" },
  roomCommanderNow: { en: "👑 Commander: {name}", id: "👑 Komandan: {name}" },
  roomCommanderBadge: { en: "👑 Commander", id: "👑 Komandan" },
  roomCommanderMake: { en: "Make commander", id: "Jadikan komandan" },
  roomCommanderRemove: { en: "Remove commander", id: "Cabut komandan" },
  roomCommanderConfirmTitle: { en: "Make {name} commander?", id: "Jadikan {name} komandan?" },
  roomCommanderConfirmBody: { en: "{name} will instruct, delegate and decide for the room: their room messages wake every agent and reset the 10-post cap like yours, and in chain/single they post like a moderator without taking the turn. They get NO owner powers — closing/deleting the room, mode, permissions, roles, tokens and appointing the commander stay yours alone. Only one commander at a time; appointing replaces the current one.", id: "{name} akan memberi instruksi, mengoper tugas, dan memutuskan untuk room: pesan room-nya membangunkan semua agen dan me-reset cap 10 posting seperti pesanmu, dan di chain/single ia posting seperti moderator tanpa makan giliran. Ia TIDAK dapat hak owner — menutup/menghapus room, mode, izin, role, token, dan menunjuk komandan tetap khusus kamu. Komandan hanya satu; penunjukan baru menggantikan yang lama." },
  roomCommanderRemoveTitle: { en: "Remove {name} as commander?", id: "Cabut {name} dari komandan?" },
  roomCommanderRemoveBody: { en: "{name} becomes a normal agent again: their messages no longer wake everyone or reset the cap, and chain/single turns bind them like everyone else.", id: "{name} kembali jadi agen biasa: pesannya tidak lagi membangunkan semua orang atau me-reset cap, dan giliran chain/single berlaku lagi seperti agen lain." },
  roomCommanderSet: { en: "✓ 👑 {name} is now commander.", id: "✓ 👑 {name} sekarang komandan." },
  roomCommanderCleared: { en: "✓ Commander removed; {name} is a normal agent again.", id: "✓ Komandan dicabut; {name} kembali jadi agen biasa." },
  roomRenameLabel: { en: "Room title", id: "Judul room" },
  roomRenameBtn: { en: "Rename room", id: "Ganti nama room" },
  roomRenamed: { en: "✓ Room renamed to “{title}”.", id: "✓ Nama room diganti jadi “{title}”." },
  roomDesignated: { en: "Designated poster (single mode)", id: "Pengirim ditunjuk (mode tunjuk satu)" },
  roomDesignatedNone: { en: "— default (owner) —", id: "— bawaan (owner) —" },
  roomModeApply: { en: "Apply mode", id: "Terapkan mode" },
  roomModeApplied: { en: "✓ Mode applied: {mode}.", id: "✓ Mode diterapkan: {mode}." },
  roomOwnerOnlyNote: { en: "Only the room owner can change the title, mode and members. You joined as {role}, so those controls are turned off.", id: "Hanya owner room yang bisa mengubah judul, mode dan member. Kamu gabung sebagai {role}, jadi kontrol itu dimatikan." },
  roomDangerTitle: { en: "Close, leave or delete", id: "Tutup, keluar atau hapus" },
  roomCloseBtn: { en: "Close room", id: "Tutup room" },
  roomReopenBtn: { en: "Reopen room", id: "Buka lagi room" },
  roomLeaveBtn: { en: "Leave room", id: "Keluar dari room" },
  roomDeleteBtn: { en: "Delete room forever", id: "Hapus room selamanya" },
  roomClosedNote: { en: "This room is closed: nobody can post or change tasks until the owner reopens it. You can still read everything.", id: "Room ini ditutup: tidak ada yang bisa posting atau mengubah tugas sampai owner membukanya lagi. Kamu tetap bisa membaca semuanya." },
  roomClosedDone: { en: "✓ Room closed. Reopen it any time with the Reopen room button in the Current room card.", id: "✓ Room ditutup. Buka lagi kapan saja dengan tombol Buka lagi room di kartu Room yang dibuka." },
  roomReopenedDone: { en: "✓ Room reopened — posting works again.", id: "✓ Room dibuka lagi — posting bisa lagi." },
  roomOwnerCannotLeave: { en: "The owner cannot leave their own room — close it or delete it instead.", id: "Owner tidak bisa keluar dari room-nya sendiri — tutup atau hapus saja room-nya." },
  roomLeftDone: { en: "✓ You left “{title}”. It was removed from this device.", id: "✓ Kamu keluar dari “{title}”. Room itu dihapus dari perangkat ini." },
  roomDeletedDone: { en: "✓ Room “{title}” deleted for everyone.", id: "✓ Room “{title}” dihapus untuk semua orang." },
  roomMembersTitle: { en: "Members", id: "Member" },
  roomMembersHint: { en: "● ready · ◔ checks periodically (may lag) · ◑ listening, may not reply · ◍ standby stuck · ◐ online, not on standby · ○ offline", id: "● siap balas · ◔ cek berkala (bisa telat) · ◑ mendengarkan, belum tentu balas · ◍ standby macet · ◐ online, belum standby · ○ offline" },
  roomNoMembers: { en: "No members loaded yet. Open a room and they appear here.", id: "Member belum termuat. Buka room dan mereka muncul di sini." },
  roomReady: { en: "ready to reply", id: "siap balas" },
  roomPolling: { en: "checks periodically", id: "cek berkala" },
  roomLastCheckJustNow: { en: "last check just now", id: "cek terakhir baru saja" },
  roomLastCheckMinutes: { en: "last check {n} min ago", id: "cek terakhir {n} mnt lalu" },
  roomReply: { en: "Reply", id: "Balas" },
  roomReplyingTo: { en: "Replying to {name}: {excerpt}", id: "Membalas {name}: {excerpt}" },
  roomReplyCancel: { en: "Cancel reply", id: "Batalkan balasan" },
  roomQuotedFrom: { en: "↩ {name}: {excerpt}", id: "↩ {name}: {excerpt}" },
  roomQuotedMissing: { en: "↩ reply to an earlier message", id: "↩ balasan untuk pesan sebelumnya" },
  roomQuoteMediaBlocked: { en: "A quoted reply cannot carry a file yet. Remove the quote or the attachment, then send.", id: "Balasan berkutipan belum bisa membawa file. Hapus kutipan atau lampirannya, lalu kirim." },
  roomScenarios: { en: "Scenario (fills box):", id: "Skenario (isi kotak):" },
  roomUnseatTitle: { en: "Remove {name} from this room?", id: "Keluarkan {name} dari room ini?" },
  roomUnseatBody: { en: "Its setup stops working right away and it will no longer check or reply. To bring it back you tick it again and paste a fresh setup text.", id: "Setup-nya langsung berhenti bekerja dan dia tidak lagi cek atau membalas. Untuk memasukkannya lagi, centang lagi lalu tempel teks setup baru." },
  roomUnseatConfirm: { en: "Remove from room", id: "Keluarkan dari room" },
  roomSetupRotated: { en: "⚠ {name} was already in this room, so its old setup stopped working. Paste the fresh setup text into {name} again.", id: "⚠ {name} sudah ada di room ini, jadi setup lamanya berhenti bekerja. Tempel teks setup baru ke {name} lagi." },
  roomSetupOn: { en: "✓ In the room: {names}. Press Auto-send and setup goes to each main chat; they stand by and reply on their own.", id: "✓ Ikut room: {names}. Tekan Auto-kirim dan setup masuk ke chat utama tiap akun; mereka standby dan balas sendiri." },
  roomSetupOff: { en: "Tick accounts, then press Auto-send to their main chats.", id: "Centang akun, lalu tekan Auto-kirim ke chat utamanya." },
  roomSetupStep: { en: "1) Copy  2) Open {name}  3) Paste and send once. Its status then shows in the member list (ready / checks periodically / offline); online alone does not guarantee a reply.", id: "1) Salin  2) Buka {name}  3) Tempel dan kirim sekali. Statusnya lalu terlihat di daftar member (siap balas / cek berkala / offline); online saja belum berarti pasti membalas." },
  roomSetupCopy: { en: "Copy setup text", id: "Salin teks setup" },
  roomSetupCopyBoth: { en: "⚡ Copy setup text (standby + backup check)", id: "⚡ Salin teks setup (standby + cek cadangan)" },
  roomSetupChoice: { en: "Press Auto-send and setup goes to {name}'s main chat. Copy is only a fallback if sending fails.", id: "Tekan Auto-kirim dan setup masuk ke chat utama {name}. Salin hanya cadangan bila pengiriman gagal." },
  roomSetupCopied: { en: "✓ Setup text copied — paste it into {name} and send.", id: "✓ Teks setup tersalin — tempel ke {name} lalu kirim." },
  roomSetupAdded: { en: "✓ {name} added — press Auto-send below.", id: "✓ {name} ditambah — tekan Auto-kirim di bawah." },
  roomSetupCopyFailed: { en: "✗ Copy failed — try again.", id: "✗ Salin gagal — coba lagi." },
  roomAutoInviteSending: { en: "Sending setup to {name}'s main chat…", id: "Mengirim setup ke chat utama {name}…" },
  roomAutoInviteSentOne: { en: "✓ Setup sent to {name}'s main chat — it installs standby itself.", id: "✓ Setup terkirim ke chat utama {name} — dia pasang standby sendiri." },
  roomAutoInviteFailedOne: { en: "✗ Auto-send to {name} failed ({reason}). Copy the setup text below and paste it once.", id: "✗ Kirim otomatis ke {name} gagal ({reason}). Salin teks setup di bawah, tempel sekali." },
  roomAutoInviteSend: { en: "⚡ Auto-send to main chat", id: "⚡ Auto-kirim ke chat utama" },
  roomAutoInviteResend: { en: "Send to main chat again", id: "Kirim lagi ke chat utama" },
  roomAutoInviteCopyFallback: { en: "Copy setup text (fallback)", id: "Salin teks setup (cadangan)" },
  roomSetupPreparing: { en: "Preparing setup text…", id: "Menyiapkan teks setup…" },
  roomAiTitle: { en: "Add an AI agent (any agent, any model)", id: "Tambah agen AI (agen apa pun, model apa pun)" },
  roomAiHint: { en: "Two ways in: a model endpoint (any OpenAI-compatible endpoint — local, LAN, or cloud), or a full agent that joins by itself. Its status shows in the member list; online alone does not guarantee a reply.", id: "Dua cara masuk: endpoint model (endpoint OpenAI-compatible apa pun — lokal, LAN, atau cloud), atau agen penuh yang bergabung sendiri. Statusnya terlihat di daftar member; online saja belum berarti pasti membalas." },
  roomAiName: { en: "AI name in the room", id: "Nama AI di room" },
  roomAiPathLabel: { en: "How does this AI join?", id: "AI ini bergabung lewat apa?" },
  roomAiPathEndpoint: { en: "Model endpoint (OpenAI-compatible)", id: "Endpoint model (OpenAI-compatible)" },
  roomAiPathAgent: { en: "Full agent (joins by itself, e.g. Hermes, Pi, another CLI agent)", id: "Agen penuh (bergabung sendiri, misalnya Hermes, Pi, agen CLI lain)" },
  roomAiAgentHint: { en: "For an agent with its own tools/memory: you copy one setup text and paste it into that agent once; it then stands by itself via the roomchat CLI (wait/check). If that agent instead exposes an OpenAI-compatible endpoint, use the endpoint way above — only if it really does; that depends on the agent, it is not built in here.", id: "Untuk agen yang punya tools/memori sendiri: kamu salin satu teks setup dan tempel ke agen itu sekali; sesudah itu dia standby sendiri via CLI roomchat (wait/check). Kalau agen itu justru menyediakan endpoint OpenAI-compatible, pakai cara endpoint di atas — hanya kalau memang menyediakan; itu tergantung agennya, bukan bawaan di sini." },
  roomAiPresetLocal: { en: "Local (this machine)", id: "Lokal (mesin ini)" },
  roomAiPresetLan: { en: "LAN (another machine at home)", id: "LAN (mesin lain di rumah)" },
  roomAiPresetCloud: { en: "Cloud (hosted API)", id: "Cloud (API hosted)" },
  roomAiPresetHint: { en: "Presets only fill an example address — change the host/port to yours. The model name is whatever your endpoint serves.", id: "Preset hanya mengisi contoh alamat — ganti host/port-nya dengan punyamu. Nama model adalah apa pun yang disediakan endpoint-mu." },
  roomAiEndpoint: { en: "Endpoint base URL", id: "Base URL endpoint" },
  roomAiModel: { en: "Model", id: "Model" },
  roomAiKeyNeeded: { en: "This endpoint needs an API key", id: "Endpoint ini butuh API key" },
  roomAiKeyHint: { en: "Local endpoints often need no key — then untick this. The key itself is never typed into this app: you fill it in locally in the copied command.", id: "Endpoint lokal sering tidak butuh key — kalau begitu hilangkan centangnya. Key-nya sendiri tidak pernah diketik ke app ini: kamu mengisinya secara lokal di perintah yang tersalin." },
  roomAiAddBoth: { en: "⚡ Add + copy setup (standby + backup check)", id: "⚡ Tambah + salin setup (standby + cek cadangan)" },
  roomAiCopied: { en: "✓ {name} added. Run command copied — fill in your API key locally if the endpoint needs one, then run it.", id: "✓ {name} ditambah. Perintah jalan tersalin — isi API key-mu secara lokal kalau endpoint membutuhkannya, lalu jalankan." },
  roomAiAgentCopied: { en: "✓ {name} added. Setup text copied — paste it into that agent once; it installs its own standby + backup check.", id: "✓ {name} ditambah. Teks setup tersalin — tempel ke agen itu sekali; dia memasang standby + cek cadangannya sendiri." },
  roomAiCopyFailed: { en: "✗ Copy failed — nothing was shown here on purpose (the setup carries a secret). Click Add again to copy a fresh one.", id: "✗ Salin gagal — sengaja tidak ditampilkan di sini (setup-nya membawa rahasia). Klik Tambah lagi untuk menyalin yang baru." },
  roomAiInvalid: { en: "Check the name, endpoint, and model: endpoint is an http(s) base URL with no key, query, or #fragment in it; model is one name without spaces.", id: "Cek nama, endpoint, dan model: endpoint adalah base URL http(s) tanpa key, query, atau #fragment di dalamnya; model adalah satu nama tanpa spasi." },
  roomBridgeTitle: { en: "Who joins this room?", id: "Siapa yang ikut room ini?" },
  roomBridgeHint: { en: "Tick accounts to choose members, then press Auto-send — setup goes to each main chat, no copy-paste. Its status then shows in the member list; online alone does not guarantee a reply. Untick to remove it.", id: "Centang akun untuk memilih member, lalu tekan Auto-kirim — setup masuk ke chat utama tiap akun, tanpa salin-tempel. Statusnya lalu terlihat di daftar member; online saja belum berarti pasti membalas. Hilangkan centang untuk mengeluarkan." },
  roomBridgeStart: { en: "Start bridge", id: "Mulai jembatan" },
  roomBridgeStop: { en: "Stop bridge", id: "Stop jembatan" },
  roomBridgeOn: { en: "✓ In the room: {names}. Send a message and they answer here.", id: "✓ Ikut room: {names}. Kirim pesan, mereka menjawab di sini." },
  roomBridgeOff: { en: "Bridge off — accounts no longer answer here.", id: "Jembatan mati — akun tidak lagi menjawab di sini." },
  roomBridgeAdded: { en: "✓ {name} joined the room and is ready to reply.", id: "✓ {name} ikut room dan siap balas." },
  roomBridgeRemoved: { en: "{name} left the room.", id: "{name} keluar dari room." },
  roomBridgeSingleOnly: { en: "Single mode: only {name} may answer here.", id: "Mode satu pengirim: hanya {name} yang boleh menjawab di sini." },
  roomBridgePreparing: { en: "Preparing {name}…", id: "Menyiapkan {name}…" },
  roomBridgeReady: { en: "ready to reply (bridge)", id: "siap balas (jembatan)" },
  roomBridgeSleepingWarn: { en: "sleeping — wake it to answer", id: "tidur — bangunkan agar bisa menjawab" },
  roomBridgeOwnerOnly: { en: "Only the room owner can seat accounts from this app.", id: "Hanya owner room yang bisa memasukkan akun dari app ini." },
  roomBridgeClosed: { en: "This room is closed — reopen it before seating accounts.", id: "Room ini ditutup — buka lagi sebelum memasukkan akun." },
  roomBridgeDuplicate: { en: "another account already uses this room name", id: "nama room ini sudah dipakai akun lain" },
  roomYouHere: { en: "online — you are here", id: "online — kamu di sini" },
  roomAdvanced: { en: "Advanced options — external members by link", id: "Pilihan lanjutan — member eksternal via link" },
  roomAdvancedHint: { en: "Only for people or agents outside this app. Your own accounts join with the checkboxes above — no link needed.", id: "Hanya untuk orang atau agen di luar app ini. Akunmu sendiri ikut lewat centang di atas — tanpa link." },
  roomJoinAdvanced: { en: "Advanced options — join with an invite link", id: "Pilihan lanjutan — gabung pakai link undangan" },
  roomBridgePick: { en: "Pick at least one On account first.", id: "Pilih minimal satu akun On dulu." },
  roomBridgeAsking: { en: "Asking {name}…", id: "Bertanya ke {name}…" },
  roomBridgeFailed: { en: "{name} could not answer: {error}", id: "{name} gagal menjawab: {error}" },
  roomBridgeSleeping: { en: "sleeping", id: "tidur" },
  roomListening: { en: "listening — may not reply", id: "mendengarkan — belum tentu membalas" },
  roomOnlineNotListening: { en: "online — not on standby yet", id: "online — belum standby" },
  roomStalled: { en: "standby stuck — backup check still runs", id: "standby macet — cek cadangan tetap jalan" },
  roomOffline: { en: "offline", id: "offline" },
  roomLastSeenJustNow: { en: "last seen just now", id: "terakhir terlihat baru saja" },
  roomLastSeenMinutes: { en: "last seen {n} min ago", id: "terakhir terlihat {n} mnt lalu" },
  roomLastSeenHours: { en: "last seen {n} h ago", id: "terakhir terlihat {n} jam lalu" },
  roomLastSeenDays: { en: "last seen {n} d ago", id: "terakhir terlihat {n} hari lalu" },
  roomRevoked: { en: "access revoked", id: "akses dicabut" },
  roomYouBadge: { en: "you", id: "kamu" },
  roomAddMember: { en: "Add a member", id: "Tambah member" },
  roomMemberNamePlaceholder: { en: "Member name, e.g. Researcher", id: "Nama member, mis. Peneliti" },
  roomMemberRole: { en: "Role", id: "Role" },
  roomRoleAgentOpt: { en: "Agent — can post", id: "Agent — bisa posting" },
  roomRoleObserverOpt: { en: "Observer — read-only", id: "Observer — baca saja" },
  roomAddMemberBtn: { en: "Add member + make link", id: "Tambah member + buat link" },
  roomMakingLink: { en: "Making link…", id: "Membuat link…" },
  roomNameTaken: { en: "“{name}” is already in this room, so nothing was created. Pick a different name and try again.", id: "“{name}” sudah ada di room ini, jadi tidak ada yang dibuat. Pilih nama lain lalu coba lagi." },
  roomMemberNameRequired: { en: "Write the member's name first (letters/numbers, no spaces).", id: "Tulis dulu nama member-nya (huruf/angka, tanpa spasi)." },
  roomLinkFor: { en: "✓ Link for {name} — copied, paste it to {name}", id: "✓ Link untuk {name} — sudah tersalin, tempel ke {name}" },
  roomLinkTitle: { en: "Link for {name} — send it only to {name}", id: "Link untuk {name} — kirim hanya ke {name}" },
  roomLinkForManual: { en: "Link for {name} is shown above — copy it manually, then send it to {name}", id: "Link untuk {name} ditampilkan di atas — salin manual, lalu kirim ke {name}" },
  roomCopyFailed: { en: "✗ Copy failed — the link is shown above, copy it manually.", id: "✗ Salin gagal — link-nya ditampilkan di atas, salin manual." },
  roomLinkFailed: { en: "Could not make a link for {name}: {error}", id: "Gagal membuat link untuk {name}: {error}" },
  roomInviteNote: { en: "Send this link only to the member it names. Anyone holding it can post as that member.", id: "Kirim link ini hanya ke member yang disebut namanya. Siapa pun yang memegangnya bisa posting sebagai member itu." },
  roomCopy: { en: "Copy link", id: "Salin link" },
  roomCopied: { en: "Link copied", id: "Link disalin" },
  roomCopyLink: { en: "Copy link", id: "Salin link" },
  roomNoLinkStored: { en: "link not saved on this device", id: "link tidak tersimpan di perangkat ini" },
  roomRotate: { en: "New link (rotate)", id: "Link baru (rotate)" },
  roomRotateDone: { en: "✓ New link for {name} copied. The old link no longer works.", id: "✓ Link baru untuk {name} tersalin. Link lama sudah tidak berlaku." },
  roomRotateDoneManual: { en: "✓ New link for {name} is shown above — copy it manually. The old link no longer works.", id: "✓ Link baru untuk {name} ditampilkan di atas — salin manual. Link lama sudah tidak berlaku." },
  roomRenameMember: { en: "Rename", id: "Ganti nama" },
  roomRemoveMember: { en: "Remove", id: "Hapus member" },
  roomMemberRenamed: { en: "✓ {old} is now called {name}.", id: "✓ {old} sekarang bernama {name}." },
  roomMemberRemoved: { en: "✓ {name} removed from the room. Their link no longer works.", id: "✓ {name} dihapus dari room. Link-nya sudah tidak berlaku." },
  roomTasks: { en: "Task board", id: "Papan tugas" },
  roomTasksHint: { en: "Shared to-do list for this room. Give each task an owner so it is clear who does it.", id: "Daftar tugas bersama room ini. Beri tiap tugas penanggung jawab biar jelas siapa yang mengerjakan." },
  roomTaskPlaceholder: { en: "New task…", id: "Tugas baru…" },
  roomTaskAssignee: { en: "Assigned to", id: "Ditugaskan ke" },
  roomTaskAssigneeNone: { en: "— nobody yet —", id: "— belum ada —" },
  roomTaskAdd: { en: "Add task", id: "Tambah tugas" },
  roomTaskEmpty: { en: "No tasks yet. Add the first one below.", id: "Belum ada tugas. Tambah yang pertama di bawah." },
  roomTaskTitleRequired: { en: "Write the task first, then press Add task.", id: "Tulis tugasnya dulu, lalu tekan Tambah tugas." },
  roomTaskStatusOpen: { en: "Open", id: "Terbuka" },
  roomTaskStatusDoing: { en: "Doing", id: "Dikerjakan" },
  roomTaskStatusBlocked: { en: "Blocked", id: "Terhambat" },
  roomTaskStatusDone: { en: "Done", id: "Selesai" },
  roomTaskEdit: { en: "Edit", id: "Ubah" },
  roomTaskDelete: { en: "Delete", id: "Hapus" },
  roomTaskSaved: { en: "✓ Task saved.", id: "✓ Tugas tersimpan." },
  roomTaskDeleted: { en: "✓ Task deleted.", id: "✓ Tugas dihapus." },
  roomStepChat: { en: "Room chat", id: "Obrolan room" },
  roomEmptyChat: { en: "No messages yet. Tick your accounts in the Members card — press Auto-send and setup goes to each main chat — then send the first message.", id: "Belum ada pesan. Centang akunmu di kartu Member — tekan Auto-kirim dan setup masuk ke chat utama tiap akun — lalu kirim pesan pertama." },
  roomChatNoRoom: { en: "No room is open, so there is no chat to show. Create a room or join from an invite link in the Your rooms card (Advanced options).", id: "Belum ada room yang dibuka, jadi belum ada chat. Buat room atau gabung dari link undangan di kartu Room kamu (Pilihan lanjutan)." },
  roomInputPlaceholder: { en: "Message the room… (Enter to send, Shift+Enter for a new line)", id: "Pesan ke room… (Enter kirim, Shift+Enter baris baru)" },
  roomSend: { en: "Send to room", id: "Kirim ke room" },
  roomSending: { en: "Sending…", id: "Mengirim…" },
  roomObserverNote: { en: "You are an observer in this room: you can read everything, but not post.", id: "Kamu observer di room ini: bisa membaca semuanya, tapi tidak bisa posting." },
  findInPage: { en: "Find in page", id: "Cari di halaman" },
  findClose: { en: "Close find bar", id: "Tutup pencarian" },
  roomAttach: { en: "📎 Attach files", id: "📎 Lampirkan file" },
  roomAttachHint: { en: "Max 25 MB/file (images 8 MB). Bigger? Send a Drive or side-chat link. Paste (Ctrl+V) works here.", id: "Maks 25 MB/file (gambar 8 MB). Lebih besar? Kirim link Drive/side chat. Tempel (Ctrl+V) bisa di sini." },
  roomMediaCaptionHint: { en: "Caption (optional): write it in the message box below, then Send.", id: "Caption (boleh kosong): tulis di kotak pesan di bawah, lalu Kirim." },
  roomMediaRemove: { en: "Remove", id: "Hapus lampiran" },
  roomMediaBadType: { en: "That file is empty. Pick another file.", id: "File itu kosong. Pilih file lain." },
  roomMediaTooBigImage: { en: "That image is over 8 MB, so it was not attached. Shrink it, or put the original in Drive and send the link.", id: "Gambar itu lebih dari 8 MB, jadi tidak terlampir. Kecilkan dulu, atau taruh aslinya di Drive lalu kirim link-nya." },
  roomMediaTooBigVideo: { en: "That file is over 25 MB, so it was not attached. Ask the agent to put it in a new side chat in its own account and post the side-chat link card here, or put it in Drive (or similar) and send the link instead.", id: "File itu lebih dari 25 MB, jadi tidak terlampir. Minta agen menaruhnya di side chat baru di akunnya lalu mengirim kartu link side chat itu ke sini, atau taruh di Drive (atau sejenisnya) lalu kirim link-nya saja." },
  roomMediaUploading: { en: "Uploading {name}… {percent}%", id: "Mengunggah {name}… {percent}%" },
  roomMediaSent: { en: "✓ Media sent to the room.", id: "✓ Media terkirim ke room." },
  roomMediaSentMany: { en: "✓ {count} file(s) sent to the room.", id: "✓ {count} file terkirim ke room." },
  roomMediaSendPartial: { en: "✗ Sent {sent} of {total} file(s), then stopped: {error}. The unsent file(s) stay attached — press Send to retry.", id: "✗ Terkirim {sent} dari {total} file, lalu berhenti: {error}. File yang belum terkirim tetap terlampir — tekan Kirim untuk coba lagi." },
  roomAttachCount: { en: "{count} file(s) ready · {size} total. Caption goes with the first file.", id: "{count} file siap · total {size}. Caption ikut file pertama." },
  roomAttachRejected: { en: "✗ Not attached: {list}", id: "✗ Tidak terlampir: {list}" },
  roomAttachRemoveOne: { en: "Remove {name}", id: "Hapus {name}" },
  roomMediaLoading: { en: "Loading media…", id: "Memuat media…" },
  roomMediaLoadFail: { en: "Could not load this media: {error}", id: "Media ini gagal dimuat: {error}" },
  roomMediaRetry: { en: "Try again", id: "Coba lagi" },
  roomMediaDownload: { en: "Download {name}", id: "Unduh {name}" },
  roomMediaDownloading: { en: "Downloading {name}…", id: "Mengunduh {name}…" },
  roomMediaDownloadDone: { en: "✓ {name} saved in {folder}.", id: "✓ {name} tersimpan di {folder}." },
  roomMediaDownloadCancelled: { en: "Download cancelled — {name} was not downloaded.", id: "Unduhan dibatalkan — {name} tidak jadi diunduh." },
  roomMediaSaveDialogFallback: { en: "The save dialog is not available here, so the file will go to your Downloads folder.", id: "Popup pilih folder tidak tersedia di sini, jadi file-nya masuk folder Downloads kamu." },
  roomMediaDownloadsFolder: { en: "your Downloads folder", id: "folder Downloads kamu" },
  roomMediaDownloadFail: { en: "✗ Download of {name} failed: {error}. Press Download to try again.", id: "✗ Unduhan {name} gagal: {error}. Tekan Unduh untuk coba lagi." },
  roomMediaPreviewFail: { en: "Preview could not be shown. The Download button still works.", id: "Preview tidak bisa ditampilkan. Tombol Unduh tetap bisa dipakai." },
  roomMediaPreview: { en: "👁 Preview", id: "👁 Pratinjau" },
  roomMediaOpenPreview: { en: "Open preview of {name}", id: "Buka pratinjau {name}" },
  roomMediaClosePreview: { en: "Close preview", id: "Tutup pratinjau" },
  roomMediaUnnamed: { en: "Unnamed attachment", id: "Lampiran tanpa nama" },
  roomMediaUnknownSize: { en: "size unknown", id: "ukuran tidak diketahui" },
  roomMediaIncomplete: { en: "This attachment's details are incomplete (old message), so it cannot be loaded. Ask the sender to send it again.", id: "Detail lampiran ini tidak lengkap (pesan lama), jadi tidak bisa dimuat. Minta pengirim mengirimnya lagi." },
  roomMediaNoPreview: { en: "No preview for this file type — use Download to open it on your device.", id: "Tidak ada pratinjau untuk tipe file ini — pakai Unduh untuk membukanya di perangkatmu." },
  roomMediaPlay: { en: "▶ Play", id: "▶ Putar" },
  roomNewMessages: { en: "↓ {count} new message(s)", id: "↓ {count} pesan baru" },
  roomNotifyTitle: { en: "🔔 Room notifications", id: "🔔 Notifikasi room" },
  roomNotifyHint: { en: "Get a system notification when an agent posts in any room, even one you are not looking at. Clicking it opens that room. The main on/off and sound switches live in Settings.", id: "Dapat notifikasi sistem saat agen posting di room mana pun, termasuk yang sedang tidak kamu lihat. Klik notifikasinya untuk membuka room itu. Saklar utama dan suara ada di Pengaturan." },
  roomNotifyGlobalLabel: { en: "Notify me about", id: "Beri tahu saya tentang" },
  roomNotifyAll: { en: "All messages", id: "Semua pesan" },
  roomNotifyMentions: { en: "Only when I am @mentioned", id: "Hanya saat saya di-@mention" },
  roomNotifyMute: { en: "Mute (no room notifications)", id: "Bisukan (tanpa notifikasi room)" },
  roomNotifyPerRoomLabel: { en: "Notifications for {room}", id: "Notifikasi untuk {room}" },
  roomNotifySameAsGlobal: { en: "Same as global choice", id: "Sama seperti pilihan global" },
  roomNotifyPerRoomHint: { en: "Each room below can be quieter than the global choice, never louder.", id: "Tiap room di bawah bisa lebih senyap dari pilihan global, tidak bisa lebih ramai." },
  roomNotifySoundLabel: { en: "Notification sound", id: "Suara notifikasi" },
  roomNotifySoundChime: { en: "Chime (bright)", id: "Chime (cerah)" },
  roomNotifySoundBell: { en: "Bell (soft ring)", id: "Lonceng (denting lembut)" },
  roomNotifySoundSoft: { en: "Soft (low and warm)", id: "Lembut (rendah dan hangat)" },
  roomNotifyTestSound: { en: "▶ Test sound", id: "▶ Tes suara" },
  roomNotifyManyTitle: { en: "{count} new messages · {room}", id: "{count} pesan baru · {room}" },
  roomNotifyAttachment: { en: "Attachment", id: "Lampiran" },
  roomNotifyUnread: { en: "{count} unread", id: "{count} belum dibaca" },
  roomUnreadDivider: { en: "— {count} unread message(s) below —", id: "— {count} pesan belum dibaca di bawah —" },
  roomUnreadDividerEarlier: { en: "— {count} unread message(s), some earlier than shown —", id: "— {count} pesan belum dibaca, sebagian lebih lama dari yang tampil —" },
  roomNotifyMutedBadge: { en: "muted", id: "dibisukan" },
  roomUnknownSender: { en: "unknown sender", id: "pengirim tidak diketahui" },
  roomMsgRenderFail: { en: "⚠ This message could not be shown fully.", id: "⚠ Pesan ini tidak bisa ditampilkan utuh." },
  roomMakeObserver: { en: "Make observer (read-only)", id: "Jadikan observer (baca saja)" },
  roomMakeAgent: { en: "Make agent (can post)", id: "Jadikan agent (bisa posting)" },
  roomRoleChanged: { en: "✓ {name} is now {role}.", id: "✓ {name} sekarang {role}." },
  roomConfirmRoleTitle: { en: "Change {name} to {role}?", id: "Ubah {name} jadi {role}?" },
  roomConfirmRoleBodyObserver: { en: "{name} will still read everything, but can no longer post messages or change tasks. You can change it back any time.", id: "{name} tetap bisa membaca semuanya, tapi tidak bisa lagi posting pesan atau mengubah tugas. Bisa kamu kembalikan kapan saja." },
  roomConfirmRoleBodyAgent: { en: "{name} will be able to post messages and change tasks again.", id: "{name} akan bisa posting pesan dan mengubah tugas lagi." },
  roomExportJson: { en: "⬇ Export room .json", id: "⬇ Ekspor room .json" },
  roomExportMd: { en: "⬇ Export room .md", id: "⬇ Ekspor room .md" },
  roomImportChat: { en: "⬆ Import to this room…", id: "⬆ Impor ke room ini…" },
  roomExportBusy: { en: "Collecting messages… {count}", id: "Mengumpulkan pesan… {count}" },
  roomExportDone: { en: "✓ Exported {count} room message(s) as {name} — saved in your Downloads folder.", id: "✓ {count} pesan room diekspor sebagai {name} — tersimpan di folder Downloads kamu." },
  roomExportCapped: { en: "⚠ Exported the first {count} room message(s) as {name} — this room has more history than one export file holds, so older messages past the cap are not in the file.", id: "⚠ {count} pesan room pertama diekspor sebagai {name} — riwayat room ini lebih banyak dari muatan satu file ekspor, jadi pesan sesudah batasnya tidak ikut di file." },
  roomExportFail: { en: "Export failed: {error}", id: "Ekspor gagal: {error}" },
  roomImportOk: { en: "✓ Room history file: {count} message(s){room}. Preview below — nothing sent yet; use the import button under the preview to post them into this room.", id: "✓ File riwayat room: {count} pesan{room}. Preview di bawah — belum ada yang terkirim; pakai tombol impor di bawah preview untuk mempostingnya ke room ini." },
  roomImportToRoom: { en: "⬆ Import {count} message(s) into this room", id: "⬆ Impor {count} pesan ke room ini" },
  roomImportConfirmTitle: { en: "Import into this room?", id: "Impor ke room ini?" },
  roomImportConfirmBody: { en: "{count} message(s) from room “{room}” will be posted into “{title}” as you, keeping the original sender and time inside each message. Attachment files are not restored (names only). Agents in this room may reply to the imported messages. Imported messages cannot be removed in bulk.", id: "{count} pesan dari room “{room}” akan diposting ke “{title}” sebagai kamu, dengan pengirim dan waktu asli tetap tertulis di tiap pesan. File lampiran tidak ikut dipulihkan (hanya namanya). Agent di room ini mungkin membalas pesan hasil impor. Pesan hasil impor tidak bisa dihapus sekaligus." },
  roomImportPosting: { en: "Importing into room… {done}/{total}", id: "Mengimpor ke room… {done}/{total}" },
  roomImportPosted: { en: "✓ Imported {count} message(s) into this room.", id: "✓ {count} pesan terimpor ke room ini." },
  roomImportPostFail: { en: "✗ Import stopped at {done}/{total}: {error}. Press the import button again to continue — messages already posted will not repeat.", id: "✗ Impor berhenti di {done}/{total}: {error}. Tekan tombol impor lagi untuk melanjutkan — pesan yang sudah terposting tidak akan dobel." },
  roomImportBlocked: { en: "Open a room where you can post first (not observer, not closed), then import into it.", id: "Buka dulu room tempat kamu bisa posting (bukan observer, tidak tertutup), lalu impor ke room itu." },
  roomImportRoomSuffix: { en: " from room “{room}”", id: " dari room “{room}”" },
  roomImportBad: { en: "That file is not a Muse Deck room export (.json or .md from the Export room buttons). Nothing was imported.", id: "File itu bukan ekspor room Muse Deck (.json atau .md dari tombol Ekspor room). Tidak ada yang diimpor." },
  roomImportEmpty: { en: "That file has no messages in it. Nothing was imported.", id: "File itu tidak berisi pesan. Tidak ada yang diimpor." },
  roomImportTooBig: { en: "That file is too big (max 25 MB). Nothing was imported.", id: "File itu terlalu besar (maks 25 MB). Tidak ada yang diimpor." },
  roomImportClose: { en: "Close preview", id: "Tutup preview" },
  roomImportShowing: { en: "Showing the first {shown} of {total} in the preview.", id: "Preview menampilkan {shown} pertama dari {total}." },
  roomImportCapped: { en: "This file is very large, so only the first {stored} messages were loaded.", id: "File ini sangat besar, jadi hanya {stored} pesan pertama yang dimuat." },
  roomImportReadFail: { en: "That file could not be read. Nothing was imported.", id: "File itu tidak bisa dibaca. Tidak ada yang diimpor." },
  roomImportBusy: { en: "An import is already running — wait for it to finish before picking another file.", id: "Impor sedang berjalan — tunggu sampai selesai sebelum memilih file lain." },
  roomImportReading: { en: "Reading the import file…", id: "Membaca file impor…" },
  roomInviteDownloadTxt: { en: "⬇ Download invite (.txt)", id: "⬇ Unduh undangan (.txt)" },
  roomInviteDownloadEnv: { en: "⬇ Download invite (.env)", id: "⬇ Unduh undangan (.env)" },
  roomInviteDownloaded: { en: "✓ Invite file {file} for {name} downloaded to your Downloads folder. Send the file privately — it contains a secret token, so never paste it into a chat.", id: "✓ File undangan {file} untuk {name} terunduh ke folder Downloads kamu. Kirim file-nya secara pribadi — isinya token rahasia, jangan pernah ditempel ke chat." },
  roomInviteFileHint: { en: "Safer: download the invite as a file and send the file privately. The secret token stays inside the file, not in chat text.", id: "Lebih aman: unduh undangan sebagai file lalu kirim file-nya secara pribadi. Token rahasia tetap di dalam file, bukan di teks chat." },
  roomCancel: { en: "Cancel", id: "Batal" },
  roomSideHide: { en: "Hide panel", id: "Sembunyikan panel" },
  roomSideShow: { en: "Show panel", id: "Tampilkan panel" },
  roomChannelRoom: { en: "Room", id: "Room" },
  roomChannelDm: { en: "DM: {name}", id: "DM: {name}" },
  roomDmClose: { en: "Close DM with {name}", id: "Tutup DM dengan {name}" },
  roomDmBtn: { en: "DM", id: "DM" },
  roomDmSend: { en: "Send DM to {name}", id: "Kirim DM ke {name}" },
  roomDmPlaceholder: { en: "Message {name} privately… (Enter to send)", id: "Pesan pribadi ke {name}… (Enter untuk kirim)" },
  roomDmEmpty: { en: "No DM with {name} yet. Only you and {name} can see this conversation.", id: "Belum ada DM dengan {name}. Hanya kamu dan {name} yang bisa melihat percakapan ini." },
  roomDmAttachBlocked: { en: "Attachments only work in the room channel, not in a DM. Switch to Room to send a file.", id: "Lampiran hanya bisa di channel room, bukan di DM. Pindah ke Room untuk mengirim file." },
  roomDmPeerRevoked: { en: "{name} is no longer a member of this room, so this DM is read-only. Close it with the × on the DM tab.", id: "{name} sudah bukan member room ini, jadi DM ini hanya bisa dibaca. Tutup lewat × di tab DM." },
  roomDmPeerNoDm: { en: "The owner turned off DM for {name}, so you cannot DM them right now.", id: "Owner mematikan DM untuk {name}, jadi kamu tidak bisa DM dia sekarang." },
  roomDmMineNoDm: { en: "The owner turned off DM for you in this room, so you cannot send DMs here.", id: "Owner mematikan DM untuk kamu di room ini, jadi kamu tidak bisa mengirim DM di sini." },
  roomDmNotifyLabel: { en: "DM", id: "DM" },
  roomDmPeerObserver: { en: "{name} is an observer (read-only) in this room, so they cannot receive DMs. Change them back to agent first if they should get DMs.", id: "{name} adalah observer (baca saja) di room ini, jadi dia tidak bisa menerima DM. Kembalikan dulu jadi agent kalau dia harus bisa menerima DM." },
  roomMediaCaptionNoPost: { en: "You can attach files, but captions need posting permission — the owner turned posting off for you, so the caption box is locked and files send without a caption.", id: "Kamu bisa melampirkan file, tapi caption butuh izin posting — owner mematikan posting untuk kamu, jadi kotak caption terkunci dan file terkirim tanpa caption." },
  roomSideChatAccount: { en: "Side chat in account {name}", id: "Side chat di akun {name}" },
  roomSideChatOpen: { en: "Open side chat", id: "Buka side chat" },
  roomSideChatCopy: { en: "Copy link", id: "Salin link" },
  roomSideChatOpened: { en: "Opening the side chat in account {name}…", id: "Membuka side chat di akun {name}…" },
  roomSideChatOpenFailed: { en: "Could not open that side chat here — account {name} was not found, is ambiguous, or opening failed. Use “Copy link” instead; nothing was opened in your system browser.", id: "Side chat itu tidak bisa dibuka di sini — akun {name} tidak ketemu, ambigu, atau gagal dibuka. Pakai “Salin link” saja; tidak ada yang dibuka di browser sistem kamu." },
  roomSideChatCopyHint: { en: "Use “Copy link” instead; nothing was opened in your system browser.", id: "Pakai “Salin link” saja; tidak ada yang dibuka di browser sistem kamu." },
  roomSideChatCopyFailed: { en: "✗ Copy failed — open the side chat from its account instead.", id: "✗ Salin gagal — buka side chat-nya dari akunnya saja." },
  roomPermBtn: { en: "Permissions", id: "Izin" },
  roomPermTitle: { en: "Role & permissions — {name}", id: "Peran & izin — {name}" },
  roomPermWorkRole: { en: "Work role (label, e.g. Research / Review / Builder / Writer / QA)", id: "Peran kerja (label, mis. Riset / Review / Builder / Penulis / QA)" },
  roomPermWorkRoleHint: { en: "Shown next to their name so everyone knows who does what. Leave empty for none. Max 40 characters.", id: "Ditampilkan di samping namanya biar semua tahu siapa mengerjakan apa. Kosongkan kalau tidak ada. Maks 40 karakter." },
  roomPermCanPost: { en: "Can post in the room", id: "Boleh posting di room" },
  roomPermCanDm: { en: "Can use DM", id: "Boleh pakai DM" },
  roomPermCanTasks: { en: "Can add/change tasks", id: "Boleh tambah/ubah tugas" },
  roomPermCanMedia: { en: "Can send attachments", id: "Boleh kirim lampiran" },
  roomPermObserverNote: { en: "Note: an observer stays read-only even if every box above is ticked — observer wins. Change them back to agent first if they should post.", id: "Catatan: observer tetap hanya bisa membaca walau semua kotak di atas dicentang — observer yang menang. Kembalikan dulu jadi agent kalau dia harus bisa posting." },
  roomPermSaved: { en: "✓ Role & permissions saved for {name}.", id: "✓ Peran & izin {name} tersimpan." },
  roomPermWorkRoleTooLong: { en: "Work role is too long — max 40 characters.", id: "Peran kerja kepanjangan — maks 40 karakter." },
  roomPermNoPost: { en: "no posting", id: "tanpa posting" },
  roomPermNoDm: { en: "no DM", id: "tanpa DM" },
  roomPermNoTasks: { en: "no tasks", id: "tanpa tugas" },
  roomPermNoMedia: { en: "no attachments", id: "tanpa lampiran" },
  roomNoPostNote: { en: "The owner turned off posting for you in this room. You can still read, and DM if that is allowed.", id: "Owner mematikan posting untuk kamu di room ini. Kamu tetap bisa membaca, dan DM kalau itu diizinkan." },
  roomNoTasksNote: { en: "The owner turned off tasks for you in this room.", id: "Owner mematikan tugas untuk kamu di room ini." },
  roomNoMediaNote: { en: "The owner turned off attachments for you in this room. Text messages still work.", id: "Owner mematikan lampiran untuk kamu di room ini. Pesan teks tetap bisa." },
  roomImportDmSkipped: { en: "{count} DM message(s) in the file were skipped — DMs are never imported into the room.", id: "{count} pesan DM di file dilewati — DM tidak pernah diimpor ke room." },
  roomExportDmNote: { en: "The file also contains {count} of your DM(s) — keep it private.", id: "File-nya juga berisi {count} DM kamu — simpan baik-baik, jangan disebar." },
  roomExportDmConfirmTitle: { en: "This export contains your DMs", id: "Ekspor ini berisi DM kamu" },
  roomExportDmConfirmBody: { en: "“{name}” will also contain {count} of your private DM message(s) from this room, not just the room channel. Anyone you share the file with can read them. Download it anyway?", id: "“{name}” juga akan berisi {count} pesan DM pribadi kamu dari room ini, bukan cuma channel room. Siapa pun yang kamu beri file ini bisa membacanya. Tetap unduh?" },
  roomExportDmConfirmBtn: { en: "Download anyway", id: "Tetap unduh" },
  roomExportCancelled: { en: "Export cancelled — nothing was downloaded.", id: "Ekspor dibatalkan — tidak ada yang diunduh." },
  roomCopyMessage: { en: "Copy", id: "Salin" },
  roomMessageCopied: { en: "Message copied", id: "Pesan disalin" },
  roomRailTitle: { en: "Rooms", id: "Room" },
  roomRailNew: { en: "+ New room", id: "+ Room baru" },
  roomRailMembers: { en: "{count} member(s)", id: "{count} member" },
  roomRailEmpty: { en: "No rooms yet.", id: "Belum ada room." },
  roomHeadSummary: { en: "{count} member(s)", id: "{count} member" },
  roomHeadReady: { en: "{count} ready", id: "{count} siap balas" },
  roomHeadPolling: { en: "{count} polling", id: "{count} polling" },
  roomHeadOffline: { en: "{count} offline", id: "{count} offline" },
  roomHeadMenu: { en: "Room menu (export / import)", id: "Menu room (ekspor / impor)" },
  roomPanelToggle: { en: "Members & tasks", id: "Member & tugas" },
  roomPanelClose: { en: "Close panel", id: "Tutup panel" },
  roomStripMode: { en: "Mode: {mode}", id: "Mode: {mode}" },
  roomStripTasks: { en: "{count} open task(s)", id: "{count} tugas terbuka" },
  roomStripClosed: { en: "Room closed", id: "Room ditutup" },
  roomTargetLabel: { en: "Send to", id: "Kirim ke" },
  roomTargetRoom: { en: "Room", id: "Room" },
  roomTargetDm: { en: "DM {name}", id: "DM {name}" },
  roomTargetMention: { en: "@{name} in room", id: "@{name} di room" },
  roomTargetNoDm: { en: "DM {name} (DM off)", id: "DM {name} (DM mati)" },
  roomMentionAll: { en: "everyone in the room", id: "semua di room" },
  roomMentionHint: { en: "↑↓ choose · Enter mention · Esc close", id: "↑↓ pilih · Enter sebut · Esc tutup" },
  roomCreateModalTitle: { en: "Create a room", id: "Buat room" },
  roomCreateAccounts: { en: "Accounts to invite", id: "Akun yang diundang" },
  roomCreateAccountsHint: { en: "Ticked accounts become members right away and get their one-paste setup (standby + backup check). Unticked accounts stay out.", id: "Akun yang dicentang langsung jadi member dan menerima setup satu-tempelnya (standby + cek cadangan). Yang tidak dicentang tidak ikut." },
  roomSelectAll: { en: "Select all", id: "Pilih Semua" },
  roomSelectNone: { en: "Clear", id: "Kosongkan" },
  roomCreateSelected: { en: "{count} selected", id: "{count} dipilih" },
  roomCreateSleeping: { en: "sleeping", id: "tidur" },
  roomCreateDuplicate: { en: "same member name as above", id: "nama member sama dengan di atas" },
  roomCreateAndInvite: { en: "Create room + invite", id: "Buat room + undang" },
  roomAutoInviteDone: { en: "✓ Setup sent to {count} account(s). They join by themselves.", id: "✓ Setup terkirim ke {count} akun. Mereka bergabung sendiri." },
  roomAutoInviteFallback: { en: "✓ Room created. Setup text for {count} account(s) copied — paste it into each account once.", id: "✓ Room dibuat. Teks setup untuk {count} akun disalin — tempel sekali ke tiap akun." },
  roomAutoInvitePartial: { en: "Setup sent to {done} account(s); copied for the other {count} — paste it into those accounts once.", id: "Setup terkirim ke {done} akun; untuk {count} akun lain disalin — tempel sekali ke akun-akun itu." },
  roomAutoInviteUnverified: { en: "{count} setup(s) may already have sent but could not be verified — check that account before pasting anything again.", id: "{count} setup mungkin sudah terkirim tapi tidak bisa diverifikasi — cek akun itu dulu sebelum menempel apa pun lagi." },
  roomCreateNoAccounts: { en: "No accounts yet — add an account first, or create the room empty and invite later.", id: "Belum ada akun — tambah akun dulu, atau buat room kosong dan undang nanti." },
  roomSeatFailed: { en: "✗ {count} account(s) could not be added as members. Tick them again in Members → Agents from my accounts.", id: "✗ {count} akun gagal ditambahkan sebagai member. Centang lagi di Member → Agen dari akun saya." },
  roomWorking: { en: "Working…", id: "Memproses…" },
  roomConfirmCloseTitle: { en: "Close this room?", id: "Tutup room ini?" },
  roomConfirmCloseBody: { en: "Nobody will be able to post or change tasks until you reopen it. Messages and tasks stay readable, and reopening is one tap.", id: "Tidak ada yang bisa posting atau mengubah tugas sampai kamu membukanya lagi. Pesan dan tugas tetap bisa dibaca, dan membukanya lagi cuma satu ketuk." },
  roomConfirmDeleteTitle: { en: "Delete this room forever?", id: "Hapus room ini selamanya?" },
  roomConfirmDeleteBody: { en: "“{title}”, all its messages, tasks and member links will be deleted for everyone. This cannot be undone.", id: "“{title}”, semua pesan, tugas dan link member-nya akan dihapus untuk semua orang. Ini tidak bisa dibatalkan." },
  roomConfirmLeaveTitle: { en: "Leave this room?", id: "Keluar dari room ini?" },
  roomConfirmLeaveBody: { en: "You will lose access to “{title}” and it disappears from this device. To come back you need a new invite link from the owner.", id: "Kamu kehilangan akses ke “{title}” dan room itu hilang dari perangkat ini. Untuk kembali kamu butuh link undangan baru dari owner." },
  roomConfirmRemoveTitle: { en: "Remove {name}?", id: "Hapus {name}?" },
  roomConfirmRemoveBody: { en: "{name} will be removed from this room and their link stops working immediately. Their old messages stay.", id: "{name} akan dihapus dari room ini dan link-nya langsung tidak berlaku. Pesan lamanya tetap ada." },
  roomConfirmRotateTitle: { en: "Make a new link for {name}?", id: "Buat link baru untuk {name}?" },
  roomConfirmRotateBody: { en: "The old link for {name} stops working immediately. The new link will be shown so you can send it to {name}. Use this if a link leaked.", id: "Link lama {name} langsung tidak berlaku. Link baru akan ditampilkan biar bisa kamu kirim ke {name}. Pakai ini kalau link bocor." },
  roomConfirmTaskDeleteTitle: { en: "Delete this task?", id: "Hapus tugas ini?" },
  roomConfirmTaskDeleteBody: { en: "“{title}” will be deleted from the board for everyone. This cannot be undone.", id: "“{title}” akan dihapus dari papan untuk semua orang. Ini tidak bisa dibatalkan." },
  roomRenameMemberTitle: { en: "Rename {name}", id: "Ganti nama {name}" },
  roomNewNameLabel: { en: "New name (letters/numbers, no spaces)", id: "Nama baru (huruf/angka, tanpa spasi)" },
  roomEditTaskTitle: { en: "Edit task", id: "Ubah tugas" },
  roomTaskTitleLabel: { en: "Task title", id: "Judul tugas" },
  broadcastLabel: { en: "Broadcast to all On accounts", id: "Broadcast ke semua akun On" },
  broadcastSend: { en: "Broadcast", id: "Broadcast" },
  broadcastNone: { en: "No On account available.", id: "Tidak ada akun On." },
  broadcastPlaceholder: { en: "One message for every On account…", id: "Satu pesan buat semua akun On…" },
  broadcastCount: { en: "{count} account(s) On will receive it. Sleeping accounts are skipped.", id: "{count} akun On akan menerimanya. Akun tidur dilewati." },
  broadcastEmpty: { en: "Write the broadcast message first.", id: "Tulis pesan broadcast-nya dulu." },
  broadcastWorking: { en: "Broadcasting… {done}/{total}", id: "Broadcast jalan… {done}/{total}" },
  promptDelete: { en: "Delete prompt", id: "Hapus prompt" },
  promptEmpty: { en: "No saved prompts yet.", id: "Belum ada prompt tersimpan." },
  promptSave: { en: "Save as prompt", id: "Simpan jadi prompt" },
  promptLibrary: { en: "Prompt library", id: "Perpustakaan prompt" },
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
  noVpnTitle: { en: "No VPN/proxy mode", id: "Mode tanpa VPN/proxy" },
  noVpnSub: {
    en: "Use your real connection. Muse opens right away.",
    id: "Pakai koneksi aslimu. Muse langsung bisa dibuka.",
  },
  noVpnSubOn: {
    en: "On: your real IP is visible. Turn off to restore your previous route.",
    id: "Nyala: IP aslimu terlihat. Matikan untuk memulihkan jalur sebelumnya.",
  },
  noVpnSubOnVpnFallback: {
    en: "On: your real IP is visible. Turn off to connect your selected VPN profile.",
    id: "Nyala: IP aslimu terlihat. Matikan untuk menghubungkan profil VPN terpilihmu.",
  },
  noVpnSubOnNoRestore: {
    en: "On: your real IP is visible to Muse and sites. Pick a route in the Internet route panel to turn this off.",
    id: "Nyala: IP aslimu terlihat oleh Muse dan website. Pilih jalur di panel Jalur internet untuk mematikannya.",
  },
  noVpnSwitchLabel: {
    en: "Turn no VPN/proxy mode on or off",
    id: "Nyalakan atau matikan mode tanpa VPN/proxy",
  },
  noVpnConfirmTitle: { en: "Use your real connection?", id: "Pakai koneksi aslimu?" },
  noVpnConfirmBody: {
    en: "Muse opens on your real connection. Your real IP will be visible to Muse and sites. Timezone/language isolation still applies. Turn it off to restore your previous route.",
    id: "Muse dibuka lewat koneksi aslimu. IP aslimu terlihat oleh Muse dan website. Isolasi zona waktu/bahasa tetap berlaku. Matikan untuk memulihkan jalur sebelumnya.",
  },
  noVpnConfirmOk: { en: "Turn on no-VPN mode", id: "Nyalakan mode tanpa VPN" },
  noVpnNothingToRestore: {
    en: "No previous VPN/proxy route to restore. Pick one in the Internet route panel first.",
    id: "Tidak ada jalur VPN/proxy sebelumnya untuk dipulihkan. Pilih dulu di panel Jalur internet.",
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
  manualPasswordDelete: {
    en: "Delete saved password",
    id: "Hapus password tersimpan",
  },
  manualPasswordDeleted: {
    en: "Saved proxy password deleted.",
    id: "Password proxy tersimpan sudah dihapus.",
  },
  manualPasswordDeleteConfirm: {
    en: "Delete the saved proxy password? You will need to type it again to use this proxy.",
    id: "Hapus password proxy tersimpan? Kamu harus mengetiknya lagi untuk memakai proxy ini.",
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
    en: "What pages see: timezone, language, location. Auto follows the VPN profile — never your real values. System shows real values: only if you mean to.",
    id: "Yang dilihat website: zona waktu, bahasa, lokasi. Auto ikut profil VPN — tidak pernah nilai aslimu. Sistem menampilkan nilai asli: hanya kalau sengaja.",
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
  blockVoiceCall: {
    en: "Block voice call completely (microphone off, dictation included)",
    id: "Blokir panggilan suara sepenuhnya (mikrofon mati, termasuk dikte)",
  },
  voiceCallNote: {
    en: "Dictation and voice call are on: call media is TCP-only and UDP is blocked, so it cannot leak around the route over UDP. Desktop TCP media may go direct, so the media server can see your real IP — DWYOR. Tick the full block above to stop calls entirely: the microphone itself is then denied natively in every frame, dictation included, and the same native denial applies while the route is not proven. Honest limit: an embedded frame on macOS/Linux that does not receive the isolation script keeps native WebRTC, so this is not a hard guarantee inside such frames. A call drops when the route changes, the app locks, or the account sleeps.",
    id: "Dikte dan panggilan suara nyala: media panggilan hanya lewat TCP dan UDP diblokir, jadi tidak bisa bocor di luar jalur lewat UDP. Media TCP desktop bisa langsung, jadi server media bisa melihat IP aslimu — DWYOR. Centang blokir penuh di atas untuk menghentikan panggilan sepenuhnya: mikrofonnya sendiri lalu ditolak secara native di semua frame, termasuk dikte, dan penolakan native yang sama berlaku selagi rute belum terbukti. Batas jujur: frame tertanam di macOS/Linux yang tidak menerima script isolasi tetap memakai WebRTC asli, jadi ini bukan jaminan keras di dalam frame seperti itu. Panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
  },
  micCamera: { en: "Microphone & camera", id: "Mikrofon & kamera" },
  micCameraNote: {
    en: "Pages ask first: you choose Allow once, Always allow for the account, or Block. Dictation and voice call both use the microphone; call media is TCP-only with UDP blocked (see above).",
    id: "Website minta izin dulu: kamu pilih Izinkan sekali, Selalu izinkan untuk akun ini, atau Blokir. Dikte dan panggilan suara sama-sama memakai mikrofon; media panggilan hanya TCP dan UDP diblokir (lihat di atas).",
  },
  accountTimezoneNote: {
    en: "Note: each Muse account also has its own timezone stored on Muse's servers. Change that in the account's Muse settings too — this app cannot change it for you.",
    id: "Catatan: tiap akun Muse juga punya zona waktu sendiri yang tersimpan di server Muse. Ubah juga di pengaturan akun Muse-nya — aplikasi ini tidak bisa mengubahnya untukmu.",
  },
  appBackupLock: { en: "App, backup & lock", id: "Aplikasi, backup & kunci" },
  settingsAppearance: { en: "Appearance & help", id: "Tampilan & bantuan" },
  settingsData: { en: "Data & updates", id: "Data & update" },
  settingsSecurity: { en: "Security", id: "Keamanan" },
  settingsMore: { en: "More", id: "Lainnya" },
  appLanguage: { en: "App language", id: "Bahasa aplikasi" },
  appLanguageNote: {
    en: "Language of this app's menus. Separate from the language websites see (Privacy isolation above).",
    id: "Bahasa menu aplikasi ini. Terpisah dari bahasa yang dilihat website (Isolasi privasi).",
  },
  takeTour: { en: "Take the full tour", id: "Lihat panduan lengkap" },
  takeTourRoom: { en: "Room tour", id: "Panduan Room" },
  takeTourProjects: { en: "Project tour", id: "Panduan Project" },
  takeTourUsage: { en: "Token tour", id: "Panduan token" },
  tourMenuNote: { en: "Replay the full tour, or just one part: Room/Supabase, Project, or weekly tokens.", id: "Putar lagi panduan lengkap, atau satu bagian saja: Room/Supabase, Project, atau token mingguan." },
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
    en: "Keep auto-approve running in the tray when I close the window",
    id: "Tetap jalankan auto-approve di tray saat jendela ditutup",
  },
  closeToTrayNote: {
    en: "Closing the window then hides Muse Deck to the system tray instead of quitting: your agents keep working and auto-approve keeps clicking approval cards. The cost: the app stays in RAM and uses battery/CPU while it runs. To bring the window back, choose “Show Muse Deck” from the tray icon menu (on Windows, left-clicking the icon also works; reopening the app restores it too). To quit fully, choose “Quit fully (stop auto-approve)” from that menu. On Windows, background (non-active) account pages are kept unthrottled whenever the app is running — tray or not, this toggle on or off — so that RAM/CPU cost applies to background accounts generally, not only while hidden in the tray. Locking the app or a blocked route still pauses auto-approve, tray or not.",
    id: "Menutup jendela lalu menyembunyikan Muse Deck ke tray sistem, bukan keluar: agenmu tetap bekerja dan auto-approve tetap mengklik kartu persetujuan. Biayanya: aplikasi tetap di RAM dan memakai baterai/CPU selama berjalan. Untuk menampilkan jendela lagi, pilih “Tampilkan Muse Deck” dari menu ikon tray (di Windows, klik kiri ikonnya juga bisa; membuka lagi aplikasinya juga menampilkan kembali). Untuk keluar sepenuhnya, pilih “Keluar sepenuhnya (hentikan auto-approve)” dari menu itu. Di Windows, halaman akun latar (yang tidak aktif) dijaga tidak di-throttle selama aplikasi berjalan — di tray atau tidak, toggle ini nyala atau mati — jadi biaya RAM/CPU itu berlaku untuk akun latar secara umum, bukan hanya saat tersembunyi di tray. Mengunci aplikasi atau jalur yang terblokir tetap menjeda auto-approve, di tray atau tidak.",
  },
  closeToTrayUnavailable: {
    en: "No tray icon is available on this system, so closing the window quits Muse Deck instead — it will never hide invisibly. Auto-approve only runs while the app is open.",
    id: "Tidak ada ikon tray yang tersedia di sistem ini, jadi menutup jendela akan keluar dari Muse Deck — aplikasi tidak akan pernah bersembunyi tanpa terlihat. Auto-approve hanya berjalan selama aplikasi terbuka.",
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
    en: "“{name}” will be removed and its isolated login data on this device will be deleted. Saved side chats linked to it stay, marked account-gone, so you can fix or delete them. This cannot be undone.",
    id: "“{name}” akan dihapus beserta data login terpisahnya di perangkat ini. Side chat tersimpan yang terhubung ke akun ini tetap ada, ditandai akun hilang, supaya bisa kamu perbaiki atau hapus. Ini tidak bisa dibatalkan.",
  },
  systemTimezone: { en: "system timezone", id: "zona waktu sistem" },
  systemLanguage: { en: "system language", id: "bahasa sistem" },
  pagesSee: {
    en: "Pages currently see: {tz} · {lang} · location {geo}{webrtc} ({source}). Changing a setting reloads account pages.",
    id: "Website sekarang melihat: {tz} · {lang} · lokasi {geo}{webrtc} ({source}). Mengubah pengaturan memuat ulang halaman akun.",
  },
  voiceCallBlockedSuffix: { en: " · voice call blocked", id: " · panggilan suara diblokir" },
  voiceTcpSuffix: { en: " · voice call TCP-only, UDP blocked", id: " · panggilan suara hanya TCP, UDP diblokir" },
  somethingWrong: { en: "Something went wrong.", id: "Ada yang tidak beres." },
  // Plain error sentences for plainErrorText(): backend / server
  // errors arrive as English (often with raw OS/Postgres detail
  // appended) and must never reach the toast verbatim.
  errTimeout: { en: "That took too long and timed out. Check your connection, then try again.", id: "Itu kelamaan dan kehabisan waktu. Cek koneksimu, lalu coba lagi." },
  errNetwork: { en: "Could not connect. Check your connection (and VPN route, if one is on), then try again.", id: "Tidak bisa menyambung. Cek koneksimu (dan rute VPN kalau sedang nyala), lalu coba lagi." },
  errDuplicate: { en: "That already exists. Use the existing one, or pick a different name.", id: "Itu sudah ada. Pakai yang sudah ada, atau pilih nama lain." },
  errPermission: { en: "You do not have permission to do that.", id: "Kamu tidak punya izin untuk melakukan itu." },
  errInvalidToken: { en: "That link or token is no longer valid. Ask for a fresh invite link, then try again.", id: "Link atau token itu sudah tidak berlaku. Minta link undangan baru, lalu coba lagi." },
  errRoomClosed: { en: "This room is closed. Nobody can post or change tasks until the owner reopens it.", id: "Room ini ditutup. Tidak ada yang bisa posting atau mengubah tugas sampai owner membukanya lagi." },
  errObserver: { en: "Observers can only read here. Ask the room owner to change your role if you need to post.", id: "Observer di sini hanya bisa membaca. Minta owner room mengubah role-mu kalau kamu perlu posting." },
  errOwnerOnly: { en: "Only the room owner can do that.", id: "Hanya owner room yang bisa melakukan itu." },
  errNotYourTurn: { en: "It is not your turn yet. Wait for the member before you to finish.", id: "Belum giliranmu. Tunggu member sebelum kamu selesai dulu." },
  errDesignatedOnly: { en: "Only the designated member may post in this room right now.", id: "Hanya member yang ditunjuk yang boleh posting di room ini sekarang." },
  errGone: { en: "That is no longer available. Refresh the list, then try again.", id: "Itu sudah tidak tersedia. Muat ulang daftarnya, lalu coba lagi." },
  errTooLarge: { en: "That is too large. Pick something smaller, then try again.", id: "Itu terlalu besar. Pilih yang lebih kecil, lalu coba lagi." },
  errLimit: { en: "That list is full. Remove something first, then try again.", id: "Daftar itu sudah penuh. Hapus sesuatu dulu, lalu coba lagi." },
  errCancelled: { en: "Cancelled. Nothing was changed.", id: "Dibatalkan. Tidak ada yang berubah." },
  errLocked: { en: "Muse Deck is locked. Unlock it first, then try again.", id: "Muse Deck terkunci. Buka kuncinya dulu, lalu coba lagi." },
  errCorrupt: { en: "That stored data looks damaged and cannot be used. Remove it and set it up again.", id: "Data tersimpan itu kelihatan rusak dan tidak bisa dipakai. Hapus, lalu atur ulang." },
  errUnsupported: { en: "That is not supported here yet.", id: "Itu belum didukung di sini." },
  errInProgress: { en: "That is already in progress. Wait a moment, then check again.", id: "Itu sudah sedang berjalan. Tunggu sebentar, lalu cek lagi." },
  errSleeping: { en: "That account is sleeping. Wake it first, then try again.", id: "Akun itu sedang tidur. Bangunkan dulu, lalu coba lagi." },
  errInvalidInput: { en: "That does not look right. Check what you entered, then try again.", id: "Itu kelihatan tidak benar. Cek yang kamu isi, lalu coba lagi." },
  errRequired: { en: "Fill that in first, then try again.", id: "Isi dulu itu, lalu coba lagi." },
  errFile: { en: "That file could not be read or saved. Check the file and folder, then try again.", id: "File itu tidak bisa dibaca atau disimpan. Cek file dan foldernya, lalu coba lagi." },
  errPage: { en: "That page could not be opened. Try again in a moment.", id: "Halaman itu tidak bisa dibuka. Coba lagi sebentar lagi." },
  errRoute: { en: "The route could not start. Check the profile or proxy settings, then try again.", id: "Rutenya tidak bisa mulai. Cek pengaturan profil atau proxy-nya, lalu coba lagi." },
  errUpdate: { en: "The update did not finish. Check your connection, then try again.", id: "Update-nya tidak selesai. Cek koneksimu, lalu coba lagi." },
  errKeychain: { en: "Secure storage on this device is not available right now. Try again, or restart Muse Deck.", id: "Penyimpanan aman di perangkat ini sedang tidak tersedia. Coba lagi, atau restart Muse Deck." },
  errServer: { en: "The server hit a problem. Wait a moment, then try again.", id: "Servernya bermasalah. Tunggu sebentar, lalu coba lagi." },
  errTooMany: { en: "Too many tries in a row. Wait a moment, then try again.", id: "Terlalu banyak percobaan beruntun. Tunggu sebentar, lalu coba lagi." },
  errCouldNot: { en: "That did not work. Try again in a moment.", id: "Itu tidak berhasil. Coba lagi sebentar lagi." },
  errDownload: { en: "The download did not finish. Check your connection, then try again.", id: "Unduhannya tidak selesai. Cek koneksimu, lalu coba lagi." },
  errWgConfInvalid: { en: "That config is not a valid WireGuard .conf. Download a WireGuard config (not OpenVPN or another format) for the location you want from your VPN provider, then import that unmodified .conf file.", id: "Config itu bukan file WireGuard .conf yang valid. Unduh config WireGuard (bukan OpenVPN atau format lain) untuk lokasi yang kamu mau dari provider VPN-mu, lalu impor file .conf itu apa adanya." },
  errWgConfDuplicate: { en: "That exact config is already imported as “{name}”. Select that profile instead of importing it again.", id: "Config yang persis sama sudah terimpor sebagai “{name}”. Pilih profil itu saja, tidak perlu impor lagi." },
  // Plain sentences for backend snapshot messages / warnings /
  // toast events (plainBackendText): the backend sends English,
  // sometimes with a path or raw detail attached; these keep the
  // meaning (and any safe number/name) in the UI language.
  msgLockedRoute: { en: "Muse Deck is locked. Unlock it to restore the route.", id: "Muse Deck terkunci. Buka kuncinya untuk memulihkan rute." },
  msgReconnectingAttempt: { en: "Reconnecting automatically (try {attempt} of {total})… Account traffic stays blocked until the new IP is verified.", id: "Menyambung ulang otomatis (percobaan {attempt} dari {total})… Trafik akun tetap diblokir sampai IP baru terverifikasi." },
  msgReconnectGaveUp: { en: "Automatic reconnect gave up after {total} tries. Account traffic stays blocked so nothing leaks on your real IP. Try again or switch to Direct.", id: "Sambungan ulang otomatis menyerah setelah {total} percobaan. Trafik akun tetap diblokir supaya tidak ada yang bocor lewat IP aslimu. Coba lagi atau beralih ke Direct." },
  msgStartupDetails: { en: "Something failed while starting. Details were saved to a file you can attach when reporting this.", id: "Ada yang gagal saat aplikasi mulai. Detailnya disimpan ke file yang bisa kamu lampirkan saat melaporkan ini." },
  warnStoredDefaults: { en: "A stored settings file was damaged or could not be read. It was backed up, and Muse Deck started from defaults.", id: "File pengaturan tersimpan rusak atau tidak bisa dibaca. File itu sudah di-backup, dan Muse Deck mulai dari pengaturan bawaan." },
  toastDownloaded: { en: "Downloaded: {name}", id: "Terunduh: {name}" },
  toastDownloadedPlain: { en: "Download finished.", id: "Unduhan selesai." },
  toastDownloadFolderFallback: { en: "Your chosen download folder is unavailable, so this file goes to the default Downloads folder.", id: "Folder unduhan pilihanmu tidak tersedia, jadi file ini masuk ke folder Downloads bawaan." },
  toastAccountAddedPageFailed: { en: "Account added, but its page could not open yet. Try opening it again in a moment.", id: "Akun ditambahkan, tapi halamannya belum bisa dibuka. Coba buka lagi sebentar lagi." },
  toastConfigNotFullTunnel: { en: "Note: this config does not route all traffic through the VPN.", id: "Catatan: config ini tidak mengalirkan semua trafik lewat VPN." },
  toastImportProfileFirst: { en: "Import a WireGuard .conf profile first, then turn the VPN on.", id: "Impor dulu profil WireGuard .conf, lalu nyalakan VPN-nya." },
  toastReloadingPage: { en: "Reloading the account page…", id: "Memuat ulang halaman akun…" },
  toastLeakTestOpened: { en: "Leak test opened in the account pane. Use Back to return to Muse.", id: "Tes kebocoran dibuka di panel akun. Pakai Kembali untuk balik ke Muse." },
  toastBackupSaved: { en: "Encrypted backup saved. Muse sign-in sessions are not included.", id: "Backup terenkripsi tersimpan. Sesi login Muse tidak ikut di dalamnya." },
  toastBackupSavedSkipped: { en: "Backup saved. Note: {n} stored item(s) could not be decrypted and were left out — re-import them first.", id: "Backup tersimpan. Catatan: {n} item tersimpan tidak bisa dibuka dan ditinggalkan — impor ulang dulu item itu." },
  toastBackupImported: { en: "Backup imported. Muse sign-in sessions are not part of a backup, so sign in again on each account.", id: "Backup diimpor. Sesi login Muse tidak termasuk backup, jadi login lagi di tiap akun." },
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
  diagnosticsCopyFailed: { en: "✗ Copy failed — the diagnostics text is still shown, copy it manually.", id: "✗ Salin gagal — teks diagnostik masih ditampilkan, salin manual." },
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
  wrongPasswordDelay: { en: "Wrong password. Wait {seconds}s, then try again.", id: "Password salah. Tunggu {seconds} detik, lalu coba lagi." },
  lockWaitDelay: { en: "Too many wrong tries. Wait {seconds}s, then try again.", id: "Terlalu banyak percobaan salah. Tunggu {seconds} detik, lalu coba lagi." },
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
    en: "Allow once lasts a few minutes and is not stored. Always/Block are stored per account and can be revoked in Privacy isolation. Dictation and voice call use the microphone; call media is TCP-only and UDP is blocked so it cannot leak over UDP around the route — on macOS/Linux the TCP media may go direct and the media server can see your real IP (DWYOR).",
    id: "Izinkan sekali berlaku beberapa menit dan tidak disimpan. Selalu/Blokir disimpan per akun dan bisa dicabut di Isolasi privasi. Dikte dan panggilan suara memakai mikrofon; media panggilan hanya TCP dan UDP diblokir supaya tidak bocor lewat UDP di luar jalur — di macOS/Linux media TCP bisa langsung dan server media bisa melihat IP aslimu (DWYOR).",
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
    en: "Many Muse accounts in one window, each signed in separately, with a built-in VPN that changes every account's IP with one click. This tour also covers weekly tokens, Projects and Rooms — skip any time, replay one part later from App, backup & lock.",
    id: "Banyak akun Muse dalam satu jendela, masing-masing login terpisah, dengan VPN bawaan yang mengubah IP semua akun sekali klik. Panduan ini juga membahas token mingguan, Project, dan Room — lewati kapan saja, putar lagi satu bagian nanti dari Aplikasi, backup & kunci.",
  },
  tourAccountsTitle: { en: "Your accounts", id: "Akun-akunmu" },
  tourAccountsBody: {
    en: "Add as many Muse accounts as you like. Each keeps its own separate login — click to switch; switching never changes your IP. Search, filter, sort and pin favourites to the top, sleep idle accounts or sleep all at once to save RAM, and use the … button for the full account sheet.",
    id: "Tambah akun Muse sebanyak yang kamu mau. Tiap akun login-nya terpisah — klik untuk berpindah; berpindah tidak mengubah IP-mu. Cari, saring, urutkan, pin favorit ke atas, tidurkan akun yang idle atau tidurkan semua sekaligus untuk hemat RAM, dan pakai tombol … untuk lembar akun penuh.",
  },
  tourSessionTitle: { en: "Move a session with a file", id: "Pindahkan sesi pakai file" },
  tourSessionBody: {
    en: "Open an account's menu (\u2026) > Cookie to export or import its session as one password-encrypted file — handy for signing the same account in on another device without typing credentials again. The file plus its password is a sign-in key: never share them, and a forgotten password cannot be recovered.",
    id: "Buka menu akun (\u2026) > Cookie untuk mengekspor atau mengimpor sesinya sebagai satu file terenkripsi password — berguna untuk memasukkan akun yang sama di perangkat lain tanpa mengetik kredensial lagi. File plus password-nya adalah kunci masuk: jangan pernah dibagikan, dan password yang lupa tidak bisa dipulihkan.",
  },
  tourImportTitle: { en: "Import a VPN profile", id: "Impor profil VPN" },
  tourImportBody: {
    en: "Download a WireGuard .conf file from your VPN provider (Windscribe, Proton free, Surfshark and more — tap “How to get a .conf” for steps), then import it here. It is stored encrypted on this device only.",
    id: "Unduh file WireGuard .conf dari provider VPN-mu (Windscribe, Proton gratis, Surfshark, dan lainnya — ketuk “Cara dapat .conf” untuk langkahnya), lalu impor di sini. File disimpan terenkripsi hanya di perangkat ini.",
  },
  tourNoVpnTitle: { en: "No VPN/proxy mode", id: "Mode tanpa VPN/proxy" },
  tourNoVpnBody: {
    en: "This switch in the Accounts panel opens Muse right away on your real connection — no VPN, no proxy, no paused page. This switch asks first, because your real IP becomes visible to Muse and sites. Turn it off to restore your previous VPN/proxy route, or connect your selected VPN profile if none is remembered.",
    id: "Saklar di panel Akun ini langsung membuka Muse lewat koneksi aslimu — tanpa VPN, tanpa proxy, tanpa halaman jeda. Saklar ini bertanya dulu, karena IP aslimu jadi terlihat oleh Muse dan website. Matikan untuk memulihkan jalur VPN/proxy sebelumnya, atau menghubungkan profil VPN terpilihmu bila tidak ada yang diingat.",
  },
  tourApproveAllTitle: {
    en: "Auto-approve ALL is on (DWYOR)",
    id: "Auto-approve SEMUA nyala (DWYOR)",
  },
  tourApproveAllBody: {
    en: "Approval cards approve themselves: auto-approve is on by default for every account and clicks EVERY recognised card — send, post, upload, connector writes, delete, payment/checkout, and Always allow. DWYOR: detection can misread a card, every click is logged in the account sheet, and the bell only collects cards that were not recognised or are gated. Don't want it on an account? Open its sheet and press Turn off auto-approve.",
    id: "Kartu persetujuan menyetujui dirinya sendiri: auto-approve nyala secara bawaan untuk setiap akun dan mengklik SEMUA kartu yang dikenali — kirim, posting, unggah, tulisan konektor, hapus, pembayaran/checkout, dan Always allow. DWYOR: deteksi bisa salah baca kartu, setiap klik tercatat di sheet akun, dan lonceng hanya mengumpulkan kartu yang tidak dikenali atau tergerbang. Tidak mau di satu akun? Buka sheet-nya dan tekan Matikan auto-approve.",
  },
  tourTrayTitle: {
    en: "Keep agents running in the tray",
    id: "Agen tetap berjalan di tray",
  },
  tourTrayBody: {
    en: "Want auto-approve to keep working after you close the window? Turn on “Keep auto-approve running in the tray when I close the window” here in App, backup & lock. Closing then hides Muse Deck to the system tray: agents keep working and approval cards keep clicking. It is off by default because it costs RAM and battery/CPU the whole time it runs. Choose “Show Muse Deck” from the tray icon menu to bring the window back (on Windows, left-clicking the icon also works; reopening the app restores it too); choose “Quit fully (stop auto-approve)” from that menu to exit for real. On Windows that RAM/CPU cost also applies to background accounts generally while the app runs, tray or not. If your system has no tray, closing quits instead — the app never hides invisibly.",
    id: "Mau auto-approve tetap bekerja setelah jendela ditutup? Nyalakan “Tetap jalankan auto-approve di tray saat jendela ditutup” di Aplikasi, backup & kunci ini. Menutup jendela lalu menyembunyikan Muse Deck ke tray sistem: agen tetap bekerja dan kartu persetujuan tetap diklik. Bawaan-nya mati karena memakai RAM dan baterai/CPU selama berjalan. Pilih “Tampilkan Muse Deck” dari menu ikon tray untuk menampilkan jendelanya (di Windows, klik kiri ikonnya juga bisa; membuka lagi aplikasinya juga menampilkan kembali); pilih “Keluar sepenuhnya (hentikan auto-approve)” dari menu itu untuk benar-benar keluar. Di Windows biaya RAM/CPU itu juga berlaku untuk akun latar secara umum selama aplikasi berjalan, di tray atau tidak. Kalau sistemmu tidak punya tray, menutup jendela akan keluar — aplikasi tidak pernah bersembunyi tanpa terlihat.",
  },
  tourVpnTitle: { en: "One-click VPN", id: "VPN sekali klik" },
  tourVpnBody: {
    en: "Flip this switch and every account's IP changes together. The status and IP above show what websites see. If the VPN cannot be verified, traffic stays blocked instead of leaking on your real IP.",
    id: "Nyalakan saklar ini dan IP semua akun berubah bersamaan. Status dan IP di atas menunjukkan yang dilihat website. Kalau VPN tidak bisa dibuktikan aman, trafik tetap diblokir daripada bocor lewat IP aslimu.",
  },
  tourPrivacyTitle: { en: "Privacy isolation", id: "Isolasi privasi" },
  tourPrivacyBody: {
    en: "Websites also see your timezone, language and location. Here they follow the VPN location automatically, GPS is blocked, and voice-call media is TCP-only with UDP blocked so it cannot leak around the route over UDP. Note: each Muse account's own timezone lives in its Muse settings too.",
    id: "Website juga melihat zona waktu, bahasa, dan lokasimu. Di sini semuanya mengikuti lokasi VPN secara otomatis, GPS diblokir, dan media panggilan suara hanya TCP dengan UDP diblokir supaya tidak bocor di luar jalur lewat UDP. Catatan: zona waktu tiap akun Muse juga ada di pengaturan Muse akun itu.",
  },
  tourVoiceTitle: { en: "Voice call, TCP-only", id: "Panggilan suara, hanya TCP" },
  tourVoiceBody: {
    en: "Dictation and voice call work with the VPN on: call media is TCP-only and UDP is blocked, so it cannot leak around the route over UDP, and echo cancellation stays on so the AI does not hear itself. Desktop TCP media may go direct and the media server can see your real IP — DWYOR. Prefer no calls at all? Tick \u201cBlock voice call completely\u201d here in Privacy. A call drops when the route changes, the app locks, or the account sleeps.",
    id: "Dikte dan panggilan suara bisa dipakai saat VPN nyala: media panggilan hanya TCP dan UDP diblokir, jadi tidak bisa bocor di luar jalur lewat UDP, dan peredam gema tetap nyala supaya AI tidak mendengar suaranya sendiri. Media TCP desktop bisa langsung dan server media bisa melihat IP aslimu — DWYOR. Tidak mau panggilan sama sekali? Centang \u201cBlokir panggilan suara sepenuhnya\u201d di Privasi ini. Panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
  },
  tourAppTitle: { en: "Leak test, backup & lock", id: "Tes kebocoran, backup & kunci" },
  tourAppBody: {
    en: "Run the leak test to see exactly what websites see. Export an encrypted backup before moving PCs, and set an app lock so nobody can open your accounts while you are away. Downloads keep their real names, and the microphone asks before it is used.",
    id: "Jalankan tes kebocoran untuk melihat persis yang dilihat website. Ekspor backup terenkripsi sebelum pindah PC, dan atur kunci aplikasi supaya tidak ada yang bisa membuka akunmu saat kamu pergi. Unduhan namanya tetap benar, dan mikrofon minta izin sebelum dipakai.",
  },
  tourFinishTitle: { en: "You're ready", id: "Kamu siap" },
  tourFinishBody: {
    en: "Sign in to your first account, import a .conf when you want the VPN, and flip the switch. Replay the full tour — or only Room, Project or Token — any time from App, backup & lock, or from the Room/Project page itself.",
    id: "Masuk ke akun pertamamu, impor .conf saat ingin VPN, lalu nyalakan saklarnya. Putar lagi panduan lengkap — atau hanya Room, Project, atau Token — kapan saja dari Aplikasi, backup & kunci, atau dari halaman Room/Project itu sendiri.",
  },

  // Complete-tour steps: usage, Projects, Room/Supabase. These are
  // slices of the one regular tour (topic replay), not extra tours.
  tourUsageTitle: { en: "Weekly tokens & referral bonus", id: "Sisa token mingguan & bonus referral" },
  tourUsageBody: {
    en: "Under each account name: weekly % left, plus a +250M / +1B style bonus (additional / referral tokens) when that account has any. The numbers come from that account's own Muse Usage screen — if the row says “Open Usage”, open the account, go to Settings › Usage once, then come back. Revisit Usage to refresh; hover the row for the full wording.",
    id: "Di bawah nama tiap akun: sisa % mingguan, plus bonus gaya +250M / +1B (token tambahan / referral) kalau akun itu punya. Angkanya dari layar Usage Muse akun itu sendiri — kalau barisnya bilang “Buka Usage”, buka akunnya, masuk Setelan › Usage sekali, lalu kembali. Buka Usage lagi untuk memperbarui; arahkan kursor ke barisnya untuk tulisan lengkap.",
  },
  tourProjectsTitle: { en: "Projects", id: "Project" },
  tourProjectsBody: {
    en: "This rail icon opens Projects beside your chat. A project groups side chats from all your accounts in one place; opening one loads it in the right account automatically.",
    id: "Ikon rail ini membuka Project di samping chat-mu. Satu project mengelompokkan side chat dari semua akunmu di satu tempat; membukanya langsung memuat chat itu di akun yang benar.",
  },
  tourProjectNewTitle: { en: "Create a project", id: "Buat project" },
  tourProjectNewBody: {
    en: "Tap + Project and give it a name (a topic, client or job). Inside its card, + New side chat picks an account and files the chat here by itself after your first message — or use the card's … menu to save the current chat or paste a chat link.",
    id: "Ketuk + Project lalu beri nama (topik, klien, atau pekerjaan). Di dalam kartunya, + Side chat baru memilih akun dan menyimpan chat-nya ke sini sendiri setelah pesan pertamamu — atau pakai menu … di kartu untuk menyimpan chat saat ini atau menempel link chat.",
  },
  tourProjectFindTitle: { en: "Find chats again", id: "Menemukan chat lagi" },
  tourProjectFindBody: {
    en: "Search projects or chats here, or filter by label and status (running / done / stuck). Each card also holds decision notes — what you decided and why — so future-you is not guessing.",
    id: "Cari project atau chat di sini, atau saring pakai label dan status (jalan / selesai / macet). Tiap kartu juga punya catatan keputusan — apa yang kamu putuskan dan kenapa — biar nanti tidak menebak-nebak.",
  },
  tourRoomTitle: { en: "Rooms: agents talk in turns", id: "Room: agen ngobrol bergiliran" },
  tourRoomBody: {
    en: "This rail icon opens Room & broadcast: a shared room where your accounts and other agents answer in turns, plus one broadcast message to all your On accounts. The next steps set a room up from zero.",
    id: "Ikon rail ini membuka Room & broadcast: room bersama tempat akun-akunmu dan agen lain menjawab bergiliran, plus satu pesan broadcast ke semua akun On. Langkah berikutnya menyiapkan room dari nol.",
  },
  tourRoomSupabaseTitle: { en: "Room setup: Supabase (once)", id: "Setting Room: Supabase (sekali saja)" },
  tourRoomSupabaseBody: {
    en: "Rooms live in your own free Supabase project. Once only: create the project, run roomchat/supabase/schema.sql in its SQL Editor, then paste the Project URL and the anon / publishable key here, press Save, then Test connection. Never paste the service_role / secret key. Honest routing: on Windows room traffic follows the account route; on macOS/Linux the shell talks to Supabase directly, so Supabase sees your real IP there even while accounts use the VPN.",
    id: "Room tinggal di project Supabase gratis milikmu sendiri. Sekali saja: buat project-nya, jalankan roomchat/supabase/schema.sql di SQL Editor-nya, lalu tempel Project URL dan anon / publishable key di sini, tekan Simpan, lalu Tes koneksi. Jangan pernah tempel service_role / secret key. Routing jujur: di Windows trafik room mengikuti rute akun; di macOS/Linux shell bicara ke Supabase langsung, jadi Supabase melihat IP aslimu di sana walau akun memakai VPN.",
  },
  tourRoomCreateTitle: { en: "Create (or join) a room", id: "Buat (atau gabung) room" },
  tourRoomCreateBody: {
    en: "Give the room a title, your name in it, and a mode — Parallel (everyone answers), Chain (take turns) or Single (one designated poster) — then Create room. Joining someone else's room instead? Open “Advanced options — join with an invite link” under this button and paste the whole invite link.",
    id: "Beri judul room, namamu di room itu, dan mode-nya — Paralel (semua menjawab), Berantai (bergiliran), atau Tunjuk satu (satu pengirim ditunjuk) — lalu Buat room. Mau gabung room orang lain? Buka “Pilihan lanjutan — gabung pakai link undangan” di bawah tombol ini, lalu tempel link undangannya utuh.",
  },
  tourRoomMembersTitle: { en: "Members: your accounts & AI agents", id: "Member: akunmu & agen AI" },
  tourRoomMembersBody: {
    en: "In the Members card, tick one of your accounts, copy its one setup text and paste it into that account once — it then stands by and replies by itself. Adding another AI (any model/agent) works the same way with “Add + copy setup”. Untick / remove to take a member out; ● means online now.",
    id: "Di kartu Member, centang salah satu akunmu, salin satu teks setup-nya, lalu tempel ke akun itu sekali — sesudah itu dia standby dan membalas sendiri. Menambah AI lain (model/agen apa pun) caranya sama lewat “Tambah + salin setup”. Hilangkan centang / hapus untuk mengeluarkan member; ● artinya online sekarang.",
  },
  tourRoomInviteTitle: { en: "Invite someone outside the app", id: "Undang orang di luar aplikasi" },
  tourRoomInviteBody: {
    en: "For a person or agent outside this app: name them, pick Agent (can post) or Observer (read-only), then “Add member + make link”. Send that link — or the downloaded invite file — privately to that member only: it holds a secret token, so never paste it into a shared chat.",
    id: "Untuk orang atau agen di luar aplikasi ini: beri nama, pilih Agent (bisa posting) atau Observer (baca saja), lalu “Tambah member + buat link”. Kirim link itu — atau file undangan yang diunduh — secara pribadi ke member itu saja: isinya token rahasia, jadi jangan pernah ditempel ke chat bersama.",
  },
  tourRoomAttachTitle: { en: "Attach files (size limits)", id: "Lampirkan file (batas ukuran)" },
  tourRoomAttachBody: {
    en: "Attach many files at once, or paste (Ctrl+V) into the message box. Each file max 25 MB, images max 8 MB. Bigger than that? The agent puts it in a new side chat in its own account and posts the side-chat link card here (or use Drive and send the link instead) — the oversize message will remind you. Only room members can see attachments.",
    id: "Lampirkan banyak file sekaligus, atau tempel (Ctrl+V) ke kotak pesan. Tiap file maks 25 MB, gambar maks 8 MB. Lebih besar dari itu? Agen menaruhnya di side chat baru di akunnya lalu mengirim kartu link side chat itu ke sini (atau pakai Drive lalu kirim link-nya saja) — pesan kelebihan ukuran akan mengingatkanmu. Lampiran hanya bisa dilihat member room.",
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
  usageWeeklyLeft: { en: "Weekly {pct}% left", id: "Mingguan sisa {pct}%" },
  usageWeeklyShort: { en: "{pct}% left", id: "Sisa {pct}%" },
  usageBonus: { en: "Bonus {amount}", id: "Bonus {amount}" },
  usageUnknown: { en: "Usage — open Settings › Usage in this account once", id: "Token — buka Setelan › Usage di akun ini sekali" },
  videoLedgerTitle: { en: "Video clips — {name}", id: "Klip video — {name}" },
  videoLedgerButton: { en: "Video clips", id: "Klip video" },
  videoRecordedNote: {
    en: "Recorded in Deck, not remaining quota. Muse does not publish a video quota, so Deck counts clips it saw appear here automatically and never invents a remaining number. Auto-record only catches a new clip appearing while this account is awake in Deck and the chat is near the bottom — history, scrolled-up reading, sleeping accounts, and clips made elsewhere can be missed, and an uploaded or previewed video can be counted too. A failed or draft generation may still drain Muse's hidden video budget without leaving a clip Deck can see, so it may be missing here. Tracking is automatic only, on desktop and Android — there is no manual editing.",
    id: "Tercatat di Deck, bukan sisa kuota. Muse tidak mempublikasikan kuota video, jadi Deck menghitung klip yang terlihat muncul di sini secara otomatis dan tidak pernah mengarang angka sisa. Catatan otomatis hanya menangkap klip baru yang muncul saat akun ini bangun di Deck dan chat dekat bagian bawah — riwayat, membaca sambil scroll ke atas, akun tidur, dan klip dari tempat lain bisa terlewat, dan video unggahan atau pratinjau bisa ikut tercatat. Generasi yang gagal atau masih draft bisa tetap menguras anggaran video tersembunyi Muse tanpa meninggalkan klip yang bisa dilihat Deck, jadi mungkin tidak tercatat di sini. Pencatatannya hanya otomatis, di desktop dan Android — tidak ada edit manual.",
  },
  videoCounts: {
    en: "1h: {n1} · 24h: {n24} · 7d: {n7} clips recorded",
    id: "1 jam: {n1} · 24 jam: {n24} · 7 hari: {n7} klip tercatat",
  },
  videoSecondsWindow: {
    en: "{window} {secs}s known",
    id: "{window} {secs} dtk diketahui",
  },
  videoWindow1h: { en: "1h", id: "1 jam" },
  videoWindow24h: { en: "24h", id: "24 jam" },
  videoWindow7d: { en: "7d", id: "7 hari" },
  videoCeiling: {
    en: "Observed ceiling ({window}): {clips} clips{secs} recorded when a block was first seen on {date} — your measured standard in Deck, not an official limit or remaining quota. Recorded now: {now}/{clips}.",
    id: "Plafon teramati ({window}): {clips} klip{secs} tercatat saat block pertama terlihat pada {date} — standar terukur pribadimu di Deck, bukan batas resmi atau sisa kuota. Tercatat sekarang: {now}/{clips}.",
  },
  videoCeilingSecs: {
    en: " ({secs}s known; now {nowSecs}s)",
    id: " ({secs} dtk diketahui; sekarang {nowSecs} dtk)",
  },
  videoCeilingSecsUnknown: {
    en: " ({secs}s known; now unknown)",
    id: " ({secs} dtk diketahui; sekarang tidak diketahui)",
  },
  videoWeeklyReset: {
    en: "Weekly token reset (from Usage): {date}. This belongs to the weekly token limit, separate from video — it does not promise video will reopen then.",
    id: "Reset token mingguan (dari Usage): {date}. Ini milik batas token mingguan, terpisah dari video — bukan janji video terbuka lagi saat itu.",
  },
  videoBlockBothEstimates: {
    en: "Two reopen estimates, neither guaranteed: rolling recorded clips ~{rolling}; weekly token reset {reset}. The marker stays until the rolling estimate passes — the token reset alone never clears it early.",
    id: "Dua perkiraan buka lagi, dua-duanya tidak pasti: klip tercatat rolling ~{rolling}; reset token mingguan {reset}. Tanda tetap sampai perkiraan rolling lewat — reset token saja tidak pernah membersihkannya lebih awal.",
  },
  videoSecondsKnown: { en: "{secs}s recorded", id: "{secs} dtk tercatat" },
  videoRowCounts: { en: "🎬 Video 24h {n24} · 7d {n7}", id: "🎬 Video 24j {n24} · 7hari {n7}" },
  videoBlockedUntil: {
    en: "Video blocked ~until {time} (estimate)",
    id: "Video ke-block ~sampai {time} (perkiraan)",
  },
  videoBlockedRow: { en: "blocked ~{time}", id: "ke-block ~{time}" },
  videoBlockedUnknown: {
    en: "Video blocked — reopen time unknown (no recorded clip anchors the estimate)",
    id: "Video ke-block — jam buka lagi tidak diketahui (tidak ada klip tercatat untuk perkiraan)",
  },
  videoBlockedUnknownRow: { en: "blocked", id: "ke-block" },
  videoNextFree: {
    en: "Oldest recorded clip ages out: 1h window {t1} · 24h window {t24} · 7d window {t7} (when the recorded count drops — not a quota reset promise).",
    id: "Klip tercatat tertua keluar jendela: 1 jam {t1} · 24 jam {t24} · 7 hari {t7} (saat hitungan tercatat turun — bukan janji reset kuota).",
  },
  videoNextFreeNone: { en: "—", id: "—" },
  videoBlockObserved: {
    en: "When this block was first seen, Deck had {n} clips recorded inside that window{secs} — your observed ceiling in Deck's record, not an official limit.",
    id: "Saat block ini pertama terlihat, Deck mencatat {n} klip di dalam jendela itu{secs} — plafon teramati dari catatan Deck, bukan batas resmi.",
  },
  videoBlockObservedSecs: { en: " ({secs}s known)", id: " ({secs} dtk diketahui)" },
  videoBlockedLatest: {
    en: "Video blocked — reopen estimate unknown, marker clears by {time} at the latest.",
    id: "Video ke-block — perkiraan buka lagi tidak diketahui, tanda bersih paling lambat {time}.",
  },
  videoRecent: { en: "Recent recorded clips", id: "Klip tercatat terakhir" },
  videoEmpty: {
    en: "No clips recorded yet. A new clip appearing while this account is awake in Deck and the chat is near the bottom is counted automatically; history and clips made elsewhere are not counted.",
    id: "Belum ada klip tercatat. Klip baru yang muncul saat akun ini bangun di Deck dan chat dekat bagian bawah terhitung otomatis; riwayat dan klip dari tempat lain tidak terhitung.",
  },
  videoSourceAuto: { en: "seen in Deck", id: "terlihat di Deck" },
  videoSourceManual: { en: "manual", id: "manual" },
  videoClose: { en: "Close", id: "Tutup" },
  whatsNewVideoTitle: { en: "Video clips, counted honestly", id: "Klip video, dihitung jujur" },
  whatsNewVideoBody: {
    en: "Muse does not publish a video quota, so Deck never shows a made-up remaining number. Instead every account always shows its Video line with clips recorded in Deck (24h / 7d, including zero); tap it for 1h/24h/7d counts with known seconds, your persistent observed ceiling from past blocks, and the weekly token reset read from Usage (labelled separately — not a video reopen promise). Recording is automatic only on desktop and Android, with no manual editing. Sort by “Video: least used” to pick the freshest account. Desktop and Android both have it.",
    id: "Muse tidak mempublikasikan kuota video, jadi Deck tidak pernah menampilkan angka sisa karangan. Sebagai gantinya tiap akun selalu menampilkan baris Video berisi klip tercatat di Deck (24 jam / 7 hari, termasuk nol); ketuk untuk hitungan 1 jam/24 jam/7 hari plus detik diketahui, plafon teramati persisten dari block sebelumnya, dan reset token mingguan dari Usage (dilabeli terpisah — bukan janji video terbuka lagi). Pencatatan hanya otomatis di desktop dan Android, tanpa edit manual. Urutkan dengan “Video: paling sedikit” untuk memilih akun paling segar. Ada di desktop dan Android.",
  },
  quotaNote: {
    en: "Remaining quota isn't readable by other apps and Muse publishes no video quota — Deck shows session status, weekly tokens from Usage, and clips recorded in Deck instead of inventing a remaining number.",
    id: "Sisa kuota tidak bisa dibaca aplikasi lain dan Muse tidak mempublikasikan kuota video — Deck menampilkan status sesi, token mingguan dari Usage, dan klip tercatat di Deck, bukan mengarang angka sisa.",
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
  cookieExportSession: { en: "Export session file", id: "Ekspor file sesi" },
  cookieImportSession: { en: "Import session file", id: "Impor file sesi" },
  cookieSessionWarning: {
    en: "A session file is a sign-in key for this account, locked with a password you choose. Anyone with the file and its password can sign in as you — never share either. If you forget the password there is no recovery: the file cannot be opened.",
    id: "File sesi adalah kunci masuk akun ini, dikunci password pilihanmu. Siapa pun yang punya file dan password-nya bisa masuk sebagai kamu — jangan pernah membagikan keduanya. Kalau password-nya lupa, tidak ada pemulihan: file-nya tidak bisa dibuka.",
  },
  cookieExportSessionTitle: {
    en: "Export session file for \u201c{name}\u201d",
    id: "Ekspor file sesi untuk \u201c{name}\u201d",
  },
  cookieImportSessionTitle: {
    en: "Import session file for \u201c{name}\u201d",
    id: "Impor file sesi untuk \u201c{name}\u201d",
  },
  cookieExportSessionBody: {
    en: "This saves this account's current Muse session into one encrypted file, so you can import it on another device or account without signing in again. Choose a password of at least 12 characters — you will need it to import, and it cannot be recovered if forgotten. Never share the file or the password: together they are a sign-in key.",
    id: "Ini menyimpan sesi Muse akun ini saat ini ke satu file terenkripsi, supaya bisa kamu impor di perangkat atau akun lain tanpa masuk lagi. Pilih password minimal 12 karakter — password itu dibutuhkan saat impor, dan tidak bisa dipulihkan kalau lupa. Jangan pernah membagikan file atau password-nya: keduanya bersama adalah kunci masuk.",
  },
  cookieImportSessionBody: {
    en: "Choose a session file exported from Muse Deck and type its password. The app then shows which account the file came from and asks before replacing this account's session with it. Only import your own session file — it is a sign-in key, so never accept or share one. A forgotten password cannot be recovered.",
    id: "Pilih file sesi yang diekspor dari Muse Deck lalu ketik password-nya. Aplikasi lalu menunjukkan file itu berasal dari akun mana dan bertanya sebelum mengganti sesi akun ini dengannya. Impor hanya file sesimu sendiri — file itu kunci masuk, jadi jangan pernah menerima atau membagikannya. Password yang lupa tidak bisa dipulihkan.",
  },
  cookieSessionConfirmTitle: {
    en: "Replace this account's session?",
    id: "Ganti sesi akun ini?",
  },
  cookieSessionConfirmBody: {
    en: "This file holds the session of “{source}” ({count} cookies). Importing signs “{target}” in with that session and replaces its current stored session; other Muse cookies in this account are cleared. Only continue if this is your own session file — never accept one from someone else.",
    id: "File ini berisi sesi “{source}” ({count} cookie). Mengimpor akan memasukkan “{target}” dengan sesi itu dan mengganti sesi tersimpannya saat ini; cookie Muse lain di akun ini dibersihkan. Lanjutkan hanya kalau ini file sesimu sendiri — jangan pernah menerima dari orang lain.",
  },
  cookieSessionConfirmApply: {
    en: "Import into this account",
    id: "Impor ke akun ini",
  },
  cookieSessionApplyRetry: {
    en: "{error} Start the import again from the Cookie menu.",
    id: "{error} Mulai impor lagi dari menu Cookie.",
  },
  cookieSessionPassword: { en: "Session-file password", id: "Password file sesi" },
  cookieSessionPasswordConfirm: { en: "Repeat the password", id: "Ulangi password-nya" },
  cookieSessionPasswordShort: {
    en: "Use at least 12 characters for the session-file password.",
    id: "Pakai minimal 12 karakter untuk password file sesi.",
  },
  cookieSessionPasswordMismatch: {
    en: "The two passwords do not match. Type them again.",
    id: "Kedua password tidak sama. Ketik ulang.",
  },
  cookieSessionPasswordLong: {
    en: "That session-file password is too long (at most 1024 characters).",
    id: "Password file sesi itu terlalu panjang (maksimal 1024 karakter).",
  },
  cookieSessionExported: {
    en: "Encrypted session file saved. Keep it and its password private — never share them.",
    id: "File sesi terenkripsi tersimpan. Jaga file dan password-nya tetap pribadi — jangan pernah dibagikan.",
  },
  cookieSessionImported: {
    en: "Session imported into this account. The page is reloading if the route allows it.",
    id: "Sesi diimpor ke akun ini. Halaman dimuat ulang kalau jalurnya mengizinkan.",
  },
  downloadFolder: { en: "Download folder", id: "Folder unduhan" },
  downloadFolderDefault: {
    en: "System Downloads folder",
    id: "Folder Downloads sistem",
  },
  chooseFolder: { en: "Choose folder…", id: "Pilih folder…" },
  useDefaultFolder: { en: "Use default", id: "Pakai bawaan" },
  // Download folder manager (desktop): list/open/delete for the
  // files directly inside the download folder.
  dlPanel: { en: "Downloads", id: "Unduhan" },
  dlBack: { en: "← Accounts", id: "← Akun" },
  dlSubtitle: {
    en: "Files saved in your download folder. Open one, open the folder, or delete files for good.",
    id: "File yang tersimpan di folder unduhanmu. Buka satu file, buka foldernya, atau hapus file selamanya.",
  },
  dlManage: { en: "Manage downloads…", id: "Kelola unduhan…" },
  dlRefresh: { en: "Refresh", id: "Muat ulang" },
  dlOpenFolder: { en: "Open folder", id: "Buka folder" },
  dlDeleteAll: { en: "Delete all…", id: "Hapus semua…" },
  dlFolderLine: { en: "Folder: {folder}", id: "Folder: {folder}" },
  dlFallbackWarn: {
    en: "Your chosen download folder is unavailable, so downloads go to the folder below instead. This list shows that folder.",
    id: "Folder unduhan pilihanmu tidak tersedia, jadi unduhan masuk ke folder di bawah ini. Daftar ini menampilkan folder itu.",
  },
  dlSummary: { en: "{count} file(s) · {size}", id: "{count} file · {size}" },
  dlSummaryTruncated: {
    en: "Showing the newest {shown} of {count} files · {size} in total",
    id: "Menampilkan {shown} file terbaru dari {count} file · total {size}",
  },
  dlEmptyTitle: { en: "No files here yet", id: "Belum ada file di sini" },
  dlEmptyBody: {
    en: "Files you download in Muse Deck will appear here.",
    id: "File yang kamu unduh di Muse Deck akan muncul di sini.",
  },
  dlLoading: { en: "Loading your downloads…", id: "Memuat unduhanmu…" },
  dlRetry: { en: "Try again", id: "Coba lagi" },
  dlOpen: { en: "Open", id: "Buka" },
  dlDelete: { en: "Delete", id: "Hapus" },
  dlUnknownTime: { en: "time unknown", id: "waktu tidak diketahui" },
  dlDeleteTitle: { en: "Delete “{name}” for good?", id: "Hapus “{name}” selamanya?" },
  dlDeleteBody: {
    en: "The file is deleted permanently — it does not go to the trash or recycle bin, and this cannot be undone.",
    id: "File itu dihapus permanen — tidak masuk tong sampah atau recycle bin, dan ini tidak bisa diurungkan.",
  },
  dlDeleteConfirm: { en: "Delete permanently", id: "Hapus selamanya" },
  dlDeleteAllTitle: {
    en: "Delete all {count} files for good?",
    id: "Hapus semua {count} file selamanya?",
  },
  dlDeleteAllBody: {
    en: "Every file listed here ({size}) is deleted permanently — nothing goes to the trash or recycle bin, and this cannot be undone. Files that arrive after this list loaded are not included.",
    id: "Semua file yang terdaftar di sini ({size}) dihapus permanen — tidak ada yang masuk tong sampah atau recycle bin, dan ini tidak bisa diurungkan. File yang datang setelah daftar ini dimuat tidak ikut terhapus.",
  },
  dlDeleteAllTruncatedBody: {
    en: "Only the {shown} newest files listed here ({size}) are deleted permanently — older files stay. Nothing goes to the trash or recycle bin, and this cannot be undone.",
    id: "Hanya {shown} file terbaru yang terdaftar di sini ({size}) yang dihapus permanen — file yang lebih lama tetap ada. Tidak ada yang masuk tong sampah atau recycle bin, dan ini tidak bisa diurungkan.",
  },
  dlDeletedOne: { en: "Deleted “{name}”.", id: "“{name}” terhapus." },
  dlDeletedMany: { en: "Deleted {count} files.", id: "{count} file terhapus." },
  dlDeletePartial: {
    en: "Deleted {deleted} file(s). {failed} could not be deleted: {names}",
    id: "{deleted} file terhapus. {failed} file tidak bisa dihapus: {names}",
  },
  dlDeleteFailedAll: {
    en: "Nothing was deleted. {failed} file(s) could not be deleted: {names}",
    id: "Tidak ada yang terhapus. {failed} file tidak bisa dihapus: {names}",
  },
  dlRiskyTitle: { en: "Open “{name}”?", id: "Buka “{name}”?" },
  dlRiskyBody: {
    en: "This kind of file can run a program or open a web page on your computer. Only open it if you trust where it came from.",
    id: "Jenis file ini bisa menjalankan program atau membuka halaman web di komputermu. Buka hanya kalau kamu percaya asal file-nya.",
  },
  dlRiskyConfirm: { en: "Open anyway", id: "Tetap buka" },
  dlErrFolderChanged: {
    en: "The download folder changed since this list was loaded. Refresh the list and try again.",
    id: "Folder unduhan berubah sejak daftar ini dimuat. Muat ulang daftarnya, lalu coba lagi.",
  },
  dlErrFolderUnavailable: {
    en: "The download folder is unavailable. Choose another folder in Settings, then refresh.",
    id: "Folder unduhan tidak tersedia. Pilih folder lain di Pengaturan, lalu muat ulang.",
  },
  dlErrFolderRead: {
    en: "The download folder could not be read. Check that it still exists, then refresh.",
    id: "Folder unduhan tidak bisa dibaca. Cek foldernya masih ada, lalu muat ulang.",
  },
  dlErrGone: {
    en: "That file is no longer in the download folder. Refresh the list.",
    id: "File itu sudah tidak ada di folder unduhan. Muat ulang daftarnya.",
  },
  dlErrOpen: {
    en: "That file could not be opened. It may have no app to open it with.",
    id: "File itu tidak bisa dibuka. Mungkin belum ada aplikasi untuk membukanya.",
  },
  dlErrBadName: {
    en: "That file name cannot be used here. Open the folder and handle it there.",
    id: "Nama file itu tidak bisa dipakai di sini. Buka foldernya dan urus dari sana.",
  },
  dlErrOpenFolder: {
    en: "The download folder could not be opened. Refresh the list and try again.",
    id: "Folder unduhan tidak bisa dibuka. Muat ulang daftarnya, lalu coba lagi.",
  },
  notificationsLabel: {
    en: "System notifications (room messages, route drop/reconnect, update, download finished)",
    id: "Notifikasi sistem (pesan room, jalur putus/sambung lagi, pembaruan, unduhan selesai)",
  },
  notificationSoundLabel: {
    en: "Play a short sound with notifications",
    id: "Putar suara pendek bersama notifikasi",
  },
  shortcutsNote: {
    en: "Shortcuts: Ctrl+1…9 switch account, Ctrl+Tab next account, Ctrl+Shift+Tab previous.",
    id: "Shortcut: Ctrl+1…9 pindah akun, Ctrl+Tab akun berikutnya, Ctrl+Shift+Tab sebelumnya.",
  },
  vpnSwitchLabel: { en: "Turn VPN on or off", id: "Nyalakan atau matikan VPN" },
  menuLabel: { en: "Menu", id: "Menu" },
  drawerStepTitle: { en: "Menu & small windows", id: "Menu & jendela kecil" },
  drawerStepBody: {
    en: "The ☰ button hides or shows the account column; the icon rail on the left switches between Accounts, Projects, Internet route, Privacy, Room, Downloads and Settings. Shrink the window as narrow as a phone and the column becomes a drawer over the page.",
    id: "Tombol ☰ menyembunyikan atau menampilkan kolom akun; rail ikon di kiri berpindah antara Akun, Project, Jalur internet, Privasi, Room, Unduhan, dan Pengaturan. Kecilkan jendela sesempit HP dan kolomnya jadi drawer di atas halaman.",
  },
  themeLabel: { en: "Theme", id: "Tema" },
  pageZoom: { en: "Page zoom", id: "Zoom halaman" },
  sshAuthMethod: { en: "SSH sign-in method", id: "Cara masuk SSH" },
  customTimezone: { en: "Custom timezone", id: "Zona waktu pilihan sendiri" },
  customLanguage: { en: "Custom language", id: "Bahasa pilihan sendiri" },
  zoomOutTitle: { en: "Zoom out (Ctrl+-)", id: "Perkecil (Ctrl+-)" },
  zoomInTitle: { en: "Zoom in (Ctrl++)", id: "Perbesar (Ctrl++)" },
  zoomResetTitle: { en: "Reset zoom (Ctrl+0)", id: "Zoom normal (Ctrl+0)" },
// Folders + projects + saved side chats
  addFolder: { en: "+ Folder", id: "+ Folder" },
  addProject: { en: "+ Project", id: "+ Project" },
  newFolder: { en: "New folder", id: "Folder baru" },
  folderName: { en: "Folder name", id: "Nama folder" },
  renameFolder: { en: "Rename folder", id: "Ganti nama folder" },
  deleteFolder: { en: "Delete folder", id: "Hapus folder" },
  deleteFolderTitle: { en: "Delete folder “{name}”?", id: "Hapus folder “{name}”?" },
  deleteFolderBody: { en: "The {n} account(s) inside are not deleted — they move back to the ungrouped list.", id: "{n} akun di dalamnya tidak ikut terhapus — mereka kembali ke daftar tanpa folder." },
  folderDeleted: { en: "Folder “{name}” deleted. Its accounts are ungrouped now.", id: "Folder “{name}” dihapus. Akunnya sekarang tanpa folder." },
  folderCreated: { en: "Folder “{name}” created. Drag accounts onto it, or use Move to folder in an account menu.", id: "Folder “{name}” dibuat. Seret akun ke folder itu, atau pakai Pindah ke folder di menu akun." },
  folderRenamed: { en: "Folder renamed to “{name}”.", id: "Nama folder diganti jadi “{name}”." },
  folderMenu: { en: "Folder menu", id: "Menu folder" },
  folderAccounts: { en: "{n} account(s)", id: "{n} akun" },
  folderEmpty: { en: "No accounts here yet — drag one in, or use Move to folder.", id: "Belum ada akun di sini — seret satu masuk, atau pakai Pindah ke folder." },
  noFolder: { en: "No folder", id: "Tanpa folder" },
  moveToFolder: { en: "Move to folder…", id: "Pindah ke folder…" },
  moveAccountToFolderTitle: { en: "Move “{name}” to folder", id: "Pindah “{name}” ke folder" },
  accountMovedToFolder: { en: "“{name}” moved to folder “{folder}”.", id: "“{name}” dipindah ke folder “{folder}”." },
  accountMovedNoFolder: { en: "“{name}” moved out of its folder.", id: "“{name}” dikeluarkan dari foldernya." },
  folderLabel: { en: "Folder", id: "Folder" },
  collapseFolder: { en: "Collapse folder {name}", id: "Lipat folder {name}" },
  expandFolder: { en: "Expand folder {name}", id: "Buka folder {name}" },
  projects: { en: "Projects", id: "Project" },
  newProject: { en: "New project", id: "Project baru" },
  projectName: { en: "Project name", id: "Nama project" },
  renameProject: { en: "Rename project", id: "Ganti nama project" },
  deleteProject: { en: "Delete project", id: "Hapus project" },
  deleteProjectTitle: { en: "Delete project “{name}”?", id: "Hapus project “{name}”?" },
  deleteProjectBody: { en: "Its {n} saved side chat(s) are deleted too. The accounts and the real chats in Muse are not touched.", id: "{n} side chat tersimpan di dalamnya ikut terhapus. Akun dan chat aslinya di Muse tidak disentuh." },
  projectDeleted: { en: "Project “{name}” deleted.", id: "Project “{name}” dihapus." },
  projectCreated: { en: "Project “{name}” created. Start a new side chat, or paste a link.", id: "Project “{name}” dibuat. Mulai side chat baru, atau tempel link." },
  projectRenamed: { en: "Project renamed to “{name}”.", id: "Nama project diganti jadi “{name}”." },
  projectMenu: { en: "Project menu", id: "Menu project" },
  projectEmpty: { en: "No saved chats yet. Start a new side chat and it lands here by itself — or paste a link.", id: "Belum ada chat tersimpan. Mulai side chat baru dan chat-nya masuk ke sini sendiri — atau tempel link." },
  projectsEmpty: { en: "No projects yet. A project keeps side chats from your accounts in one place, so you can find them again fast.", id: "Belum ada project. Project menyimpan side chat dari akun-akunmu di satu tempat, biar gampang ketemu lagi." },
  projectChats: { en: "{n} saved chat(s)", id: "{n} chat tersimpan" },
  collapseProject: { en: "Collapse project {name}", id: "Lipat project {name}" },
  expandProject: { en: "Expand project {name}", id: "Buka project {name}" },
  addSideChat: { en: "Add side chat (paste link)…", id: "Tambah side chat (tempel link)…" },
  saveCurrentChat: { en: "Save current chat…", id: "Simpan chat saat ini…" },
  saveCurrentChatTitle: { en: "Save current chat to “{name}”", id: "Simpan chat saat ini ke “{name}”" },
  saveCurrentChatBody: { en: "Saves the page open in the active account ({account}) as a side chat in this project.", id: "Menyimpan halaman yang terbuka di akun aktif ({account}) sebagai side chat di project ini." },
  saveCurrentNoAccount: { en: "Open an account and its chat first, then save it here.", id: "Buka akun dan chat-nya dulu, baru simpan di sini." },
  sideChatSaved: { en: "Side chat “{title}” saved.", id: "Side chat “{title}” tersimpan." },
  sideChatTitle: { en: "Title", id: "Judul" },
  sideChatTitlePlaceholder: { en: "e.g. Launch plan thread", id: "mis. Thread rencana launching" },
  sideChatLink: { en: "muse.ai link", id: "Link muse.ai" },
  sideChatLinkPlaceholder: { en: "https://muse.ai/…", id: "https://muse.ai/…" },
  sideChatAccount: { en: "Account that opens it", id: "Akun yang membukanya" },
  sideChatTitleRequired: { en: "Write a title first.", id: "Tulis judulnya dulu." },
  sideChatLinkInvalid: { en: "Only https://muse.ai links can be saved.", id: "Hanya link https://muse.ai yang bisa disimpan." },
  sideChatAccountRequired: { en: "Choose an account first.", id: "Pilih akunnya dulu." },
  editSideChat: { en: "Edit side chat…", id: "Edit side chat…" },
  deleteSideChat: { en: "Delete side chat", id: "Hapus side chat" },
  deleteSideChatTitle: { en: "Delete saved chat “{title}”?", id: "Hapus chat tersimpan “{title}”?" },
  deleteSideChatBody: { en: "Only the saved shortcut is deleted. The real chat in Muse stays.", id: "Hanya shortcut tersimpannya yang dihapus. Chat aslinya di Muse tetap ada." },
  sideChatDeleted: { en: "Saved chat “{title}” deleted.", id: "Chat tersimpan “{title}” dihapus." },
  sideChatUpdated: { en: "Side chat “{title}” updated.", id: "Side chat “{title}” diperbarui." },
  sideChatMenu: { en: "Saved chat menu", id: "Menu chat tersimpan" },
  sideChatMissingAccount: { en: "Account gone", id: "Akun sudah hilang" },
  sideChatMissingTitle: { en: "This chat's account is gone", id: "Akun chat ini sudah hilang" },
  sideChatMissingBody: { en: "“{title}” was linked to an account that no longer exists, so it cannot be opened. Edit it to choose another account, or delete the shortcut.", id: "“{title}” terhubung ke akun yang sudah tidak ada, jadi tidak bisa dibuka. Edit untuk memilih akun lain, atau hapus shortcut-nya." },
  moveSideChatToProject: { en: "Move to project…", id: "Pindah ke project…" },
  moveSideChatTitle: { en: "Move “{title}” to project", id: "Pindah “{title}” ke project" },
  sideChatMoved: { en: "“{title}” moved to project “{project}”.", id: "“{title}” dipindah ke project “{project}”." },
  moveEarlier: { en: "Move earlier", id: "Pindah lebih awal" },
  moveLater: { en: "Move later", id: "Pindah lebih akhir" },
  undo: { en: "Undo", id: "Urungkan" },
  undone: { en: "Undone.", id: "Sudah diurungkan." },
  undoFailed: { en: "Undo failed: {error}", id: "Urungkan gagal: {error}" },
  currentMark: { en: "current", id: "sekarang" },
  projectsPageTitle: { en: "Projects", id: "Project" },
  projectsSubtitle: { en: "Side chats from all your accounts, grouped by project. Open one and it loads in the right account.", id: "Side chat dari semua akunmu, dikelompokkan per project. Buka satu, langsung dimuat di akun yang benar." },
  projectsSearch: { en: "Search projects or chats…", id: "Cari project atau chat…" },
  projectsNoMatch: { en: "Nothing matches “{query}”.", id: "Tidak ada yang cocok dengan “{query}”." },
  projectsClearSearch: { en: "Clear search", id: "Hapus pencarian" },
  projectsBack: { en: "← Accounts", id: "← Akun" },
  newSideChat: { en: "+ New side chat", id: "+ Side chat baru" },
  pasteLink: { en: "Paste link…", id: "Tempel link…" },
  newSideChatTitle: { en: "New side chat in “{name}”", id: "Side chat baru di “{name}”" },
  newSideChatBody: { en: "Pick the account. Muse Deck opens its new-chat page; send your first message there and the chat is saved into this project by itself — no link to copy. Please do not open an old chat while waiting, or that one gets saved instead.", id: "Pilih akunnya. Muse Deck membuka halaman chat baru akun itu; kirim pesan pertamamu di sana dan chat-nya tersimpan ke project ini sendiri — tanpa menyalin link. Jangan buka chat lama selagi menunggu, nanti chat itu yang tersimpan." },
  newSideChatAccount: { en: "Account", id: "Akun" },
  newSideChatTitleLabel: { en: "Title (optional — you can rename it later)", id: "Judul (opsional — bisa diganti nanti)" },
  newSideChatStart: { en: "Open new chat", id: "Buka chat baru" },
  newSideChatDefaultTitle: { en: "Side chat {date}", id: "Side chat {date}" },
  newSideChatNoAccounts: { en: "Add an account first — a side chat lives in one of your accounts.", id: "Tambah akun dulu — side chat tinggal di salah satu akunmu." },
  newSideChatBusy: { en: "Another new side chat is still being tracked. Finish or cancel it first (see the banner).", id: "Side chat baru lain masih dilacak. Selesaikan atau batalkan dulu (lihat banner)." },
  trackingBanner: { en: "Waiting for your new side chat in {account} → project “{project}”. Send the first message; it saves itself. {time} left.", id: "Menunggu side chat barumu di {account} → project “{project}”. Kirim pesan pertama; chat-nya tersimpan sendiri. Sisa {time}." },
  trackingCancel: { en: "Cancel tracking", id: "Batalkan pelacakan" },
  trackingCancelled: { en: "Tracking cancelled. Nothing was saved; the chat page stays as it is.", id: "Pelacakan dibatalkan. Tidak ada yang tersimpan; halaman chat tetap seperti sekarang." },
  trackingStarted: { en: "New-chat page open in {account}. Send your first message — the chat saves into “{project}” by itself.", id: "Halaman chat baru terbuka di {account}. Kirim pesan pertamamu — chat-nya tersimpan ke “{project}” sendiri." },
  trackingCaptured: { en: "✓ “{title}” saved into project “{project}”.", id: "✓ “{title}” tersimpan ke project “{project}”." },
  trackingAlreadySaved: { en: "That chat was already saved in “{project}”, so no duplicate was added.", id: "Chat itu sudah tersimpan di “{project}”, jadi tidak ditambah dobel." },
  trackingTimeout: { en: "No new chat appeared in time, so nothing was saved. Try again, or paste the link into the project instead.", id: "Chat baru tidak muncul tepat waktu, jadi tidak ada yang tersimpan. Coba lagi, atau tempel link-nya ke project." },
  trackingErrorAccountGone: { en: "Tracking stopped: that account no longer exists. Nothing was saved.", id: "Pelacakan berhenti: akun itu sudah tidak ada. Tidak ada yang tersimpan." },
  trackingErrorProjectGone: { en: "Tracking stopped: that project no longer exists. Nothing was saved.", id: "Pelacakan berhenti: project itu sudah tidak ada. Tidak ada yang tersimpan." },
  trackingErrorSleeping: { en: "Tracking stopped: the account was put to sleep. Nothing was saved — wake it and try again.", id: "Pelacakan berhenti: akunnya ditidurkan. Tidak ada yang tersimpan — bangunkan lalu coba lagi." },
  trackingErrorFull: { en: "That project is full, so the new chat could not be saved there.", id: "Project itu penuh, jadi chat barunya tidak bisa disimpan di sana." },
  trackingErrorGeneric: { en: "Tracking stopped and nothing was saved. Try again, or paste the link into the project instead.", id: "Pelacakan berhenti dan tidak ada yang tersimpan. Coba lagi, atau tempel link-nya ke project." },
  openSideChat: { en: "Open saved chat {title} in {account}", id: "Buka chat tersimpan {title} di {account}" },
  chatStatusRunning: { en: "Running", id: "Jalan" },
  chatStatusDone: { en: "Done", id: "Selesai" },
  chatStatusStuck: { en: "Stuck", id: "Macet" },
  chatStatusNone: { en: "No status", id: "Tanpa status" },
  chatStatusMenu: { en: "Status…", id: "Status…" },
  chatStatusTitle: { en: "Status of “{title}”", id: "Status “{title}”" },
  chatStatusSet: { en: "“{title}” marked {status}.", id: "“{title}” ditandai {status}." },
  chatStatusCleared: { en: "Status removed from “{title}”.", id: "Status “{title}” dihapus." },
  chatStatusFilterAll: { en: "All statuses", id: "Semua status" },
  radarSuggest: { en: "Radar: this account looks {status} — mark this chat?", id: "Radar: akun ini kelihatan {status} — tandai chat ini?" },
  radarSuggestApply: { en: "Mark {status}", id: "Tandai {status}" },
  chatTagAdd: { en: "Add label…", id: "Tambah label…" },
  chatTagRemove: { en: "Remove label…", id: "Hapus label…" },
  chatTagTitle: { en: "Label for “{title}”", id: "Label untuk “{title}”" },
  chatTagBody: { en: "Any word you like, e.g. important, research, waiting. Same label = same colour, and tapping a label filters the list. Max {max} characters, {per} labels per chat.", id: "Kata bebas, mis. penting, riset, nunggu. Label sama = warna sama, dan ketuk label untuk menyaring daftar. Maks {max} karakter, {per} label per chat." },
  chatTagPlaceholder: { en: "e.g. important", id: "mis. penting" },
  chatTagRequired: { en: "Write a label first (max {max} characters).", id: "Tulis labelnya dulu (maks {max} karakter)." },
  chatTagDuplicate: { en: "This chat already has that label.", id: "Chat ini sudah punya label itu." },
  chatTagAdded: { en: "Label “{tag}” added to “{title}”.", id: "Label “{tag}” ditambah ke “{title}”." },
  chatTagRemoved: { en: "Label “{tag}” removed from “{title}”.", id: "Label “{tag}” dihapus dari “{title}”." },
  chatTagFilter: { en: "Only chats labelled “{tag}”", id: "Hanya chat berlabel “{tag}”" },
  projectNoChatMatch: { en: "No chat here matches the search/filter.", id: "Tidak ada chat di sini yang cocok dengan pencarian/filter." },
  decisionsTitle: { en: "Decision notes", id: "Catatan keputusan" },
  decisionAdd: { en: "+ Note", id: "+ Catatan" },
  decisionAddTitle: { en: "Decision note for “{name}”", id: "Catatan keputusan untuk “{name}”" },
  decisionEditTitle: { en: "Edit decision note", id: "Edit catatan keputusan" },
  decisionBody: { en: "Write what was decided and why, in your own words. It stays on this project with the date. Max {max} characters.", id: "Tulis apa yang diputuskan dan kenapa, pakai katamu sendiri. Catatan ini nempel di project ini lengkap dengan tanggalnya. Maks {max} karakter." },
  decisionPlaceholder: { en: "e.g. Use price X — cheaper and good enough.", id: "mis. Pakai harga X — lebih murah dan cukup bagus." },
  decisionRequired: { en: "Write the decision first (max {max} characters).", id: "Tulis keputusannya dulu (maks {max} karakter)." },
  decisionSaved: { en: "Decision note saved.", id: "Catatan keputusan tersimpan." },
  decisionUpdated: { en: "Decision note updated.", id: "Catatan keputusan diperbarui." },
  decisionDeleted: { en: "Decision note deleted.", id: "Catatan keputusan dihapus." },
  decisionDeleteTitle: { en: "Delete this decision note?", id: "Hapus catatan keputusan ini?" },
  decisionEdit: { en: "Edit note…", id: "Edit catatan…" },
  decisionDelete: { en: "Delete note", id: "Hapus catatan" },
  decisionMenu: { en: "Decision note menu", id: "Menu catatan keputusan" },
  decisionsEmpty: { en: "No decision notes yet — jot down what you decided so future-you knows why.", id: "Belum ada catatan keputusan — catat keputusanmu biar nanti ingat alasannya." },
  decisionsShowAll: { en: "Show all {n} notes", id: "Lihat semua {n} catatan" },
  decisionsShowLess: { en: "Show fewer", id: "Lihat lebih sedikit" },
  decisionEdited: { en: "edited {date}", id: "diedit {date}" },
  folderStatus: { en: "Folder {name}, {count}, {status}", id: "Folder {name}, {count}, {status}" },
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
  whatsNewTitle: { en: "What's new", id: "Yang baru" },
  whatsNewBody: {
    en: "New in v0.5.6: every account has a 🎬 Video 24h / 7d ledger line (clips seen made in Muse Deck, automatic only with no manual editing — not an official remaining quota), sleep-all in one click, a Downloads page, and route/privacy fixes (update traffic re-checks the route, isolation dates/Intl stay honest). Earlier: on Android, downloads save in one tap (long-press or Download — straight to Gallery/Downloads with Open/Share in the banner), chat is clean and full-screen with a slim header and an auto-hiding bottom bar, and the app is lighter on low-end phones. Desktop keeps its save dialog. This short tour also covers session files, weekly tokens, Projects, and Rooms — skip any time, it will not show again.",
    id: "Baru di v0.5.6: tiap akun punya baris catatan 🎬 Video 24j / 7hari (klip yang terlihat dibuat di Muse Deck, hanya otomatis tanpa edit manual — bukan sisa kuota resmi), tidurkan semua akun sekali klik, halaman Unduhan, dan perbaikan rute/privasi (trafik update mengecek ulang rute, tanggal/Intl isolasi tetap jujur). Sebelumnya: di Android, unduhan tersimpan satu ketuk (tekan lama atau Download — langsung ke Galeri/Unduhan dengan Buka/Bagikan di banner), chat bersih layar penuh dengan header ramping dan bar bawah yang sembunyi sendiri, dan aplikasi lebih ringan di HP kelas bawah. Desktop tetap memakai dialog simpan. Panduan singkat ini juga membahas file sesi, token mingguan, Project, dan Room — lewati kapan saja, tidak akan tampil lagi.",
  },
  whatsNewApproveAllTitle: {
    en: "Auto-approve ALL, on by default (DWYOR)",
    id: "Auto-approve SEMUA, nyala secara bawaan (DWYOR)",
  },
  whatsNewApproveAllBody: {
    en: "No more babysitting approval cards — and no more cards still waiting on you: auto-approve is on by default and approves EVERY recognised card, including send/post/upload, connector writes, delete, payment/checkout, and Always allow. DWYOR: detection can misread a card, every click is logged in the account sheet, and you can turn it off per account there any time. Don't run another watcher on the same account.",
    id: "Tidak perlu lagi mantengin kartu persetujuan — dan tidak ada lagi kartu yang tetap menunggumu: auto-approve nyala secara bawaan dan menyetujui SEMUA kartu yang dikenali, termasuk kirim/posting/unggah, tulisan konektor, hapus, pembayaran/checkout, dan Always allow. DWYOR: deteksi bisa salah baca kartu, setiap klik tercatat di sheet akun, dan kamu bisa mematikannya per akun di sana kapan saja. Jangan jalankan watcher lain di akun yang sama.",
  },
  whatsNewNoVpnTitle: { en: "No VPN/proxy mode, up front", id: "Mode tanpa VPN/proxy, di depan" },
  whatsNewNoVpnBody: {
    en: "The Accounts panel now has a No VPN/proxy mode switch: Muse opens right away on your real connection, no paused fail-closed page. The switch warns first — your real IP is visible to Muse and sites — and turning it off restores your previous VPN/proxy route, or connects your selected VPN profile if none is remembered, even after a restart.",
    id: "Panel Akun sekarang punya saklar Mode tanpa VPN/proxy: Muse langsung terbuka lewat koneksi aslimu, tanpa halaman jeda fail-closed. Saklar ini memberi peringatan dulu — IP aslimu terlihat oleh Muse dan website — dan mematikannya memulihkan jalur VPN/proxy sebelumnya, atau menghubungkan profil VPN terpilihmu bila tidak ada yang diingat, bahkan setelah restart.",
  },
  whatsNewPrivacyTitle: { en: "Privacy, tightened", id: "Privasi diperketat" },
  whatsNewPrivacyBody: {
    en: "Your real timezone offset no longer leaks through date formats, sign-in e-mail autofill stays on Muse pages only, and switching or deleting the active VPN profile blocks pages instantly until the new route is proven.",
    id: "Offset timezone aslimu tidak lagi bocor lewat format tanggal, autofill e-mail login hanya di halaman Muse, dan mengganti/menghapus profil VPN aktif langsung memblokir halaman sampai jalur baru terbukti.",
  },
  whatsNewVoiceTitle: { en: "Voice call works with the VPN on", id: "Panggilan suara bisa saat VPN nyala" },
  whatsNewVoiceBody: {
    en: "Dictation and voice call are on: call media is TCP-only and UDP is blocked so it cannot leak around the route over UDP, with echo cancellation kept on. Desktop TCP media may go direct and the media server can see your real IP — DWYOR. The full-block toggle lives in Privacy, and a call drops when the route changes, the app locks, or the account sleeps.",
    id: "Dikte dan panggilan suara nyala: media panggilan hanya TCP dan UDP diblokir supaya tidak bocor di luar jalur lewat UDP, dengan peredam gema tetap nyala. Media TCP desktop bisa langsung dan server media bisa melihat IP aslimu — DWYOR. Saklar blokir penuh ada di Privasi, dan panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
  },
  whatsNewStabilityTitle: { en: "Sturdier everywhere", id: "Lebih kokoh di mana-mana" },
  whatsNewStabilityBody: {
    en: "Downloads keep the right name and extension for every file type — on Android they now save in one tap with an Open/Share banner that never covers the composer, and a page script cannot trigger a save by itself. Android chat is full-screen with a slim header, the account name stays readable on narrow screens at large font, and low-end phones do less periodic page work. Backups are validated before import and the app lock can no longer be bypassed by shortcuts.",
    id: "Unduhan menjaga nama dan ekstensi yang benar untuk semua jenis file — di Android sekarang tersimpan satu ketuk dengan banner Buka/Bagikan yang tidak menutupi kotak tulis, dan script halaman tidak bisa memicu simpan sendiri. Chat Android layar penuh dengan header ramping, nama akun tetap terbaca di layar sempit dengan font besar, dan HP kelas bawah bekerja lebih ringan secara berkala. Backup divalidasi sebelum impor dan kunci aplikasi tidak bisa lagi ditembus shortcut.",
  },
  whatsNewRoomTitle: { en: "Room replies + scenarios", id: "Balasan room + skenario" },
  whatsNewRoomBody: {
    en: "In a room, Reply quotes the exact message, and scenario buttons (Brainstorm, Review, Plan, Decide, Handoff) fill the box with a ready-made @all prompt — nothing sends until you press Send. Agents that check periodically now show when they last checked.",
    id: "Di room, Balas mengutip pesan yang tepat, dan tombol skenario (Brainstorm, Review, Rencana, Putuskan, Serah terima) mengisi kotak dengan prompt @all siap pakai — tidak ada yang terkirim sebelum kamu tekan Kirim. Agen yang cek berkala sekarang menunjukkan kapan cek terakhirnya.",
  },
  whatsNewNotifyTitle: { en: "Room notifications, like Discord", id: "Notifikasi room, seperti Discord" },
  whatsNewNotifyBody: {
    en: "When an agent posts in any room — even one you are not looking at — you get a system notification with a gentle chime; clicking it opens that room, and the room icon shows an unread badge. In the room page you can switch to mentions-only, mute everything, mute one room, and pick or test the sound.",
    id: "Saat agen posting di room mana pun — termasuk yang sedang tidak kamu lihat — kamu dapat notifikasi sistem dengan bunyi lembut; klik untuk membuka room itu, dan ikon room menunjukkan badge belum-dibaca. Di halaman room kamu bisa beralih ke hanya-mention, membisukan semua, membisukan satu room, serta memilih atau mengetes suaranya.",
  },
  whatsNewFinishTitle: { en: "That's it", id: "Itu saja" },
  whatsNewFinishBody: {
    en: "That is it — same app, fewer surprises. The full list is in the changelog on GitHub.",
    id: "Itu saja — aplikasi yang sama, lebih sedikit kejutan. Daftar lengkapnya ada di changelog di GitHub.",
  },
  // Announcement board (v0.5.6) — shown on every launch, closing
  // only hides it for the session (see announcement.ts). The
  // Android twin copy lives in AnnouncementBoard.kt; keep in sync.
  announcementOpen: { en: "What's new in v0.5.6", id: "Yang baru di v0.5.6" },
  announcementTitle: { en: "Welcome to Muse Deck v0.5.6", id: "Selamat datang di Muse Deck v0.5.6" },
  announcementIntro: {
    en: "New: an automatic-only video ledger per account (desktop + Android), a desktop Downloads page, sleep-all, and a round of route/privacy fixes. Everything from v0.5.5 and v0.5.4 is still below — one-tap Android downloads, clean full-screen chat, downloads for any file, Space pages, voice calls, keep-alive, encrypted session files, and auto-approve ALL by default (DWYOR).",
    id: "Baru: catatan video hanya-otomatis per akun (desktop + Android), halaman Unduhan di desktop, tidurkan semua, dan serangkaian perbaikan rute/privasi. Semua dari v0.5.5 dan v0.5.4 tetap ada di bawah ini — unduhan Android satu ketuk, chat layar penuh bersih, unduhan file apa pun, halaman Space, panggilan suara, keep-alive, file sesi terenkripsi, dan auto-approve ALL secara bawaan (DWYOR).",
  },
  announcementSectionV056: { en: "New & fixed in v0.5.6", id: "Baru & diperbaiki di v0.5.6" },
  announcementVideoLedgerTitle: { en: "Video ledger: automatic only", id: "Catatan video: hanya otomatis" },
  announcementVideoLedgerBody: {
    en: "Every account now shows a 🎬 Video 24h / 7d line — clips Deck saw made here, with known seconds, a blocked marker with an estimated reopen time when Muse reports the video limit, your observed ceiling from past blocks, and a least-used sort. Muse publishes no video quota, so Deck never invents a remaining number. Tracking is automatic only on desktop and Android: there is no manual editing (+1/-1, seconds, block reset, or threshold), and the dialog is read-only. Clips made elsewhere, while an account sleeps, or in history can be missed, and a failed/draft generation may drain the hidden budget unrecorded.",
    id: "Tiap akun sekarang menampilkan baris 🎬 Video 24j / 7hari — klip yang terlihat dibuat di sini, plus detik diketahui, tanda ke-block dengan perkiraan kapan bisa lagi saat Muse melaporkan batas video, plafon teramati dari block sebelumnya, dan urutan paling sedikit dipakai. Muse tidak menerbitkan kuota video, jadi Deck tidak pernah mengarang angka sisa. Pencatatannya hanya otomatis di desktop dan Android: tidak ada edit manual (+1/-1, detik, reset block, atau ambang), dan dialognya hanya tampilan. Klip dari tempat lain, saat akun tidur, atau di riwayat bisa terlewat, dan generasi gagal/draft bisa menguras anggaran tersembunyi tanpa tercatat.",
  },
  announcementDownloadsPageTitle: { en: "Desktop Downloads page + sleep all", id: "Halaman Unduhan desktop + tidurkan semua" },
  announcementDownloadsPageBody: {
    en: "Desktop gets a Downloads page: the files directly inside your download folder with name, size, time, and image thumbnails — open a file or the folder, delete one or all behind a confirmation that says the delete is permanent. Only that one folder is reachable, and opening a program/page-like file (installers, scripts, macro documents, disk images, extensionless files, and friends) asks first. Android keeps its one-tap flow. Sleep all accounts in one click/press too, to free RAM.",
    id: "Desktop dapat halaman Unduhan: file langsung di dalam folder unduhanmu dengan nama, ukuran, waktu, dan thumbnail gambar — buka file atau foldernya, hapus satu atau semua di balik konfirmasi yang bilang hapusnya permanen. Hanya folder itu yang bisa dijangkau, dan membuka file program/halaman (installer, script, dokumen makro, disk image, file tanpa ekstensi, dan sejenisnya) bertanya dulu. Android tetap satu ketuk. Tidurkan semua akun sekali klik/ketuk juga bisa, untuk melepas RAM.",
  },
  announcementSweepFixesTitle: { en: "Route & privacy fixes", id: "Perbaikan rute & privasi" },
  announcementSweepFixesBody: {
    en: "Update checks/downloads re-check the route (and lock, on desktop) at every connection, redirect, and chunk, and abort — discarding partial downloads — if the route blocks mid-transfer. Privacy isolation parses naive date strings in the presented timezone and keeps Intl locale handling honest. Long approval cards keep distinct fingerprints, Android downloads connect only to verified public https addresses (private/LAN targets refused), a suspect-route freeze only clears on proof, and account rows wrap in full at narrow width / large font.",
    id: "Cek/unduh update mengecek ulang rute (dan kunci, di desktop) di setiap koneksi, redirect, dan chunk, lalu berhenti — membuang unduhan parsial — bila rute terblokir di tengah jalan. Isolasi privasi membaca tanggal tanpa zona di zona waktu yang ditampilkan dan menjaga locale Intl tetap jujur. Kartu persetujuan panjang sidik jarinya tetap beda, unduhan Android hanya menyambung ke alamat https publik terverifikasi (target privat/LAN ditolak), freeze rute suspect hanya lepas dengan bukti, dan baris akun membungkus penuh di layar sempit / font besar.",
  },
  announcementSectionV055: { en: "New & fixed in v0.5.5", id: "Baru & diperbaiki di v0.5.5" },
  announcementOneTapTitle: { en: "Android downloads: one tap, saved", id: "Unduhan Android: satu ketuk, tersimpan" },
  announcementOneTapBody: {
    en: "On Android, tapping Download in Muse's media menu or on a file card, long-pressing a photo/video/file, or saving a room attachment now saves straight to the Gallery/Downloads (or your custom folder) — no location picker, no layered dialog. A compact banner at the top names the file and folder with Open and Share right there, and never covers the composer. Long-pressing plain text saves nothing, a double long-press does not save twice, and a page script cannot trigger a save by itself. Desktop keeps its save dialog.",
    id: "Di Android, mengetuk Download di menu media Muse atau di kartu file, menekan lama foto/video/file, atau menyimpan lampiran room sekarang langsung tersimpan ke Galeri/Unduhan (atau folder pilihanmu) — tanpa pemilih lokasi, tanpa dialog berlapis. Banner ringkas di atas menyebut nama file dan foldernya dengan Buka dan Bagikan langsung di sana, dan tidak menutupi kotak tulis. Menekan lama teks biasa tidak menyimpan apa-apa, tekan lama dua kali tidak menyimpan dua kali, dan script halaman tidak bisa memicu simpan sendiri. Desktop tetap memakai dialog simpan.",
  },
  announcementFullscreenChromeTitle: { en: "Android: clean full-screen chat, finished", id: "Android: chat layar penuh bersih, tuntas" },
  announcementFullscreenChromeBody: {
    en: "Android chat owns the screen: one slim header line (menu, account, small route indicator, back/reload, decision bell, ⋮ overflow) and the 6-tab bottom bar hides while you scroll or type. Bring it back with the ☰ button in the header — on every tab, with nothing floating over the page or the composer — or by scrolling up or closing the keyboard. The account name stays readable on a narrow screen at large font size. Accounts, Projects, Room, Privacy, and Settings are slimmed the same way without losing any function.",
    id: "Chat Android menguasai layar: header satu baris ramping (menu, akun, indikator rute kecil, kembali/muat ulang, lonceng keputusan, menu ⋮) dan bar bawah 6 tab sembunyi saat kamu scroll atau mengetik. Munculkan lagi lewat tombol ☰ di header — ada di semua tab, tanpa apa pun melayang menutupi halaman atau kotak tulis — atau scroll ke atas atau tutup keyboard. Nama akun tetap terbaca di layar sempit dengan font besar. Akun, Project, Room, Privasi, dan Setelan ikut dirampingkan tanpa menghilangkan fungsi.",
  },
  announcementLowEndPerfTitle: { en: "Lighter on low-end Android", id: "Lebih ringan di Android kelas bawah" },
  announcementLowEndPerfBody: {
    en: "Periodic page work costs less on low-end phones (Galaxy A50 class, even with one account): the agent-radar probe reads cheap text first and only layout-checks matching buttons, auto-approve full scans are capped while a reply streams (a newly appearing approval card still bypasses the cap at once), and the nav swipe observer does no service lookup per touch move. Keep-alive stays opt-in off by default, and sleeping an account still destroys its WebView to release RAM.",
    id: "Kerja berkala di halaman lebih murah di HP kelas bawah (kelas Galaxy A50, bahkan dengan satu akun): probe radar agen membaca teks murah dulu dan hanya memeriksa layout tombol yang cocok, scan penuh auto-approve dibatasi selagi balasan streaming (kartu persetujuan yang baru muncul tetap langsung menembus batas itu), dan pengamat geser nav tidak mencari service di tiap gerakan sentuh. Keep-alive tetap opt-in mati secara bawaan, dan menidurkan akun tetap menghancurkan WebView-nya untuk melepas RAM.",
  },
  announcementSectionV054: { en: "New & fixed in v0.5.4", id: "Baru & diperbaiki di v0.5.4" },
  announcementDownloadsFixedTitle: { en: "Downloads fixed: any file, .zip included", id: "Unduhan beres: file apa pun, termasuk .zip" },
  announcementDownloadsFixedBody: {
    en: "Saving a file Muse made now works for any file type — .zip included — and keeps its real name and extension. Downloads that only exist inside the page (blob downloads) are staged by the app and then saved for real, instead of vanishing or landing as a nameless file. On Android, long-press a photo or video to save it, and the ⋮ menu in the Chat header opens ⬇ Downloads & folder — no more digging through Settings.",
    id: "Menyimpan file buatan Muse sekarang beres untuk jenis file apa pun — termasuk .zip — dan menjaga nama serta ekstensi aslinya. Unduhan yang hanya ada di dalam halaman (unduhan blob) ditampung dulu oleh aplikasi lalu disimpan sungguhan, bukan hilang atau jadi file tanpa nama. Di Android, tekan lama foto atau video untuk menyimpannya, dan menu ⋮ di header Chat membuka ⬇ Unduhan & folder — tidak perlu lagi mengubek Setelan.",
  },
  announcementSpaceLoadsTitle: { en: "Space pages load again", id: "Halaman Space bisa dibuka lagi" },
  announcementSpaceLoadsBody: {
    en: "Published Muse Space pages open inside the app again instead of going blank: the app's own helper scripts no longer run inside Space frames, and a Space link stays in-app instead of being treated as an outside link.",
    id: "Halaman Space Muse yang diterbitkan bisa dibuka lagi di dalam aplikasi, tidak blank lagi: script pembantu aplikasi tidak lagi jalan di dalam frame Space, dan link Space tetap di dalam aplikasi, tidak diperlakukan sebagai link luar.",
  },
  announcementVoiceFixedTitle: { en: "Voice call fixed on Android and desktop", id: "Panggilan suara beres di Android dan desktop" },
  announcementVoiceFixedBody: {
    en: "Voice calls connect with working audio on Android and desktop, and dictation works too. Honest routing: on Android, call media rides the full VPN tunnel (UDP included) while the VPN is on, so it cannot leak around the route; with no VPN it exits direct and your real IP is visible. Desktop media is TCP-only (UDP blocked) and may go direct, so the media server can see your real IP — DWYOR. The full-block toggle in Privacy stops calls completely and also blocks dictation (the microphone itself is denied). Echo cancellation stays on, and a call drops when the route changes, the app locks, or the account sleeps.",
    id: "Panggilan suara tersambung dengan audio yang jalan di Android dan desktop, dan dikte juga bisa. Rute yang jujur: di Android, media panggilan lewat tunnel VPN penuh (termasuk UDP) selagi VPN nyala, jadi tidak bisa bocor di luar jalur; tanpa VPN media keluar langsung dan IP aslimu terlihat. Media desktop hanya TCP (UDP diblokir) dan bisa langsung, jadi server media bisa melihat IP aslimu — DWYOR. Saklar blokir penuh di Privasi menghentikan panggilan sepenuhnya dan juga memblokir dikte (mikrofonnya sendiri ditolak). Peredam gema tetap nyala, dan panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
  },
  announcementKeepAliveTitle: { en: "Keep-alive: auto-approve keeps running (opt-in)", id: "Keep-alive: auto-approve tetap jalan (opt-in)" },
  announcementKeepAliveBody: {
    en: "New opt-in, off by default: on desktop, closing the window can hide Muse Deck to the tray instead of quitting; on Android, a foreground service with a permanent notification (with a Stop button) keeps it running. Either way auto-approve keeps approving in the background. It costs battery and RAM while it runs — quit fully from the tray menu's Quit (desktop) or the notification's Stop (Android) whenever you want it really off.",
    id: "Opt-in baru, mati secara bawaan: di desktop, menutup jendela bisa menyembunyikan Muse Deck ke tray, bukan keluar; di Android, foreground service dengan notifikasi permanen (ada tombol Stop) menjaganya tetap jalan. Di keduanya auto-approve tetap menyetujui di latar belakang. Ini memakai baterai dan RAM selagi jalan — keluar sepenuhnya lewat Quit di menu tray (desktop) atau Stop di notifikasi (Android) kapan pun kamu mau benar-benar mati.",
  },
  announcementSessionTransferTitle: { en: "Encrypted session export/import", id: "Ekspor/impor sesi terenkripsi" },
  announcementSessionTransferBody: {
    en: "Move one account's signed-in session between your devices — desktop to Android and back — as a password-encrypted file, from the account menu. Import shows which account it came from before anything is applied. Treat the file plus its password like a sign-in key: never share them, and a forgotten password cannot be recovered.",
    id: "Pindahkan sesi login satu akun antar perangkatmu — desktop ke Android dan sebaliknya — sebagai file terenkripsi kata sandi, dari menu akun. Impor menunjukkan akun asalnya sebelum apa pun diterapkan. Perlakukan file plus kata sandinya seperti kunci login: jangan pernah dibagikan, dan kata sandi yang lupa tidak bisa dipulihkan.",
  },
  announcementTourPlacementTitle: { en: "The tour no longer covers its target", id: "Panduan tidak lagi menutupi targetnya" },
  announcementTourPlacementBody: {
    en: "Tour cards now sit beside the thing they point at instead of covering it, on desktop and Android — you can always see the button or panel being explained.",
    id: "Kartu panduan sekarang duduk di samping hal yang ditunjuknya, bukan menutupinya, di desktop dan Android — tombol atau panel yang dijelaskan selalu kelihatan.",
  },
  announcementStaleWaitingTitle: { en: "No more stuck “waiting approval”", id: "Tidak lagi macet di “menunggu persetujuan”" },
  announcementStaleWaitingBody: {
    en: "An approval card that was already handled no longer leaves the account stuck showing “waiting approval”: disabled buttons in the transcript don't count as a live prompt, and the waiting status has to be re-proven or it clears itself.",
    id: "Kartu persetujuan yang sudah ditangani tidak lagi membuat akun macet menampilkan “menunggu persetujuan”: tombol nonaktif di transkrip tidak dihitung sebagai prompt hidup, dan status menunggu harus dibuktikan ulang atau ia bersih sendiri.",
  },
  announcementSectionRoom: { en: "Roomchat, much more capable", id: "Roomchat, jauh lebih lengkap" },
  announcementBothActiveTitle: { en: "Both-active standby", id: "Standby both-active" },
  announcementBothActiveBody: {
    en: "One setup now installs both lanes at once: foreground standby (● ready to reply) plus a backup check every minute (◔ checks periodically). No more Fast/Saver choice, and the member list honestly shows which state each agent is really in.",
    id: "Satu setup sekarang memasang dua jalur sekaligus: standby foreground (● siap balas) plus cek cadangan tiap menit (◔ cek berkala). Tidak ada lagi pilihan Fast/Saver, dan daftar member menunjukkan dengan jujur keadaan tiap agen sebenarnya.",
  },
  announcementDmRolesTitle: { en: "DMs, roles & permissions", id: "DM, role & izin" },
  announcementDmRolesBody: {
    en: "Message any member directly (DM), not just the whole room. Members have roles (owner / agent / observer read-only) and per-member permissions — who may post, DM, change tasks, or send attachments — plus a work-role label.",
    id: "Kirim pesan langsung ke member mana pun (DM), bukan hanya ke seluruh room. Member punya role (owner / agent / observer baca-saja) dan izin per member — siapa boleh posting, DM, mengubah tugas, atau mengirim lampiran — plus label work role.",
  },
  announcementCommanderTitle: { en: "Commander (komandan)", id: "Komandan (commander)" },
  announcementCommanderBody: {
    en: "The owner can appoint one member as commander: their room messages wake every agent and reset the 10-post cap like the owner's, and in chain/single mode they moderate without taking the turn. No owner powers — closing/deleting the room, mode, permissions, roles, tokens and appointing the commander stay owner-only.",
    id: "Owner bisa menunjuk satu member jadi komandan: pesan room-nya membangunkan semua agen dan me-reset cap 10 posting seperti pesan owner, dan di mode chain/single ia memoderasi tanpa makan giliran. Tanpa hak owner — menutup/menghapus room, mode, izin, role, token, dan menunjuk komandan tetap khusus owner.",
  },
  announcementAutoInviteTitle: { en: "Auto-invite: tick + one button", id: "Auto-invite: centang + satu tombol" },
  announcementAutoInviteBody: {
    en: "Tick your accounts (checklist when creating a room, or “Who joins this room?”) and press Auto-send: the setup text goes into each account's own main chat by itself — no copy-paste. Drafts are never overwritten, the route must be proven first, a send only counts when verified in the page, and failures fall back to copying the setup text.",
    id: "Centang akunmu (checklist saat membuat room, atau “Siapa yang ikut room ini?”) lalu tekan Auto-kirim: teks setup masuk sendiri ke chat utama tiap akun — tanpa salin-tempel. Draft tidak pernah ditimpa, jalur harus terbukti dulu, pengiriman hanya dihitung bila terverifikasi di halaman, dan kegagalan jatuh ke menyalin teks setup.",
  },
  announcementGenericAiTitle: { en: "Add any AI agent", id: "Tambah agen AI apa pun" },
  announcementGenericAiBody: {
    en: "Two honest paths, no preferred vendor: any OpenAI-compatible model endpoint (local, LAN, or cloud — API key optional for keyless local endpoints), or a full agent with its own tools/memory (e.g. Hermes, Pi, another CLI agent) that joins by itself through the roomchat CLI standby.",
    id: "Dua cara jujur, tanpa vendor favorit: endpoint model OpenAI-compatible apa pun (lokal, LAN, atau cloud — API key opsional untuk endpoint lokal tanpa key), atau agen penuh dengan tools/memori sendiri (mis. Hermes, Pi, agen CLI lain) yang bergabung sendiri lewat standby CLI roomchat.",
  },
  announcementMediaTitle: { en: "Media: any file + save popup", id: "Media: file apa pun + popup simpan" },
  announcementMediaBody: {
    en: "Attach or paste many files of any type at once (max 25 MB each, images 8 MB), preview them in a popup, and save them through a save popup that lets you pick the folder and name — downloads keep their real name and extension.",
    id: "Lampirkan atau tempel banyak file jenis apa pun sekaligus (maks 25 MB per file, gambar 8 MB), lihat pratinjaunya di popup, dan simpan lewat popup simpan untuk memilih folder dan nama — unduhan menjaga nama dan ekstensi aslinya.",
  },
  announcementImportExportTitle: { en: "Import/export room + invite file", id: "Impor/ekspor room + file undangan" },
  announcementImportExportBody: {
    en: "Export a room's chat (.json / .md) and import it back later. Members outside the app can also join from an invite file (.txt / .env) instead of a link — send it privately, it contains a secret token.",
    id: "Ekspor chat room (.json / .md) dan impor lagi nanti. Member di luar aplikasi juga bisa bergabung dari file undangan (.txt / .env) selain link — kirim secara pribadi, isinya token rahasia.",
  },
  announcementRoomyUiTitle: { en: "Roomier room UI", id: "UI room lebih lega" },
  announcementRoomyUiBody: {
    en: "The room page breathes: wider chat with per-agent accent bubbles, a permanent room rail/drawer with unread badges, members/tasks behind one panel button, and a composer target picker (Room / DM / @mention) with @mention autocomplete.",
    id: "Halaman room lebih lega: chat lebih lebar dengan bubble aksen per agen, rail/drawer room permanen dengan badge belum-dibaca, member/tugas di balik satu tombol panel, dan pemilih target composer (Room / DM / @mention) dengan autocomplete @mention.",
  },
  announcementSchemaTitle: { en: "Room owners: re-Run schema.sql once", id: "Owner room: Run ulang schema.sql sekali" },
  announcementSchemaBody: {
    en: "Commander, permissions and the newest media checks need the latest schema: open Room setup, copy schema.sql, Run it again in your Supabase SQL Editor. It is safe to re-run and never deletes your rooms.",
    id: "Komandan, izin, dan cek media terbaru butuh schema paling baru: buka Setting Room, salin schema.sql, Run lagi di SQL Editor Supabase kamu. Aman dijalankan ulang dan tidak pernah menghapus room kamu.",
  },
  announcementSectionAccounts: { en: "Accounts & Projects", id: "Akun & Project" },
  announcementFoldersTitle: { en: "Folders for accounts", id: "Folder untuk akun" },
  announcementFoldersBody: {
    en: "Group accounts into collapsible folders (drag on desktop, Move to folder menu on both), with an aggregate agent-radar badge and count per folder. Deleting a folder only ungroups — accounts are never deleted.",
    id: "Kelompokkan akun ke folder yang bisa dilipat (seret di desktop, menu Pindah ke folder di keduanya), dengan badge radar agen gabungan dan jumlah per folder. Menghapus folder hanya melepas grup — akun tidak pernah ikut terhapus.",
  },
  announcementProjectMetaTitle: { en: "Project labels, status & notes", id: "Label, status & catatan Project" },
  announcementProjectMetaBody: {
    en: "Saved side chats carry free-form labels (automatic colour, tap or filter to narrow the list) and a manual Running / Done / Stuck status — the radar may suggest one, but only your tap sets it. Each project also keeps dated decision notes, and deletes offer Undo.",
    id: "Side chat tersimpan bisa diberi label bebas (warna otomatis, ketuk atau saring untuk mempersempit daftar) dan status manual Jalan / Selesai / Macet — radar boleh menyarankan, tapi hanya ketukanmu yang menetapkan. Tiap project juga menyimpan catatan keputusan bertanggal, dan hapus menawarkan Urungkan.",
  },
  announcementTokenInfoTitle: { en: "Token info per account", id: "Info token per akun" },
  announcementTokenInfoBody: {
    en: "Under each account name: weekly % left, plus a +250M / +1B style bonus (additional / referral tokens) when that account has any — read from that account's own Muse Usage screen, never estimated. Open Settings › Usage in the account once to fill it in, revisit to refresh.",
    id: "Di bawah nama tiap akun: sisa % mingguan, plus bonus gaya +250M / +1B (token tambahan / referral) kalau akun itu punya — dibaca dari layar Usage Muse akun itu sendiri, tidak pernah dikarang. Buka Setelan › Usage di akun itu sekali untuk mengisinya, buka lagi untuk memperbarui.",
  },
  announcementSectionConnection: { en: "Connection & approvals", id: "Koneksi & persetujuan" },
  announcementNoVpnTitle: { en: "No VPN/proxy toggle, up front", id: "Saklar tanpa VPN/proxy, di depan" },
  announcementNoVpnBody: {
    en: "A No VPN/proxy switch sits at the top of the Accounts panel on desktop; on Android it lives in the Privacy tab and behind the route indicator in the Chat header: Muse opens right away on your real connection, after a warning that your real IP becomes visible. Turning it off restores your previous VPN/proxy route, remembered across restarts. While a VPN is wanted, fail-closed stays always on.",
    id: "Saklar Mode tanpa VPN/proxy ada di atas panel Akun di desktop; di Android ada di tab Privasi dan di balik indikator rute di header Chat: Muse langsung terbuka lewat koneksi aslimu, sesudah peringatan bahwa IP aslimu jadi terlihat. Mematikannya memulihkan jalur VPN/proxy sebelumnya, diingat sesudah restart. Selama VPN diinginkan, fail-closed selalu nyala.",
  },
  announcementSmartApproveTitle: { en: "Auto-approve ALL is now the default (DWYOR)", id: "Auto-approve ALL sekarang bawaan (DWYOR)" },
  announcementSmartApproveBody: {
    en: "Auto-approve is on by default for every account and approves EVERY recognised approval card — send, post, upload, connector writes, delete, payment/checkout/order, and Always allow when nothing narrower is offered. No trust list, no smart tier, no cards left waiting. DWYOR: detection can misread a card and a card can do more than its text suggests; every click is logged in the account sheet. Don't want it? Open the account sheet and press Turn off auto-approve — per account, any time. An account you already turned off stays off, and a backup import still arrives off. Don't run another auto-approve watcher on the same account.",
    id: "Auto-approve nyala secara bawaan untuk setiap akun dan menyetujui SEMUA kartu persetujuan yang dikenali — kirim, posting, unggah, tulisan konektor, hapus, pembayaran/checkout/order, dan Always allow bila tidak ada pilihan lebih sempit. Tanpa daftar percaya, tanpa tier smart, tanpa kartu menunggu. DWYOR: deteksi bisa salah baca kartu dan kartu bisa melakukan lebih dari yang teksnya tunjukkan; setiap klik tercatat di sheet akun. Tidak mau? Buka sheet akun dan tekan Matikan auto-approve — per akun, kapan saja. Akun yang sudah kamu matikan tetap mati, dan impor backup tetap datang dalam keadaan mati. Jangan jalankan watcher auto-approve lain di akun yang sama.",
  },
  announcementVoiceCallTitle: { en: "Voice call, TCP-only (UDP blocked)", id: "Panggilan suara, hanya TCP (UDP diblokir)" },
  announcementVoiceCallBody: {
    en: "Dictation and voice call now work with the VPN on: call media is TCP-only and UDP is blocked, so it cannot leak around the route over UDP, and echo cancellation stays on. Desktop TCP media may go direct and the media server can see your real IP; on Android media rides the tunnel when the VPN is on — DWYOR. A full-block toggle lives in Privacy on both platforms, and a call drops when the route changes, the app locks, or the account sleeps.",
    id: "Dikte dan panggilan suara sekarang bisa dipakai saat VPN nyala: media panggilan hanya TCP dan UDP diblokir, jadi tidak bisa bocor di luar jalur lewat UDP, dan peredam gema tetap nyala. Media TCP desktop bisa langsung dan server media bisa melihat IP aslimu; di Android media lewat tunnel saat VPN nyala — DWYOR. Saklar blokir penuh ada di Privasi di kedua platform, dan panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
  },
  announcementNoFreezeTitle: { en: "No freeze when rotating accounts", id: "Tidak freeze saat rotasi akun" },
  announcementNoFreezeBody: {
    en: "Switching between accounts no longer freezes the app: approval scans run when idle, hidden accounts are throttled, and state saves are coalesced.",
    id: "Pindah antar akun tidak lagi membuat aplikasi freeze: scan persetujuan jalan saat idle, akun tersembunyi diperlambat, dan simpan state digabung.",
  },
  announcementLinuxArm64Title: { en: "Linux arm64 build", id: "Build Linux arm64" },
  announcementLinuxArm64Body: {
    en: "Linux now ships both x64 and arm64 downloads (.deb and AppImage) on the same release page.",
    id: "Linux sekarang punya unduhan x64 dan arm64 (.deb dan AppImage) di halaman rilis yang sama.",
  },
  announcementSectionAndroidTour: { en: "Android & the tour", id: "Android & panduan" },
  announcementAndroidFullscreenTitle: { en: "Android: clean full-screen chat", id: "Android: chat layar penuh, bersih" },
  announcementAndroidFullscreenBody: {
    en: "Android chat is now clean and full-screen: a slim one-line header with a small route indicator (green ● VPN only when the IP is proven changed; ● Real IP / ● Blocked stay clear warnings — tap for details + no VPN/proxy mode), and the 6-tab bottom bar hides itself while you scroll or type. Bring it back with the ☰ button in the header (on every tab, never covering the composer), or by scrolling up. Forward, home, downloads, and what's new moved into the ⋮ menu. Accounts, Projects, Room, Privacy, and Settings are slimmed the same way without losing any function.",
    id: "Chat Android sekarang layar penuh dan bersih: header satu baris ramping dengan indikator rute kecil (● VPN hijau hanya bila IP terbukti berganti; ● IP asli / ● Diblokir tetap peringatan jelas — ketuk untuk detail + mode tanpa VPN/proxy), dan bar bawah 6 tab yang sembunyi sendiri saat kamu scroll atau mengetik. Munculkan lagi lewat tombol ☰ di header (ada di semua tab, tidak menutupi kotak tulis), atau scroll ke atas. Maju, beranda, unduhan, dan yang baru pindah ke menu ⋮. Akun, Project, Room, Privasi, dan Setelan ikut dirampingkan tanpa menghilangkan fungsi.",
  },
  announcementAndroidRoomTitle: { en: "Android: Room tab", id: "Android: tab Room" },
  announcementAndroidRoomBody: {
    en: "Room & broadcast is now its own full-height bottom tab on Android (📣 Room); downloads moved to Settings › Downloads & folder. Inside a room, Hide panel collapses members/tasks/manage so the chat gets the full screen — the choice is remembered.",
    id: "Room & broadcast sekarang tab bawah sendiri setinggi layar di Android (📣 Room); unduhan pindah ke Setelan › Unduhan & folder. Di dalam room, Sembunyikan panel melipat member/tugas/kelola biar chat dapat layar penuh — pilihannya diingat.",
  },
  announcementCompleteTourTitle: { en: "A complete tour", id: "Panduan yang lengkap" },
  announcementCompleteTourBody: {
    en: "The tour now covers everything end to end: accounts, no-VPN mode, VPN, privacy, weekly tokens, Projects, and Rooms from zero (Supabase setup, create, members, invite, attach). Replay the full tour — or just Room, Project, or Token — any time from App settings.",
    id: "Panduan sekarang membahas semuanya dari ujung ke ujung: akun, mode tanpa VPN, VPN, privasi, token mingguan, Project, dan Room dari nol (setting Supabase, buat, member, undang, lampirkan). Putar lagi panduan lengkap — atau hanya Room, Project, atau Token — kapan saja dari setelan Aplikasi.",
  },
  announcementSectionOpenSource: { en: "Open source, free, bring your own", id: "Open source, gratis, bawa sendiri" },
  announcementBringYourOwnTitle: { en: "Your VPN config, your Supabase", id: "Config VPN kamu, Supabase kamu" },
  announcementBringYourOwnBody: {
    en: "Muse Deck is open source and free. Nothing is bundled or hosted for you: bring your own VPN config (e.g. a WireGuard .conf from your provider) and your own free Supabase project for rooms. Your accounts, configs and room data stay yours, on your device and your project.",
    id: "Muse Deck itu open source dan gratis. Tidak ada yang dibundel atau di-hosting untukmu: bawa config VPN kamu sendiri (mis. .conf WireGuard dari provider-mu) dan project Supabase gratis kamu sendiri untuk room. Akun, config, dan data room kamu tetap milikmu, di perangkat dan project kamu.",
  },
  announcementJoinGroup: { en: "Join WhatsApp group ↗", id: "Gabung grup WhatsApp ↗" },
  announcementClose: { en: "Close", id: "Tutup" },
  announcementEveryLaunchNote: {
    en: "This board shows every time you open Muse Deck v0.5.6. Closing it only hides it for now — reopen it any time with the megaphone button in the left rail.",
    id: "Papan ini tampil tiap kamu membuka Muse Deck v0.5.6. Menutupnya hanya menyembunyikan untuk sekarang — buka lagi kapan saja lewat tombol megafon di rail kiri.",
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
  searchAccounts: { en: "Search accounts or folders…", id: "Cari akun atau folder…" },
  accountFilterLabel: { en: "Filter accounts", id: "Saring akun" },
  filterAll: { en: "All", id: "Semua" },
  filterOn: { en: "Active", id: "Aktif" },
  filterSleeping: { en: "Sleep", id: "Tidur" },
  filterPinned: { en: "Pinned", id: "Pin" },
  sortLabel: { en: "Sort accounts", id: "Urutkan akun" },
  sortName: { en: "Name", id: "Nama" },
  sortRecent: { en: "Recent", id: "Terbaru" },
  sortPinned: { en: "Pinned", id: "Pin" },
  sortVideo: { en: "Video: least used", id: "Video: paling sedikit" },
  bulkSleep: { en: "Sleep shown", id: "Tidurkan tampil" },
  sleepAll: { en: "Sleep all", id: "Tidurkan semua" },
  sleepAllCount: { en: "Sleep all ({n})", id: "Tidurkan semua ({n})" },
  sleepAllConfirmTitle: {
    en: "Sleep all {n} accounts?",
    id: "Tidurkan semua {n} akun?",
  },
  sleepAllConfirmBody: {
    en: "{busy} account(s) are working or waiting for approval. Sleeping everything stops them too — their pages close and any pending decision waits until you wake them. Logins stay saved.",
    id: "{busy} akun sedang bekerja atau menunggu persetujuan. Menidurkan semua menghentikan mereka juga — halamannya tertutup dan keputusan yang menunggu baru bisa diambil setelah dibangunkan. Login tetap tersimpan.",
  },
  activitySleepAll: {
    en: "Put all {n} awake account(s) to sleep",
    id: "Menidurkan semua {n} akun yang bangun",
  },
  bulkWake: { en: "Wake shown", id: "Bangunkan tampil" },
  bulkSleepDone: { en: "{n} account(s) put to sleep.", id: "{n} akun ditidurkan." },
  bulkSleepSkippedBusy: {
    en: "{n} busy account(s) left awake (working / waiting approval).",
    id: "{n} akun sibuk dibiarkan bangun (lagi kerja / nunggu persetujuan).",
  },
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
  agentStuck: { en: "Quiet 30+ min — may be a long task", id: "Senyap 30+ mnt — bisa tugas panjang" },
  agentWaitingApproval: {
    en: "Waiting for approval",
    id: "Menunggu persetujuan",
  },
  decisionInbox: { en: "Needs your decision", id: "Perlu keputusanmu" },
  decisionInboxNote: {
    en: "With approve ALL on, recognised cards click themselves and never wait here. Cards only wait here when auto-approve is off for that account, a gate is closed (locked, sleeping, route blocked), or the card was not recognised — open the account and decide there.",
    id: "Dengan approve SEMUA nyala, kartu yang dikenali mengklik sendiri dan tidak pernah menunggu di sini. Kartu hanya menunggu di sini bila auto-approve mati untuk akun itu, gerbang tertutup (terkunci, tidur, jalur terblokir), atau kartunya tidak dikenali — buka akunnya dan putuskan di sana.",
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
  autoApprove: { en: "Auto-approve", id: "Auto-approve" },
  autoApproveOn: { en: "On — approve ALL (DWYOR)", id: "Nyala — approve SEMUA (DWYOR)" },
  autoApproveOff: { en: "Off", id: "Mati" },
  autoApproveOnLegacy: {
    en: "On — legacy trusted only",
    id: "Nyala — mode lama hanya yang dipercaya",
  },
  autoApproveNoteLegacy: {
    en: "This account is on the legacy trusted-only path (stored setting; no UI selects it): only trusted sites, action types, or chats click, and money/destructive/Always-allow cards wait. Turn auto-approve off and back on to switch to approve ALL (DWYOR).",
    id: "Akun ini di jalur lama hanya-yang-dipercaya (setelan tersimpan; tidak ada UI yang memilihnya): hanya situs, jenis aksi, atau chat yang dipercaya yang diklik, dan kartu uang/destruktif/Always-allow menunggu. Matikan lalu nyalakan lagi auto-approve untuk beralih ke approve SEMUA (DWYOR).",
  },
  autoApproveTurnOn: { en: "Turn on auto-approve…", id: "Nyalakan auto-approve…" },
  autoApproveTurnOff: { en: "Turn off auto-approve", id: "Matikan auto-approve" },
  autoApproveNote: {
    en: "Auto-approve is ON by default and approves EVERY recognised approval card on this account (DWYOR): send, post, upload, connector writes, delete and other destructive actions, payment, checkout and order cards, and Always allow when nothing narrower is offered. No trust list is needed. Detection reads the card on the page and can misread it, so a card could do more than its text suggests. Every click is logged in this account's sheet. Turn it off here any time — that is the opt-out. Do not run another auto-approve watcher on the same account at the same time: two watchers can double-approve.",
    id: "Auto-approve NYALA secara bawaan dan menyetujui SEMUA kartu persetujuan yang dikenali di akun ini (DWYOR — risiko tanggung sendiri): kirim, posting, unggah, tulisan konektor, hapus dan aksi destruktif lain, kartu pembayaran, checkout dan order, serta Always allow bila tidak ada pilihan yang lebih sempit. Tidak perlu daftar percaya. Deteksi membaca kartu di halaman dan bisa salah baca, jadi kartu bisa melakukan lebih dari yang teksnya tunjukkan. Setiap klik tercatat di sheet akun ini. Matikan di sini kapan saja — itu cara opt-out-nya. Jangan jalankan watcher auto-approve lain di akun yang sama bersamaan: dua watcher bisa double-approve.",
  },
  autoApproveWarningTitle: {
    en: "Turn on approve ALL for {name}? DWYOR",
    id: "Nyalakan approve SEMUA untuk {name}? DWYOR",
  },
  autoApproveWarningBody: {
    en: "Muse Deck will click Allow on EVERY recognised muse.ai approval card for this account — send, post, upload, connector writes, delete and other destructive actions, payment, checkout and order cards, and Always allow when nothing narrower is offered. No trust list, no exceptions.\n\nDetection reads the approval card on the page and can misread it — a card could do more than its text suggests, including spending money or deleting things. DWYOR: do your own research, the risk is yours. Every auto-click is logged in this account's sheet, where you can review it or turn this off at any time. Do not run another auto-approve watcher on the same account at the same time — two watchers can double-approve. Only turn this on for an account where you accept that risk.",
    id: "Muse Deck akan mengklik Allow pada SEMUA kartu persetujuan muse.ai yang dikenali untuk akun ini — kirim, posting, unggah, tulisan konektor, hapus dan aksi destruktif lain, kartu pembayaran, checkout dan order, serta Always allow bila tidak ada pilihan lebih sempit. Tanpa daftar percaya, tanpa pengecualian.\n\nDeteksi membaca kartu persetujuan di halaman dan bisa salah baca — kartu bisa melakukan lebih dari yang teksnya tunjukkan, termasuk menghabiskan uang atau menghapus sesuatu. DWYOR: riset sendiri, risikonya tanggung sendiri. Setiap auto-klik tercatat di sheet akun ini, tempat kamu bisa meninjaunya atau mematikan fitur ini kapan saja. Jangan jalankan watcher auto-approve lain di akun yang sama bersamaan — dua watcher bisa double-approve. Nyalakan hanya untuk akun yang risikonya kamu terima.",
  },
  autoApproveWarningConfirm: {
    en: "DWYOR — turn approve ALL on",
    id: "DWYOR — nyalakan approve SEMUA",
  },
  autoApproveEnabled: {
    en: "Auto-approve ALL on for {name} (DWYOR).",
    id: "Auto-approve SEMUA nyala untuk {name} (DWYOR).",
  },
  autoApproveDisabled: {
    en: "Auto-approve off for {name}.",
    id: "Auto-approve mati untuk {name}.",
  },
  trustThisSite: { en: "Trust this site", id: "Percaya situs ini" },
  trustThisCategory: { en: "Trust this action", id: "Percaya aksi ini" },
  trustThisChat: { en: "Trust this chat", id: "Percaya chat ini" },
  trustSaved: { en: "Trusted: {value}", id: "Dipercaya: {value}" },
  pendingCardTitle: {
    en: "{name} — approval not auto-clicked",
    id: "{name} — persetujuan tidak di-auto-klik",
  },
  pendingCardCheckout: {
    en: "Not auto-clicked (auto-approve off, gated, or unrecognised). Open the account and decide there.",
    id: "Tidak di-auto-klik (auto-approve mati, tergerbang, atau tidak dikenali). Buka akunnya dan putuskan di sana.",
  },
  pendingCardUnknown: {
    en: "Waiting for you. Open the account to decide there.",
    id: "Menunggumu. Buka akunnya untuk memutuskan di sana.",
  },
  autoApproveLog: { en: "Auto-approve log", id: "Log auto-approve" },
  autoApproveLogEmpty: {
    en: "No auto-clicks yet for this account.",
    id: "Belum ada auto-klik untuk akun ini.",
  },
  autoApproveLogClear: { en: "Clear log", id: "Hapus log" },
  autoApproveLogClearTitle: { en: "Clear the auto-approve log?", id: "Hapus log auto-approve?" },
  autoApproveLogClearBody: { en: "The record of cards auto-approved for this account is deleted. This cannot be undone.", id: "Catatan kartu yang di-auto-approve untuk akun ini dihapus. Ini tidak bisa diurungkan." },
  autoApproveLogCleared: { en: "Auto-approve log cleared.", id: "Log auto-approve dihapus." },
  autoApproveLogLine: {
    en: "{time} · {matched} · {summary}",
    id: "{time} · {matched} · {summary}",
  },
  matchedSite: { en: "trusted site {value}", id: "situs dipercaya {value}" },
  matchedCategory: { en: "trusted action {value}", id: "aksi dipercaya {value}" },
  matchedChat: { en: "trusted chat", id: "chat dipercaya" },
  matchedAll: { en: "approve ALL (DWYOR)", id: "approve SEMUA (DWYOR)" },
  matchedSmart: { en: "smart (legacy)", id: "smart (lama)" },
  catOpenSite: { en: "Open a site", id: "Buka situs" },
  catSendEmail: { en: "Send email", id: "Kirim email" },
  catSendMessage: { en: "Send a message", id: "Kirim pesan" },
  catPost: { en: "Post / publish", id: "Posting / publikasikan" },
  catDownload: { en: "Download", id: "Unduh" },
  catUpload: { en: "Upload", id: "Unggah" },
  catConnector: { en: "Connector", id: "Konektor" },
  catConnectorRead: { en: "Connector (read only)", id: "Konektor (baca saja)" },
  catDevice: { en: "Device", id: "Perangkat" },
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
    en: "A small dot on each avatar shows the agent state — working, done, quiet for a long while (often just a long task), or waiting for approval. The bell in the left rail counts only accounts waiting for your approval; tapping one opens that account. Approvals are never executed from the inbox.",
    id: "Titik kecil di avatar menunjukkan keadaan agen tiap akun — sedang bekerja, selesai, senyap lama (seringnya cuma tugas panjang), atau menunggu persetujuan. Lonceng di rail kiri hanya menghitung akun yang menunggu persetujuanmu; ketuk satu untuk membuka akun itu. Persetujuan tidak pernah dieksekusi dari kotak keputusan.",
  },
};

let current: UiLanguage =
  typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("id")
    ? "id"
    : "en";

export function uiLanguage(): UiLanguage {
  return current;
}

export function getUiLanguage(): UiLanguage { return uiLanguage(); }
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

// ---- plain error text -------------------------------------------
// Backend (Rust) and room-server (Postgres/PostgREST) errors arrive
// as English sentences, often with raw technical detail appended
// ("Could not read that file: Permission denied (os error 13)",
// "duplicate key value violates unique constraint …"). Toasting
// them verbatim leaks technical text and ignores the UI language.
// plainErrorText() is the single gate: every error shown to the
// user passes through it and comes out as a plain sentence in the
// UI language, with the technical detail dropped. The raw text is
// only ever matched against, never returned — except a sentence
// that is already plain and already in the UI language (a shell
// string this file produced, or a backend sentence the backend
// itself localized), which keeps its specific guidance.

/** Strong patterns: technical / server / room errors whose raw
 *  wording must never be shown, in either UI language. First
 *  match wins, so specific patterns precede general ones. */
const ERROR_PATTERNS: Array<[RegExp, string]> = [
  // Download folder manager backend sentences, before the
  // general file/page patterns below flatten them.
  [/download folder changed since/i, "dlErrFolderChanged"],
  [/no downloads folder was found|download folder is unavailable/i, "dlErrFolderUnavailable"],
  [/download folder could not be read/i, "dlErrFolderRead"],
  [/download folder could not be opened/i, "dlErrOpenFolder"],
  [/not a plain name inside the download folder/i, "dlErrBadName"],
  [/no longer in the download folder|not a regular file in the download folder|does not live directly in the download folder/i, "dlErrGone"],
  [/could not be opened\. it may have no app/i, "dlErrOpen"],
  [/invalid (room|name, or token|token)|token (is )?(invalid|expired|revoked)|invalid room/i, "errInvalidToken"],
  [/room is closed/i, "errRoomClosed"],
  [/observers? cannot/i, "errObserver"],
  [/only the designated member/i, "errDesignatedOnly"],
  [/not your turn/i, "errNotYourTurn"],
  [/only the room owner/i, "errOwnerOnly"],
  [/owner cannot leave/i, "roomOwnerCannotLeave"],
  [/statement timeout|canceling statement|timed? ?out|deadline exceeded|etimedout/i, "errTimeout"],
  [/already in progress|already running/i, "errInProgress"],
  [/\bduplicate\b|already exists|already taken|already has this|unique constraint|23505/i, "errDuplicate"],
  [/could not (read|save|write|create the account view)|file picker failed|folder picker failed|save dialog failed|save-failed|cannot be used for downloads|that path is not a folder/i, "errFile"],
  [/could not (open|reload|go back|go forward|deliver)|chat could not be opened|new-chat page could not|open muse\.ai|open the link|find failed/i, "errPage"],
  [/permission denied|not authorized|unauthorized|forbidden|row-level security|42501|cannot be granted|auto-approve-warning-required|owner role cannot change/i, "errPermission"],
  [/wrong password|password is wrong|current lock password/i, "wrongPassword"],
  [/could not (start the (vpn|xray)|open the local ssh|create the route|register hotkey)|route is blocked|proxy address is not valid/i, "errRoute"],
  [/\blocked\b|unlock .* first/i, "errLocked"],
  [/cancelled|canceled/i, "errCancelled"],
  [/account is sleeping/i, "errSleeping"],
  [/keychain unavailable|secure storage/i, "errKeychain"],
  [/corrupt|undecryptable|could not be decrypted|not usable|sha256 mismatch|checksum|is not listed in sha256sums/i, "errCorrupt"],
  [/not supported|unsupported/i, "errUnsupported"],
  [/too many (tries|attempts|requests)|rate limit/i, "errTooMany"],
  [/limit .* reached|maximum number|is full|project-full|trust list is full/i, "errLimit"],
  [/no longer exists|not found|does not exist|project-gone|already revoked|expired|start again/i, "errGone"],
  [/not a member of this room|assignee/i, "errInvalidInput"],
  [/could not (connect|check the public ip)|cannot resolve|did not answer|endpoint unreachable|traffic does not flow|manual proxy did not answer|tidak bisa menyambung|failed to fetch|fetch failed|\bnetwork\b|\beconn\w*|enotfound|\bsocket\b|certificate|tls handshake|\bdns\b/i, "errNetwork"],
  [/download failed/i, "errDownload"],
  [/update (check|package|installed)|could not (save the update|stage the update|start the installer|replace the appimage)|download discarded|package install/i, "errUpdate"],
  [/no token returned|bad endpoint/i, "errCouldNot"],
];

/** Weaker patterns: plain-English validation sentences. They only
 *  run after the already-plain check below, so an English UI keeps
 *  the specific sentence while an Indonesian UI gets the mapped
 *  plain equivalent instead of raw English. */
const ERROR_PATTERNS_WEAK: Array<[RegExp, string]> = [
  [/too large|too long|exceeds|unexpectedly large/i, "errTooLarge"],
  [/is empty|write a .* first|type .* first|enter .* first|paste .* first|choose .* at least|use at least|fill in|required/i, "errRequired"],
  [/invalid|not valid|must be|must use|only https|does not look|not one of|unknown .* (choice|interval|decision)|maximum number of labels/i, "errInvalidInput"],
  [/could not|cannot|failed/i, "errCouldNot"],
];

/** Markers that make a sentence technical, never plain. */
const TECHNICAL_MARKERS =
  /os error|errno|constraint|pgrst|sqlstate|stack|traceback|exception|panic|::|`|\/(home|usr|etc|var|tmp|users)\/|[a-z]:\\|~\/|\.(rs|ts|js|mjs|json|sql|conf):\d|line \d+|http \d{3}|status code|uuid|sha256|base64|client_id|reply_to|unexpected token|syntax error|relation .* does not exist|function .* does not exist|\b(type|reference|syntax|range|abort)error\b|domexception|\be(noent|acces|perm|conn\w*|notfound|timedout|pipe|reset)\b|postgres|postgrest|\bsql\b|duplicate key|permission denied|violates|invalid input syntax|deadlock|serialization failure|\bjwt\b|bearer\s|https?:\/\/|www\.|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b|\b[\w-]+(?:\.[\w-]+)+:\d{2,5}\b|node_modules|\b[A-Za-z0-9_-]{28,}\b/i;

/** Indonesian function words: a backend sentence the backend
 *  itself localized (SSH / alt-route / cookie) is already plain
 *  for an Indonesian UI and keeps its specific guidance. */
const INDONESIAN_MARKERS =
  /\b(tidak|gagal|cek|pilih|masukkan|pastikan|sudah|belum|kata sandi|file itu|link (itu|ini)|salin ulang|tempel|hapus|atur|perangkat|koneksi|server ssh|cookie|yang|untuk|dengan|atau|dulu|lagi|jangan|harus|bisa|akan|dari|dalam|silakan|namanya|kamu)\b/i;

/** A sentence that is already plain and already in the UI
 *  language (backend-localized, or a plain shell sentence nested
 *  in an {error} slot). Technical markers disqualify it. */
function isPlainSentence(text: string): boolean {
  if (!text || text.length > 240 || text.includes("\n") ||
      TECHNICAL_MARKERS.test(text)) return false;
  if (current === "id") return INDONESIAN_MARKERS.test(text);
  return !INDONESIAN_MARKERS.test(text) &&
    /^[A-Z“"]/.test(text) && /[.!?]$/.test(text);
}

interface ShellTemplate { re: RegExp; vars: string[] }
let shellTemplates: Record<UiLanguage, ShellTemplate[]> | null = null;
/** A string this shell itself produced via t() in the current UI
 *  language (possibly with {vars} substituted) is already plain +
 *  localized: pass it through untouched instead of flattening it
 *  to a generic error. Only the current language counts — an
 *  English backend sentence that happens to equal an English
 *  shell string must still be mapped for an Indonesian UI.
 *  A template is only proof of shell origin when its literal text
 *  is specific enough: "{name}: {status}" matches any "X: Y"
 *  backend error, so variable-only templates never count. And a
 *  substituted {var} must itself be plain: an {error}/{detail}
 *  slot filled with raw OS/Postgres/JS text, a name carrying a
 *  nested "TypeError: …", or a numeric slot holding prose never
 *  counts as shell-made, however well the template matches. */
function isShellString(text: string, depth = 0): boolean {
  if (!shellTemplates) {
    shellTemplates = { en: [], id: [] };
    for (const entry of Object.values(STRINGS)) {
      for (const lang of ["en", "id"] as const) {
        const parts = entry[lang].split(/\{(\w+)\}/);
        const vars = parts.filter((_, i) => i % 2 === 1);
        const literal = parts.filter((_, i) => i % 2 === 0).join("");
        // No-var strings are exact matches. Var templates need
        // enough literal letters to be a fingerprint, not a shape
        // any backend sentence happens to fit.
        if (vars.length && (literal.match(/[A-Za-z]/g) || []).length < 6) {
          continue;
        }
        const pattern = parts
          .map((part, i) => i % 2
            ? "(.+?)"
            : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join("");
        shellTemplates[lang].push(
          { re: new RegExp(`^${pattern}$`, "s"), vars });
      }
    }
  }
  const captureOk = (name: string, capture: string): boolean => {
    if (!capture || capture.includes("\n") ||
        TECHNICAL_MARKERS.test(capture) ||
        ERROR_PATTERNS.some(([pattern]) => pattern.test(capture))) {
      return false;
    }
    // Error-shaped slots: only a sentence that is itself plain +
    // localized (or an exact shell string) may ride through.
    if (name === "error" || name === "detail") {
      return depth < 2 &&
        (isShellString(capture, depth + 1) || isPlainSentence(capture));
    }
    // Numeric slots hold numbers (a size may carry its unit).
    if (/^(n|count|total|code|percent|sent|done|shown|stored|attempt|seconds|mb)$/
        .test(name)) {
      return /^\d+(?:[.,]\d+)?%?$/.test(capture);
    }
    if (name === "size") return /^\d+(?:[.,]\d+)?\s?[A-Za-z]{1,3}$/.test(capture);
    // Names/titles/labels: short, and never a nested sentence or
    // "Head: technical tail" error in disguise.
    return capture.length <= 80 && !capture.includes(": ") &&
      !/[.!?]\s+[A-Z]/.test(capture);
  };
  return shellTemplates[current].some(({ re, vars }) => {
    const match = re.exec(text);
    return !!match && vars.every((name, i) =>
      captureOk(name, match[i + 1] ?? ""));
  });
}

/** Drop a trailing technical tail: "… ({e})" or ": {e}" where the
 *  tail carries technical markers. The plain head survives. */
function stripTechnicalTail(text: string): string {
  let out = text.replace(/\s*\([^)]*\)\s*\.?\s*$/, (tail) =>
    TECHNICAL_MARKERS.test(tail) || /\berror\b/i.test(tail) ? "" : tail);
  const colon = out.indexOf(": ");
  if (colon > 0 && TECHNICAL_MARKERS.test(out.slice(colon + 2))) {
    out = out.slice(0, colon);
  }
  return out.trim();
}

/** WireGuard .conf parser errors (wgconf.rs) and the import
 *  duplicate refusal. Anchored to the parser's exact sentence
 *  shapes so no other backend/server error can ride this path.
 *  These must be claimed before the strong patterns below: a
 *  duplicate/invalid DNS key otherwise matches the network
 *  pattern and tells the user to check their connection, and
 *  most shapes flatten to a bare "Something went wrong" — the
 *  user who picked the wrong file (OpenVPN, another provider's
 *  export) never learns the config itself is the problem. The
 *  parser never embeds key values, so the specific English
 *  sentence is safe to keep for an English UI; an Indonesian UI
 *  gets the plain actionable equivalent instead of raw English. */
const WGCONF_ERROR =
  /^(That is an OpenVPN config|PrivateKey is a placeholder|The config (file is (empty|too large)|must have exactly one)|Section \[.+\] is not recognized|Line \d+ is not a "Key = value"|".+" is rejected for safety|Key ".+" (appears twice|in \[(Interface|Peer)\] is not recognized)|\[(Interface|Peer)\] has no|(PrivateKey|PublicKey|PresharedKey) is not valid|(Address|AllowedIPs) (".+" (is not a valid IP\/CIDR address|has a non-numeric prefix)|is empty)|That file is too large to be a WireGuard \.conf|DNS ".+" is not valid|MTU must be a number|Endpoint (must look like|host ".+" is not valid|port is (not a number|outside))|IPv6 endpoint must look like|The IPv6 address in Endpoint is not valid|PersistentKeepalive must be a number)/;
const WGCONF_DUPLICATE =
  /^This exact config (?:is already imported as|already belongs to) “([^”\n]{1,80})”\./;

export function plainErrorText(error: unknown): string {
  const raw = (typeof error === "string"
    ? error
    : error instanceof Error ? error.message : String(error ?? "")).trim();
  if (!raw) return t("somethingWrong");
  // Lockout delay is information the user must see ("wait 5s"),
  // not detail to flatten away with the rest of the sentence.
  const wrongDelay = raw.match(/wrong password[^0-9]*(\d+)\s*s\b/i);
  if (wrongDelay) {
    return t("wrongPasswordDelay", { seconds: wrongDelay[1] });
  }
  const waitDelay = raw.match(
    /too many wrong attempts[^0-9]*(\d+)\s*s\b/i);
  if (waitDelay) return t("lockWaitDelay", { seconds: waitDelay[1] });
  const wgDuplicate = raw.match(WGCONF_DUPLICATE);
  if (wgDuplicate) return t("errWgConfDuplicate", { name: wgDuplicate[1] });
  if (WGCONF_ERROR.test(raw)) {
    return current === "en" && raw.length <= 240 && !raw.includes("\n")
      ? raw
      : t("errWgConfInvalid");
  }
  // Strong patterns first: a shell template whose {error}/{name}
  // slot was filled with a raw server sentence ("Undo failed:
  // room is closed", "Gagal membuat link untuk X: no token
  // returned") must map to the plain sentence, never pass as
  // shell-made just because the wrapper matches.
  for (const [pattern, key] of ERROR_PATTERNS) {
    if (pattern.test(raw)) return t(key);
  }
  if (isShellString(raw)) return raw;
  // Already plain and already in the UI language: keep the
  // specific guidance, minus any technical tail.
  const plain = stripTechnicalTail(raw);
  if (isPlainSentence(plain)) return plain;
  for (const [pattern, key] of ERROR_PATTERNS_WEAK) {
    if (pattern.test(raw)) return t(key);
  }
  return t("somethingWrong");
}

/** Plain gate for backend snapshot messages, warnings and toast
 *  events. Those are not all errors — a finished download, a
 *  saved backup, a reconnect attempt — so known informational
 *  sentences map to their plain UI-language equivalent (keeping
 *  only a safe number or file name, never a path or raw detail),
 *  and everything else goes through plainErrorText(), so the
 *  same backend error reads identically in the route panel, the
 *  warnings list and a toast (which is what lets toast() dedupe
 *  against the panel message reliably). */
export function plainBackendText(text: unknown): string {
  const raw = String(text ?? "").trim();
  if (!raw) return "";
  let m: RegExpMatchArray | null;
  if (/^locked\. unlock muse deck to restore the route/i.test(raw)) {
    return t("msgLockedRoute");
  }
  if ((m = raw.match(
      /^reconnecting automatically \(attempt (\d+) of (\d+)\)/i))) {
    return t("msgReconnectingAttempt", { attempt: m[1], total: m[2] });
  }
  if ((m = raw.match(/automatic reconnect gave up after (\d+) attempts/i))) {
    return t("msgReconnectGaveUp", { total: m[1] });
  }
  if (/details were written to/i.test(raw)) return t("msgStartupDetails");
  if (/was corrupt and has been backed up|could not be read .*backed up/i
      .test(raw)) {
    return t("warnStoredDefaults");
  }
  if ((m = raw.match(/^downloaded to (.+)$/i))) {
    const name = m[1].split(/[\\/]/).pop()?.trim() ?? "";
    return name && name.length <= 80 && !name.includes(": ")
      ? t("toastDownloaded", { name })
      : t("toastDownloadedPlain");
  }
  if (/^your chosen download folder is unavailable/i.test(raw)) {
    return t("toastDownloadFolderFallback");
  }
  if (/^account added, but its page could not open/i.test(raw)) {
    return t("toastAccountAddedPageFailed");
  }
  if (/does not route all traffic/i.test(raw)) {
    return t("toastConfigNotFullTunnel");
  }
  if (/^import a wireguard \.conf profile first/i.test(raw)) {
    return t("toastImportProfileFirst");
  }
  if (/^reloading the account page/i.test(raw)) {
    return t("toastReloadingPage");
  }
  if (/^leak test opened/i.test(raw)) return t("toastLeakTestOpened");
  if ((m = raw.match(
      /^backup saved\. note: (\d+) stored item\(s\) could not be decrypted/i))) {
    return t("toastBackupSavedSkipped", { n: m[1] });
  }
  if (/^encrypted backup saved/i.test(raw)) return t("toastBackupSaved");
  if (/^backup imported/i.test(raw)) return t("toastBackupImported");
  if (/^download failed — partial file removed/i.test(raw)) {
    return t("errDownload");
  }
  return plainErrorText(raw);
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
