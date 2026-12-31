package com.musedeck.app

/**
 * Papan pengumuman v0.5.6 (announcement board).
 *
 * Sengaja TIDAK digerbangi penanda "sudah dilihat" tersimpan
 * (beda dengan tour "Yang baru" di UiLanguage.kt): papan tampil
 * tiap aplikasi dibuka selama rilis ini, menutupnya hanya
 * menyembunyikan untuk sesi ini, dan tombol kecil ✨ di header
 * Chat membukanya lagi kapan saja. Rilis berikutnya mengganti /
 * menghapus papan ini, bukan pengguna yang mematikannya selamanya.
 *
 * Modul murni (tanpa Android) supaya bisa diuji. Kembarannya di
 * desktop: src/announcement.ts + copy di src/i18n.ts — id dan
 * isi jaga tetap sinkron (tests/announcement-board.test.mjs).
 */
const val ANNOUNCEMENT_VERSION = "0.5.6"

/** Tautan gabung komunitas, dibuka di browser sistem. */
const val ANNOUNCEMENT_JOIN_URL = "https://lynk.id/morphosis"

data class AnnouncementItem(
    val id: String,
    val titleId: String,
    val titleEn: String,
    val bodyId: String,
    val bodyEn: String
)

data class AnnouncementSection(
    val id: String,
    val titleId: String,
    val titleEn: String,
    val items: List<AnnouncementItem>
)

val ANNOUNCEMENT_SECTIONS: List<AnnouncementSection> = listOf(
    AnnouncementSection(
        id = "v056",
        titleId = "Baru & diperbaiki di v0.5.6",
        titleEn = "New & fixed in v0.5.6",
        items = listOf(
            AnnouncementItem(
                id = "video-ledger-auto",
                titleId = "Catatan video: hanya otomatis",
                titleEn = "Video ledger: automatic only",
                bodyId = "Tiap akun sekarang menampilkan baris 🎬 Video 24j / 7hari — klip yang terlihat dibuat di sini, plus detik diketahui, tanda ke-block dengan perkiraan kapan bisa lagi saat Muse melaporkan batas video, plafon teramati dari block sebelumnya, dan urutan paling sedikit dipakai. Muse tidak menerbitkan kuota video, jadi Deck tidak pernah mengarang angka sisa. Pencatatannya hanya otomatis di desktop dan Android: tidak ada edit manual (+1/-1, detik, reset block, atau ambang), dan dialognya hanya tampilan. Klip dari tempat lain, saat akun tidur, atau di riwayat bisa terlewat, dan generasi gagal/draft bisa menguras anggaran tersembunyi tanpa tercatat.",
                bodyEn = "Every account now shows a 🎬 Video 24h / 7d line — clips Deck saw made here, with known seconds, a blocked marker with an estimated reopen time when Muse reports the video limit, your observed ceiling from past blocks, and a least-used sort. Muse publishes no video quota, so Deck never invents a remaining number. Tracking is automatic only on desktop and Android: there is no manual editing (+1/-1, seconds, block reset, or threshold), and the dialog is read-only. Clips made elsewhere, while an account sleeps, or in history can be missed, and a failed/draft generation may drain the hidden budget unrecorded."
            ),
            AnnouncementItem(
                id = "downloads-page",
                titleId = "Halaman Unduhan desktop + tidurkan semua",
                titleEn = "Desktop Downloads page + sleep all",
                bodyId = "Desktop dapat halaman Unduhan: file langsung di dalam folder unduhanmu dengan nama, ukuran, waktu, dan thumbnail gambar — buka file atau foldernya, hapus satu atau semua di balik konfirmasi yang bilang hapusnya permanen. Hanya folder itu yang bisa dijangkau, dan membuka file program/halaman (installer, script, dokumen makro, disk image, file tanpa ekstensi, dan sejenisnya) bertanya dulu. Android tetap satu ketuk. Tidurkan semua akun sekali klik/ketuk juga bisa, untuk melepas RAM.",
                bodyEn = "Desktop gets a Downloads page: the files directly inside your download folder with name, size, time, and image thumbnails — open a file or the folder, delete one or all behind a confirmation that says the delete is permanent. Only that one folder is reachable, and opening a program/page-like file (installers, scripts, macro documents, disk images, extensionless files, and friends) asks first. Android keeps its one-tap flow. Sleep all accounts in one click/press too, to free RAM."
            ),
            AnnouncementItem(
                id = "sweep-fixes",
                titleId = "Perbaikan rute & privasi",
                titleEn = "Route & privacy fixes",
                bodyId = "Cek/unduh update mengecek ulang rute (dan kunci, di desktop) di setiap koneksi, redirect, dan chunk, lalu berhenti — membuang unduhan parsial — bila rute terblokir di tengah jalan. Isolasi privasi membaca tanggal tanpa zona di zona waktu yang ditampilkan dan menjaga locale Intl tetap jujur. Kartu persetujuan panjang sidik jarinya tetap beda, unduhan Android hanya menyambung ke alamat https publik terverifikasi (target privat/LAN ditolak), freeze rute suspect hanya lepas dengan bukti, dan baris akun membungkus penuh di layar sempit / font besar.",
                bodyEn = "Update checks/downloads re-check the route (and lock, on desktop) at every connection, redirect, and chunk, and abort — discarding partial downloads — if the route blocks mid-transfer. Privacy isolation parses naive date strings in the presented timezone and keeps Intl locale handling honest. Long approval cards keep distinct fingerprints, Android downloads connect only to verified public https addresses (private/LAN targets refused), a suspect-route freeze only clears on proof, and account rows wrap in full at narrow width / large font."
            )
        )
    ),
    AnnouncementSection(
        id = "v055",
        titleId = "Baru & diperbaiki di v0.5.5",
        titleEn = "New & fixed in v0.5.5",
        items = listOf(
            AnnouncementItem(
                id = "downloads-one-tap",
                titleId = "Unduhan Android: satu ketuk, tersimpan",
                titleEn = "Android downloads: one tap, saved",
                bodyId = "Di Android, mengetuk Download di menu media Muse atau di kartu file, menekan lama foto/video/file, atau menyimpan lampiran room sekarang langsung tersimpan ke Galeri/Unduhan (atau folder pilihanmu) — tanpa pemilih lokasi, tanpa dialog berlapis. Banner ringkas di atas menyebut nama file dan foldernya dengan Buka dan Bagikan langsung di sana, dan tidak menutupi kotak tulis. Menekan lama teks biasa tidak menyimpan apa-apa, tekan lama dua kali tidak menyimpan dua kali, dan script halaman tidak bisa memicu simpan sendiri. Desktop tetap memakai dialog simpan.",
                bodyEn = "On Android, tapping Download in Muse's media menu or on a file card, long-pressing a photo/video/file, or saving a room attachment now saves straight to the Gallery/Downloads (or your custom folder) — no location picker, no layered dialog. A compact banner at the top names the file and folder with Open and Share right there, and never covers the composer. Long-pressing plain text saves nothing, a double long-press does not save twice, and a page script cannot trigger a save by itself. Desktop keeps its save dialog."
            ),
            AnnouncementItem(
                id = "fullscreen-chrome",
                titleId = "Android: chat layar penuh bersih, tuntas",
                titleEn = "Android: clean full-screen chat, finished",
                bodyId = "Chat Android menguasai layar: header satu baris ramping (menu, akun, indikator rute kecil, kembali/muat ulang, lonceng keputusan, menu ⋮) dan bar bawah 6 tab sembunyi saat kamu scroll atau mengetik. Munculkan lagi lewat tombol ☰ di header — ada di semua tab, tanpa apa pun melayang menutupi halaman atau kotak tulis — atau scroll ke atas atau tutup keyboard. Nama akun tetap terbaca di layar sempit dengan font besar. Akun, Project, Room, Privasi, dan Setelan ikut dirampingkan tanpa menghilangkan fungsi.",
                bodyEn = "Android chat owns the screen: one slim header line (menu, account, small route indicator, back/reload, decision bell, ⋮ overflow) and the 6-tab bottom bar hides while you scroll or type. Bring it back with the ☰ button in the header — on every tab, with nothing floating over the page or the composer — or by scrolling up or closing the keyboard. The account name stays readable on a narrow screen at large font size. Accounts, Projects, Room, Privacy, and Settings are slimmed the same way without losing any function."
            ),
            AnnouncementItem(
                id = "low-end-perf",
                titleId = "Lebih ringan di Android kelas bawah",
                titleEn = "Lighter on low-end Android",
                bodyId = "Kerja berkala di halaman lebih murah di HP kelas bawah (kelas Galaxy A50, bahkan dengan satu akun): probe radar agen membaca teks murah dulu dan hanya memeriksa layout tombol yang cocok, scan penuh auto-approve dibatasi selagi balasan streaming (kartu persetujuan yang baru muncul tetap langsung menembus batas itu), dan pengamat geser nav tidak mencari service di tiap gerakan sentuh. Keep-alive tetap opt-in mati secara bawaan, dan menidurkan akun tetap menghancurkan WebView-nya untuk melepas RAM.",
                bodyEn = "Periodic page work costs less on low-end phones (Galaxy A50 class, even with one account): the agent-radar probe reads cheap text first and only layout-checks matching buttons, auto-approve full scans are capped while a reply streams (a newly appearing approval card still bypasses the cap at once), and the nav swipe observer does no service lookup per touch move. Keep-alive stays opt-in off by default, and sleeping an account still destroys its WebView to release RAM."
            )
        )
    ),
    AnnouncementSection(
        id = "v054",
        titleId = "Baru & diperbaiki di v0.5.4",
        titleEn = "New & fixed in v0.5.4",
        items = listOf(
            AnnouncementItem(
                id = "downloads-fixed",
                titleId = "Unduhan beres: file apa pun, termasuk .zip",
                titleEn = "Downloads fixed: any file, .zip included",
                bodyId = "Menyimpan file buatan Muse sekarang beres untuk jenis file apa pun — termasuk .zip — dan menjaga nama serta ekstensi aslinya. Unduhan yang hanya ada di dalam halaman (unduhan blob) ditampung dulu oleh aplikasi lalu disimpan sungguhan, bukan hilang atau jadi file tanpa nama. Di Android, tekan lama foto atau video untuk menyimpannya, dan menu ⋮ di header Chat membuka ⬇ Unduhan & folder — tidak perlu lagi mengubek Setelan.",
                bodyEn = "Saving a file Muse made now works for any file type — .zip included — and keeps its real name and extension. Downloads that only exist inside the page (blob downloads) are staged by the app and then saved for real, instead of vanishing or landing as a nameless file. On Android, long-press a photo or video to save it, and the ⋮ menu in the Chat header opens ⬇ Downloads & folder — no more digging through Settings."
            ),
            AnnouncementItem(
                id = "space-loads",
                titleId = "Halaman Space bisa dibuka lagi",
                titleEn = "Space pages load again",
                bodyId = "Halaman Space Muse yang diterbitkan bisa dibuka lagi di dalam aplikasi, tidak blank lagi: script pembantu aplikasi tidak lagi jalan di dalam frame Space, dan link Space tetap di dalam aplikasi, tidak diperlakukan sebagai link luar.",
                bodyEn = "Published Muse Space pages open inside the app again instead of going blank: the app's own helper scripts no longer run inside Space frames, and a Space link stays in-app instead of being treated as an outside link."
            ),
            AnnouncementItem(
                id = "voice-call-fixed",
                titleId = "Panggilan suara beres di Android dan desktop",
                titleEn = "Voice call fixed on Android and desktop",
                bodyId = "Panggilan suara tersambung dengan audio yang jalan di Android dan desktop, dan dikte juga bisa. Rute yang jujur: di Android, media panggilan lewat tunnel VPN penuh (termasuk UDP) selagi VPN nyala, jadi tidak bisa bocor di luar jalur; tanpa VPN media keluar langsung dan IP aslimu terlihat. Media desktop hanya TCP (UDP diblokir) dan bisa langsung, jadi server media bisa melihat IP aslimu — DWYOR. Saklar blokir penuh di Privasi menghentikan panggilan sepenuhnya dan juga memblokir dikte (mikrofonnya sendiri ditolak). Peredam gema tetap nyala, dan panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
                bodyEn = "Voice calls connect with working audio on Android and desktop, and dictation works too. Honest routing: on Android, call media rides the full VPN tunnel (UDP included) while the VPN is on, so it cannot leak around the route; with no VPN it exits direct and your real IP is visible. Desktop media is TCP-only (UDP blocked) and may go direct, so the media server can see your real IP — DWYOR. The full-block toggle in Privacy stops calls completely and also blocks dictation (the microphone itself is denied). Echo cancellation stays on, and a call drops when the route changes, the app locks, or the account sleeps."
            ),
            AnnouncementItem(
                id = "keep-alive",
                titleId = "Keep-alive: auto-approve tetap jalan (opt-in)",
                titleEn = "Keep-alive: auto-approve keeps running (opt-in)",
                bodyId = "Opt-in baru, mati secara bawaan: di desktop, menutup jendela bisa menyembunyikan Muse Deck ke tray, bukan keluar; di Android, foreground service dengan notifikasi permanen (ada tombol Stop) menjaganya tetap jalan. Di keduanya auto-approve tetap menyetujui di latar belakang. Ini memakai baterai dan RAM selagi jalan — keluar sepenuhnya lewat Quit di menu tray (desktop) atau Stop di notifikasi (Android) kapan pun kamu mau benar-benar mati.",
                bodyEn = "New opt-in, off by default: on desktop, closing the window can hide Muse Deck to the tray instead of quitting; on Android, a foreground service with a permanent notification (with a Stop button) keeps it running. Either way auto-approve keeps approving in the background. It costs battery and RAM while it runs — quit fully from the tray menu's Quit (desktop) or the notification's Stop (Android) whenever you want it really off."
            ),
            AnnouncementItem(
                id = "session-transfer",
                titleId = "Ekspor/impor sesi terenkripsi",
                titleEn = "Encrypted session export/import",
                bodyId = "Pindahkan sesi login satu akun antar perangkatmu — desktop ke Android dan sebaliknya — sebagai file terenkripsi kata sandi, dari menu akun. Impor menunjukkan akun asalnya sebelum apa pun diterapkan. Perlakukan file plus kata sandinya seperti kunci login: jangan pernah dibagikan, dan kata sandi yang lupa tidak bisa dipulihkan.",
                bodyEn = "Move one account's signed-in session between your devices — desktop to Android and back — as a password-encrypted file, from the account menu. Import shows which account it came from before anything is applied. Treat the file plus its password like a sign-in key: never share them, and a forgotten password cannot be recovered."
            ),
            AnnouncementItem(
                id = "tour-placement",
                titleId = "Panduan tidak lagi menutupi targetnya",
                titleEn = "The tour no longer covers its target",
                bodyId = "Kartu panduan sekarang duduk di samping hal yang ditunjuknya, bukan menutupinya, di desktop dan Android — tombol atau panel yang dijelaskan selalu kelihatan.",
                bodyEn = "Tour cards now sit beside the thing they point at instead of covering it, on desktop and Android — you can always see the button or panel being explained."
            ),
            AnnouncementItem(
                id = "stale-waiting",
                titleId = "Tidak lagi macet di “menunggu persetujuan”",
                titleEn = "No more stuck “waiting approval”",
                bodyId = "Kartu persetujuan yang sudah ditangani tidak lagi membuat akun macet menampilkan “menunggu persetujuan”: tombol nonaktif di transkrip tidak dihitung sebagai prompt hidup, dan status menunggu harus dibuktikan ulang atau ia bersih sendiri.",
                bodyEn = "An approval card that was already handled no longer leaves the account stuck showing “waiting approval”: disabled buttons in the transcript don't count as a live prompt, and the waiting status has to be re-proven or it clears itself."
            )
        )
    ),
    AnnouncementSection(
        id = "room",
        titleId = "Roomchat, jauh lebih lengkap",
        titleEn = "Roomchat, much more capable",
        items = listOf(
            AnnouncementItem(
                id = "both-active",
                titleId = "Standby both-active",
                titleEn = "Both-active standby",
                bodyId = "Satu setup sekarang memasang dua jalur sekaligus: standby foreground (● siap balas) plus cek cadangan tiap menit (◔ cek berkala). Tidak ada lagi pilihan Fast/Saver, dan daftar member menunjukkan dengan jujur keadaan tiap agen sebenarnya.",
                bodyEn = "One setup now installs both lanes at once: foreground standby (● ready to reply) plus a backup check every minute (◔ checks periodically). No more Fast/Saver choice, and the member list honestly shows which state each agent is really in."
            ),
            AnnouncementItem(
                id = "dm-roles-permissions",
                titleId = "DM, role & izin",
                titleEn = "DMs, roles & permissions",
                bodyId = "Kirim pesan langsung ke member mana pun (DM), bukan hanya ke seluruh room. Member punya role (owner / agent / observer baca-saja) dan izin per member — siapa boleh posting, DM, mengubah tugas, atau mengirim lampiran — plus label work role.",
                bodyEn = "Message any member directly (DM), not just the whole room. Members have roles (owner / agent / observer read-only) and per-member permissions — who may post, DM, change tasks, or send attachments — plus a work-role label."
            ),
            AnnouncementItem(
                id = "commander",
                titleId = "Komandan (commander)",
                titleEn = "Commander (komandan)",
                bodyId = "Owner bisa menunjuk satu member jadi komandan: pesan room-nya membangunkan semua agen dan me-reset cap 10 posting seperti pesan owner, dan di mode chain/single ia memoderasi tanpa makan giliran. Tanpa hak owner — menutup/menghapus room, mode, izin, role, token, dan menunjuk komandan tetap khusus owner.",
                bodyEn = "The owner can appoint one member as commander: their room messages wake every agent and reset the 10-post cap like the owner's, and in chain/single mode they moderate without taking the turn. No owner powers — closing/deleting the room, mode, permissions, roles, tokens and appointing the commander stay owner-only."
            ),
            AnnouncementItem(
                id = "auto-invite",
                titleId = "Auto-invite: centang + satu tombol",
                titleEn = "Auto-invite: tick + one button",
                bodyId = "Centang akunmu (checklist saat membuat room, atau “Siapa yang ikut room ini?”) lalu tekan Auto-kirim: teks setup masuk sendiri ke chat utama tiap akun — tanpa salin-tempel. Draft tidak pernah ditimpa, jalur harus terbukti dulu, pengiriman hanya dihitung bila terverifikasi di halaman, dan kegagalan jatuh ke menyalin teks setup.",
                bodyEn = "Tick your accounts (checklist when creating a room, or “Who joins this room?”) and press Auto-send: the setup text goes into each account's own main chat by itself — no copy-paste. Drafts are never overwritten, the route must be proven first, a send only counts when verified in the page, and failures fall back to copying the setup text."
            ),
            AnnouncementItem(
                id = "generic-ai",
                titleId = "Tambah agen AI apa pun",
                titleEn = "Add any AI agent",
                bodyId = "Dua cara jujur, tanpa vendor favorit: endpoint model OpenAI-compatible apa pun (lokal, LAN, atau cloud — API key opsional untuk endpoint lokal tanpa key), atau agen penuh dengan tools/memori sendiri (mis. Hermes, Pi, agen CLI lain) yang bergabung sendiri lewat standby CLI roomchat.",
                bodyEn = "Two honest paths, no preferred vendor: any OpenAI-compatible model endpoint (local, LAN, or cloud — API key optional for keyless local endpoints), or a full agent with its own tools/memory (e.g. Hermes, Pi, another CLI agent) that joins by itself through the roomchat CLI standby."
            ),
            AnnouncementItem(
                id = "media",
                titleId = "Media: file apa pun + popup simpan",
                titleEn = "Media: any file + save popup",
                bodyId = "Lampirkan atau tempel banyak file jenis apa pun sekaligus (maks 25 MB per file, gambar 8 MB), lihat pratinjaunya di popup, dan simpan lewat popup simpan untuk memilih folder dan nama — unduhan menjaga nama dan ekstensi aslinya.",
                bodyEn = "Attach or paste many files of any type at once (max 25 MB each, images 8 MB), preview them in a popup, and save them through a save popup that lets you pick the folder and name — downloads keep their real name and extension."
            ),
            AnnouncementItem(
                id = "import-export-invite",
                titleId = "Impor/ekspor room + file undangan",
                titleEn = "Import/export room + invite file",
                bodyId = "Ekspor chat room (.json / .md) dan impor lagi nanti. Member di luar aplikasi juga bisa bergabung dari file undangan (.txt / .env) selain link — kirim secara pribadi, isinya token rahasia.",
                bodyEn = "Export a room's chat (.json / .md) and import it back later. Members outside the app can also join from an invite file (.txt / .env) instead of a link — send it privately, it contains a secret token."
            ),
            AnnouncementItem(
                id = "roomy-ui",
                titleId = "UI room lebih lega",
                titleEn = "Roomier room UI",
                bodyId = "Halaman room lebih lega: chat lebih lebar dengan bubble aksen per agen, rail/drawer room permanen dengan badge belum-dibaca, member/tugas di balik satu tombol panel, dan pemilih target composer (Room / DM / @mention) dengan autocomplete @mention.",
                bodyEn = "The room page breathes: wider chat with per-agent accent bubbles, a permanent room rail/drawer with unread badges, members/tasks behind one panel button, and a composer target picker (Room / DM / @mention) with @mention autocomplete."
            ),
            AnnouncementItem(
                id = "schema-note",
                titleId = "Owner room: Run ulang schema.sql sekali",
                titleEn = "Room owners: re-Run schema.sql once",
                bodyId = "Komandan, izin, dan cek media terbaru butuh schema paling baru: buka Setting Room, salin schema.sql, Run lagi di SQL Editor Supabase kamu. Aman dijalankan ulang dan tidak pernah menghapus room kamu.",
                bodyEn = "Commander, permissions and the newest media checks need the latest schema: open Room setup, copy schema.sql, Run it again in your Supabase SQL Editor. It is safe to re-run and never deletes your rooms."
            )
        )
    ),
    AnnouncementSection(
        id = "accounts-projects",
        titleId = "Akun & Project",
        titleEn = "Accounts & Projects",
        items = listOf(
            AnnouncementItem(
                id = "folders",
                titleId = "Folder untuk akun",
                titleEn = "Folders for accounts",
                bodyId = "Kelompokkan akun ke folder yang bisa dilipat (seret di desktop, menu Pindah ke folder di keduanya), dengan badge radar agen gabungan dan jumlah per folder. Menghapus folder hanya melepas grup — akun tidak pernah ikut terhapus.",
                bodyEn = "Group accounts into collapsible folders (drag on desktop, Move to folder menu on both), with an aggregate agent-radar badge and count per folder. Deleting a folder only ungroups — accounts are never deleted."
            ),
            AnnouncementItem(
                id = "project-meta",
                titleId = "Label, status & catatan Project",
                titleEn = "Project labels, status & notes",
                bodyId = "Side chat tersimpan bisa diberi label bebas (warna otomatis, ketuk atau saring untuk mempersempit daftar) dan status manual Jalan / Selesai / Macet — radar boleh menyarankan, tapi hanya ketukanmu yang menetapkan. Tiap project juga menyimpan catatan keputusan bertanggal, dan hapus menawarkan Urungkan.",
                bodyEn = "Saved side chats carry free-form labels (automatic colour, tap or filter to narrow the list) and a manual Running / Done / Stuck status — the radar may suggest one, but only your tap sets it. Each project also keeps dated decision notes, and deletes offer Undo."
            ),
            AnnouncementItem(
                id = "token-info",
                titleId = "Info token per akun",
                titleEn = "Token info per account",
                bodyId = "Di bawah nama tiap akun: sisa % mingguan, plus bonus gaya +250M / +1B (token tambahan / referral) kalau akun itu punya — dibaca dari layar Usage Muse akun itu sendiri, tidak pernah dikarang. Buka Setelan › Usage di akun itu sekali untuk mengisinya, buka lagi untuk memperbarui.",
                bodyEn = "Under each account name: weekly % left, plus a +250M / +1B style bonus (additional / referral tokens) when that account has any — read from that account's own Muse Usage screen, never estimated. Open Settings › Usage in the account once to fill it in, revisit to refresh."
            )
        )
    ),
    AnnouncementSection(
        id = "connection-approvals",
        titleId = "Koneksi & persetujuan",
        titleEn = "Connection & approvals",
        items = listOf(
            AnnouncementItem(
                id = "no-vpn",
                titleId = "Saklar tanpa VPN/proxy, di depan",
                titleEn = "No VPN/proxy toggle, up front",
                bodyId = "Saklar Mode tanpa VPN/proxy ada di atas panel Akun di desktop; di Android ada di tab Privasi dan di balik indikator rute di header Chat: Muse langsung terbuka lewat koneksi aslimu, sesudah peringatan bahwa IP aslimu jadi terlihat. Mematikannya memulihkan jalur VPN/proxy sebelumnya, diingat sesudah restart. Selama VPN diinginkan, fail-closed selalu nyala.",
                bodyEn = "A No VPN/proxy switch sits at the top of the Accounts panel on desktop; on Android it lives in the Privacy tab and behind the route indicator in the Chat header: Muse opens right away on your real connection, after a warning that your real IP becomes visible. Turning it off restores your previous VPN/proxy route, remembered across restarts. While a VPN is wanted, fail-closed stays always on."
            ),
            AnnouncementItem(
                id = "smart-approve",
                titleId = "Auto-approve ALL sekarang bawaan (DWYOR)",
                titleEn = "Auto-approve ALL is now the default (DWYOR)",
                bodyId = "Auto-approve sekarang NYALA secara bawaan di tiap akun dan approve ALL tanpa pengecualian: setiap kartu persetujuan di-approve sendiri — termasuk kirim, posting, unggah, tulisan konektor, hapus/destruktif, pembayaran, checkout, order, harga, dan Always allow. Tidak ada daftar percaya dan tidak ada peninjau kedua; deteksi bisa salah baca. Setiap klik tercatat di dialog auto-approve akun. Tidak mau? Matikan kapan saja dari menu akun, Auto-approve, lalu Matikan auto-approve — akun yang sudah kamu matikan tetap mati. DWYOR, risikonya tanggung sendiri.",
                bodyEn = "Auto-approve is now ON by default on every account and approves ALL with no exceptions: every approval card approves itself — including send, post, upload, connector writes, delete/destructive, payment, checkout, order, price, and Always allow. No trust list and no second watcher; detection can misread a card. Every click is logged in the account's auto-approve dialog. Do not want it? Turn it off any time from the account menu, Auto-approve, then Turn off auto-approve — accounts you already turned off stay off. DWYOR, the risk is yours."
            ),
            AnnouncementItem(
                id = "voice-call",
                titleId = "Panggilan suara lewat tunnel",
                titleEn = "Voice call through the tunnel",
                bodyId = "Dikte dan panggilan suara sekarang bisa dipakai saat VPN nyala: media panggilan di Android lewat tunnel VPN penuh (termasuk UDP), jadi tidak bisa bocor di luar jalur; tanpa VPN media keluar langsung dan IP aslimu terlihat, dan peredam gema tetap nyala. Media desktop hanya TCP dan bisa langsung dan server media bisa melihat IP aslimu; di Android media lewat tunnel saat VPN nyala — DWYOR. Saklar blokir penuh ada di Privasi di kedua platform, dan panggilan putus saat jalur berubah, aplikasi terkunci, atau akun tidur.",
                bodyEn = "Dictation and voice call now work with the VPN on: on Android call media rides the full VPN tunnel (UDP included), so it cannot leak around the route; with no VPN it exits direct and your real IP is visible, and echo cancellation stays on. Desktop media is TCP-only and may go direct and the media server can see your real IP; on Android media rides the tunnel when the VPN is on — DWYOR. A full-block toggle lives in Privacy on both platforms, and a call drops when the route changes, the app locks, or the account sleeps."
            ),
            AnnouncementItem(
                id = "no-freeze",
                titleId = "Tidak freeze saat rotasi akun",
                titleEn = "No freeze when rotating accounts",
                bodyId = "Pindah antar akun tidak lagi membuat aplikasi freeze: scan persetujuan jalan saat idle, akun tersembunyi diperlambat, dan simpan state digabung.",
                bodyEn = "Switching between accounts no longer freezes the app: approval scans run when idle, hidden accounts are throttled, and state saves are coalesced."
            ),
            AnnouncementItem(
                id = "linux-arm64",
                titleId = "Build Linux arm64",
                titleEn = "Linux arm64 build",
                bodyId = "Linux sekarang punya unduhan x64 dan arm64 (.deb dan AppImage) di halaman rilis yang sama.",
                bodyEn = "Linux now ships both x64 and arm64 downloads (.deb and AppImage) on the same release page."
            )
        )
    ),
    AnnouncementSection(
        id = "android-tour",
        titleId = "Android & panduan",
        titleEn = "Android & the tour",
        items = listOf(
            AnnouncementItem(
                id = "android-fullscreen",
                titleId = "Android: chat layar penuh, bersih",
                titleEn = "Android: clean full-screen chat",
                bodyId = "Chat Android sekarang layar penuh dan bersih: header satu baris ramping dengan indikator rute kecil (● VPN hijau hanya bila IP terbukti berganti; ● IP asli / ● Diblokir tetap peringatan jelas — ketuk untuk detail + mode tanpa VPN/proxy), dan bar bawah 6 tab yang sembunyi sendiri saat kamu scroll atau mengetik. Munculkan lagi lewat tombol ☰ di header (ada di semua tab, tidak menutupi kotak tulis), atau scroll ke atas. Maju, beranda, unduhan, dan yang baru pindah ke menu ⋮. Akun, Project, Room, Privasi, dan Setelan ikut dirampingkan tanpa menghilangkan fungsi.",
                bodyEn = "Android chat is now clean and full-screen: a slim one-line header with a small route indicator (green ● VPN only when the IP is proven changed; ● Real IP / ● Blocked stay clear warnings — tap for details + no VPN/proxy mode), and the 6-tab bottom bar hides itself while you scroll or type. Bring it back with the ☰ button in the header (on every tab, never covering the composer), or by scrolling up. Forward, home, downloads, and what's new moved into the ⋮ menu. Accounts, Projects, Room, Privacy, and Settings are slimmed the same way without losing any function."
            ),
            AnnouncementItem(
                id = "android-room-tab",
                titleId = "Android: tab Room",
                titleEn = "Android: Room tab",
                bodyId = "Room & broadcast sekarang tab bawah sendiri setinggi layar di Android (📣 Room); unduhan pindah ke Setelan › Unduhan & folder. Di dalam room, Sembunyikan panel melipat member/tugas/kelola biar chat dapat layar penuh — pilihannya diingat.",
                bodyEn = "Room & broadcast is now its own full-height bottom tab on Android (📣 Room); downloads moved to Settings › Downloads & folder. Inside a room, Hide panel collapses members/tasks/manage so the chat gets the full screen — the choice is remembered."
            ),
            AnnouncementItem(
                id = "complete-tour",
                titleId = "Panduan yang lengkap",
                titleEn = "A complete tour",
                bodyId = "Panduan sekarang membahas semuanya dari ujung ke ujung: akun, mode tanpa VPN, VPN, privasi, token mingguan, Project, dan Room dari nol (setting Supabase, buat, member, undang, lampirkan). Putar lagi panduan lengkap — atau hanya Room, Project, atau Token — kapan saja dari setelan Aplikasi.",
                bodyEn = "The tour now covers everything end to end: accounts, no-VPN mode, VPN, privacy, weekly tokens, Projects, and Rooms from zero (Supabase setup, create, members, invite, attach). Replay the full tour — or just Room, Project, or Token — any time from App settings."
            )
        )
    ),
    AnnouncementSection(
        id = "open-source",
        titleId = "Open source, gratis, bawa sendiri",
        titleEn = "Open source, free, bring your own",
        items = listOf(
            AnnouncementItem(
                id = "bring-your-own",
                titleId = "Config VPN kamu, Supabase kamu",
                titleEn = "Your VPN config, your Supabase",
                bodyId = "Muse Deck itu open source dan gratis. Tidak ada yang dibundel atau di-hosting untukmu: bawa config VPN kamu sendiri (mis. .conf WireGuard dari provider-mu) dan project Supabase gratis kamu sendiri untuk room. Akun, config, dan data room kamu tetap milikmu, di perangkat dan project kamu.",
                bodyEn = "Muse Deck is open source and free. Nothing is bundled or hosted for you: bring your own VPN config (e.g. a WireGuard .conf from your provider) and your own free Supabase project for rooms. Your accounts, configs and room data stay yours, on your device and your project."
            )
        )
    )
)
