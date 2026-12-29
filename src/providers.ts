/**
 * VPN provider guides. Every "wireguard" entry below was verified against
 * the provider's official help pages (December 2026): the provider lets a
 * user download a manual WireGuard `.conf` for third-party clients.
 * The WireGuard config format itself is a standard — one [Interface] and
 * one [Peer] section — so a single importer serves all of them.
 */

export type ProviderStatus = "wireguard" | "openvpn-only" | "unverified";

export interface Provider {
  id: string;
  name: string;
  /** Indonesian display name when `name` is not a brand. */
  nameId?: string;
  status: ProviderStatus;
  /** Official guide URL (verified, never guessed). */
  guideUrl: string | null;
  steps: string[];
  note?: string;
  /** Indonesian translation of `steps` (same order/length). */
  stepsId?: string[];
  /** Indonesian translation of `note`. */
  noteId?: string;
}

export const PROVIDERS: Provider[] = [
  {
    id: "windscribe",
    name: "Windscribe",
    status: "wireguard",
    guideUrl: "https://windscribe.com/knowledge-base/articles/where-do-i-access-my-wireguard-configs",
    steps: [
      "Log in at windscribe.com and open My Account → Config Generator.",
      "Open the WireGuard tab and pick a location.",
      "Choose a port — 443 is the recommended default if you are unsure.",
      "Keep “Generate new keypair”, then press Download Config.",
      "Import the downloaded .conf file here.",
    ],
    note: "Config generation requires a paid Windscribe plan (Pro, or Build-a-Plan with that location).",
    stepsId: [
      "Masuk (log in) di windscribe.com, lalu buka My Account → Config Generator.",
      "Buka tab WireGuard, lalu pilih lokasi server yang kamu mau.",
      "Pilih port — kalau ragu, pakai 443 saja, itu pilihan yang disarankan.",
      "Biarkan pilihan “Generate new keypair” apa adanya, lalu klik Download Config.",
      "Di aplikasi ini, impor (masukkan) file .conf yang barusan terunduh.",
    ],
    noteId: "Membuat config ini butuh paket berbayar Windscribe (Pro, atau Build-a-Plan yang mencakup lokasi tersebut).",
  },
  {
    id: "surfshark",
    name: "Surfshark",
    status: "wireguard",
    guideUrl: "https://support.surfshark.com/hc/en-us/articles/12672238950290-How-to-set-up-WireGuard-on-FRITZ-Box",
    steps: [
      "Log in to your Surfshark account and open VPN → Manual setup.",
      "Choose WireGuard, then “I don't have a key pair”.",
      "Name the key pair and generate it; save both keys somewhere safe.",
      "Open the Locations tab and download the .conf for your server.",
      "Import the downloaded .conf file here.",
    ],
    note: "Requires an active Surfshark subscription.",
    stepsId: [
      "Masuk ke akun Surfshark kamu, lalu buka VPN → Manual setup.",
      "Pilih WireGuard, lalu klik “I don't have a key pair”.",
      "Beri nama key pair-nya, buat (generate), lalu simpan kedua kuncinya di tempat yang aman.",
      "Buka tab Locations, lalu unduh file .conf untuk server yang kamu mau.",
      "Di aplikasi ini, impor file .conf yang barusan terunduh.",
    ],
    noteId: "Butuh langganan Surfshark yang masih aktif.",
  },
  {
    id: "nordvpn",
    name: "NordVPN",
    status: "wireguard",
    guideUrl: "https://support.nordvpn.com/hc/en-us/articles/19617516982929-How-to-find-various-server-configuration-files-for-NordVPN",
    steps: [
      "Log in to your Nord Account and open NordVPN.",
      "Scroll to Advanced Settings → Set up NordVPN manually.",
      "Pick a server (NordVPN recommends one with the Verified badge).",
      "Click Get setup configuration, choose WireGuard, then Download config.",
      "Import the downloaded .conf file here.",
    ],
    note: "Requires an active NordVPN subscription. Manual WireGuard is separate from NordLynx in Nord's own apps.",
    stepsId: [
      "Masuk ke Nord Account kamu, lalu buka NordVPN.",
      "Gulir ke bawah ke Advanced Settings → Set up NordVPN manually.",
      "Pilih server (NordVPN menyarankan yang ada tanda Verified).",
      "Klik Get setup configuration, pilih WireGuard, lalu klik Download config.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
    noteId: "Butuh langganan NordVPN yang masih aktif. WireGuard manual ini berbeda dari NordLynx di aplikasi Nord sendiri.",
  },
  {
    id: "mullvad",
    name: "Mullvad",
    status: "wireguard",
    guideUrl: "https://mullvad.net/en/help/faq",
    steps: [
      "Log in at mullvad.net with your account number.",
      "Open the WireGuard configuration generator in your account.",
      "Download the configuration file for your chosen server.",
      "Import the downloaded .conf file here.",
    ],
    note: "One Mullvad account covers up to 5 devices; each imported config counts as a device.",
    stepsId: [
      "Masuk di mullvad.net pakai nomor akun kamu.",
      "Buka pembuat konfigurasi WireGuard (WireGuard configuration generator) di akun kamu.",
      "Unduh file konfigurasi untuk server yang kamu pilih.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
    noteId: "Satu akun Mullvad bisa untuk maksimal 5 perangkat; setiap config yang diimpor dihitung sebagai satu perangkat.",
  },
  {
    id: "proton",
    name: "Proton VPN",
    status: "wireguard",
    guideUrl: "https://protonvpn.com/support/wireguard-configurations",
    steps: [
      "Sign in at account.protonvpn.com and open Downloads → WireGuard configuration.",
      "Name the config, choose a platform and a server, then click Create.",
      "Click Download to save the .conf file.",
      "Import the downloaded .conf file here — keep the country in the profile name (e.g. “NL-FREE”) so Privacy isolation can follow it.",
    ],
    note: "Free works (verified against Proton's support pages, Dec 2026): free accounts can download WireGuard .conf files, with servers in 10 countries (NL, JP, RO, PL, NO, CH, SG, MX, CA, US) and 1 device connected at a time — disconnect the Proton app first. On Free the only VPN option offered is VPN Accelerator; NetShield, Moderate NAT, Secure Core and port forwarding need a paid plan. Proton does not document an expiry for these configs; if one stops working, download a fresh one.",
    stepsId: [
      "Masuk di account.protonvpn.com, lalu buka Downloads → WireGuard configuration.",
      "Beri nama config-nya, pilih platform dan server, lalu klik Create.",
      "Klik Download untuk menyimpan file .conf-nya.",
      "Impor file .conf itu ke aplikasi ini — biarkan kode negaranya tetap ada di nama profil (misalnya “NL-FREE”) supaya isolasi privasi bisa mengikutinya.",
    ],
    noteId: "Paket gratis bisa dipakai (sudah dicek di halaman bantuan Proton, Des 2026): akun gratis bisa mengunduh file .conf WireGuard, dengan server di 10 negara (NL, JP, RO, PL, NO, CH, SG, MX, CA, US) dan 1 perangkat terhubung dalam satu waktu — putuskan dulu koneksi aplikasi Proton-nya. Di paket gratis, satu-satunya opsi VPN yang ditawarkan adalah VPN Accelerator; NetShield, Moderate NAT, Secure Core, dan port forwarding butuh paket berbayar. Proton tidak menyebutkan masa berlaku config ini; kalau suatu saat tidak bisa dipakai, unduh saja yang baru.",
  },
  {
    id: "ivpn",
    name: "IVPN",
    status: "wireguard",
    guideUrl: "https://www.ivpn.net/setup/windows-10-wireguard",
    steps: [
      "Open the WireGuard config generator in the IVPN Client Area.",
      "Generate a key (or add your own), pick a server, port, and protocol.",
      "Download the zip archive and extract the .conf file.",
      "Import the extracted .conf file here.",
    ],
    note: "The generator is available for accounts created after November 2020; older accounts need to contact IVPN support.",
    stepsId: [
      "Buka pembuat config WireGuard di Client Area IVPN.",
      "Buat kunci (key) — atau tambahkan kuncimu sendiri — lalu pilih server, port, dan protokolnya.",
      "Unduh arsip zip-nya, lalu ekstrak (keluarkan) file .conf di dalamnya.",
      "Impor file .conf hasil ekstrak itu ke aplikasi ini.",
    ],
    noteId: "Pembuat config ini tersedia untuk akun yang dibuat setelah November 2020; akun yang lebih lama perlu menghubungi dukungan (support) IVPN.",
  },
  {
    id: "airvpn",
    name: "AirVPN",
    status: "wireguard",
    guideUrl: "https://airvpn.org/ios/wireguard/appstore/",
    steps: [
      "Log in at airvpn.org and enter the Config Generator.",
      "Choose WireGuard and your preferred server, then click Generate.",
      "Download and extract the files; keep the .conf file.",
      "Import the .conf file here.",
    ],
    note: "After renewing keys in your AirVPN account, download fresh .conf files.",
    stepsId: [
      "Masuk di airvpn.org, lalu masuk ke Config Generator.",
      "Pilih WireGuard dan server yang kamu mau, lalu klik Generate.",
      "Unduh dan ekstrak file-nya; simpan file .conf-nya.",
      "Impor file .conf itu ke aplikasi ini.",
    ],
    noteId: "Setelah memperbarui (renew) kunci di akun AirVPN kamu, unduh file .conf yang baru.",
  },
  {
    id: "hideme",
    name: "hide.me",
    status: "wireguard",
    guideUrl: "https://hide.me/en/help/fritzbox-wireguard-vpn-client-hide-me/",
    steps: [
      "Log in to the hide.me Member Area and open the WireGuard section.",
      "Click Generate keys and choose a server location.",
      "Click Download WireGuard config file.",
      "Import the downloaded .conf file here.",
    ],
    stepsId: [
      "Masuk ke Member Area hide.me, lalu buka bagian WireGuard.",
      "Klik Generate keys, lalu pilih lokasi servernya.",
      "Klik Download WireGuard config file.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
  },
  {
    id: "ipvanish",
    name: "IPVanish",
    status: "wireguard",
    guideUrl: "https://support.ipvanish.com/hc/en-us/articles/32069446435099-WireGuard-Linux-command-line-setup",
    steps: [
      "Log in to your IPVanish account.",
      "Open the WireGuard tab and choose a location.",
      "Click Generate — the configuration file downloads.",
      "Import the downloaded .conf file here.",
    ],
    stepsId: [
      "Masuk ke akun IPVanish kamu.",
      "Buka tab WireGuard, lalu pilih lokasinya.",
      "Klik Generate — file konfigurasinya akan terunduh.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
  },
  {
    id: "privado",
    name: "PrivadoVPN",
    status: "wireguard",
    guideUrl: "https://support.prvd.me/kb/article/1130-how-to-generate-a-wireguard-or-openvpn-configuration-file-for-manual-setups/",
    steps: [
      "Log in to the PrivadoVPN admin area and open the Dashboard.",
      "Scroll to Manual Configuration and select WireGuard.",
      "Pick a server and click Download configuration.",
      "Import the downloaded .conf file here.",
    ],
    note: "Premium only. Downloading more than 10 configs deactivates older ones.",
    stepsId: [
      "Masuk ke area admin PrivadoVPN, lalu buka Dashboard.",
      "Gulir ke Manual Configuration, lalu pilih WireGuard.",
      "Pilih server, lalu klik Download configuration.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
    noteId: "Hanya untuk Premium. Mengunduh lebih dari 10 config akan menonaktifkan config yang lama.",
  },
  {
    id: "purevpn",
    name: "PureVPN",
    status: "wireguard",
    guideUrl: "https://support.purevpn.com/mac-manual-/how-to-setup-wireguard-on-mac",
    steps: [
      "Log in to the PureVPN Member Area and open Manual Configuration.",
      "Select a country/city and click Download.",
      "Choose the device you are configuring and save the configuration file.",
      "Import it here and connect within 30 minutes.",
    ],
    note: "PureVPN configs expire if not activated within 30 minutes of download — re-download a fresh one if needed.",
    stepsId: [
      "Masuk ke Member Area PureVPN, lalu buka Manual Configuration.",
      "Pilih negara/kota, lalu klik Download.",
      "Pilih perangkat yang sedang kamu atur, lalu simpan file konfigurasinya.",
      "Impor file itu ke aplikasi ini dan hubungkan dalam waktu 30 menit.",
    ],
    noteId: "Config PureVPN kedaluwarsa kalau tidak diaktifkan dalam 30 menit setelah diunduh — unduh lagi yang baru kalau perlu.",
  },
  {
    id: "vpnunlimited",
    name: "VPN Unlimited",
    status: "wireguard",
    guideUrl: "https://home.kpsl.co/help/manuals/wireguard/mac",
    steps: [
      "Log in to the KeepSolid User Office and open VPN Unlimited → Manage.",
      "In Manual Configurations, pick or create a device.",
      "Select a server and choose WireGuard as the protocol.",
      "Click Generate — the config file downloads automatically.",
      "Import the downloaded .conf file here.",
    ],
    note: "Each manual configuration occupies one device slot.",
    stepsId: [
      "Masuk ke User Office KeepSolid, lalu buka VPN Unlimited → Manage.",
      "Di Manual Configurations, pilih perangkat yang ada atau buat yang baru.",
      "Pilih server, lalu pilih WireGuard sebagai protokolnya.",
      "Klik Generate — file config-nya akan terunduh otomatis.",
      "Impor file .conf yang terunduh ke aplikasi ini.",
    ],
    noteId: "Setiap konfigurasi manual memakai satu slot perangkat.",
  },
  {
    id: "generic",
    name: "Any other WireGuard .conf",
    nameId: "File .conf WireGuard lain",
    status: "wireguard",
    guideUrl: null,
    steps: [
      "Download a WireGuard .conf from your provider's manual-setup page.",
      "It should contain one [Interface] and one [Peer] section.",
      "Import the file here.",
    ],
    note: "The .conf contains your private key. Never share it or commit it to a repository.",
    stepsId: [
      "Unduh file .conf WireGuard dari halaman manual-setup provider kamu.",
      "Isinya harus ada satu bagian [Interface] dan satu bagian [Peer].",
      "Impor file itu ke aplikasi ini.",
    ],
    noteId: "File .conf ini berisi kunci pribadi (private key) kamu. Jangan pernah membagikannya atau memasukkannya ke repository.",
  },
  {
    id: "expressvpn",
    name: "ExpressVPN",
    status: "openvpn-only",
    guideUrl: "https://www.expressvpn.com/support/vpn-setup/manual-config-for-windows-with-openvpn/",
    steps: [],
    note: "ExpressVPN does not offer manual WireGuard configs — manual setup is OpenVPN (.ovpn) only, and WireGuard exists only inside its own apps. Muse Deck cannot import .ovpn yet (OpenVPN engine is on the roadmap). Workaround: run the ExpressVPN app with split tunneling set to route only Muse Deck, and leave Muse Deck on Direct.",
    stepsId: [],
    noteId: "ExpressVPN tidak menyediakan config WireGuard manual — setup manualnya hanya OpenVPN (.ovpn), dan WireGuard hanya ada di aplikasi mereka sendiri. Muse Deck belum bisa mengimpor .ovpn (mesin OpenVPN masih ada di roadmap). Cara lain: jalankan aplikasi ExpressVPN dengan split tunneling yang hanya mengarahkan Muse Deck, dan biarkan Muse Deck tetap di Direct.",
  },
  {
    id: "pia",
    name: "Private Internet Access",
    status: "openvpn-only",
    guideUrl: "https://www.privateinternetaccess.com/blog/set-up-vpn-android/",
    steps: [],
    note: "PIA does not provide standalone WireGuard configuration files for manual setup. Workaround: run the PIA app with split tunneling for Muse Deck only, and leave Muse Deck on Direct.",
    stepsId: [],
    noteId: "PIA tidak menyediakan file konfigurasi WireGuard terpisah untuk setup manual. Cara lain: jalankan aplikasi PIA dengan split tunneling khusus untuk Muse Deck saja, dan biarkan Muse Deck tetap di Direct.",
  },
  {
    id: "hma",
    name: "HMA (HideMyAss)",
    status: "unverified",
    guideUrl: null,
    steps: [],
    note: "We could not verify from HMA's official pages whether manual WireGuard .conf downloads exist. If your HMA account offers one, import it via “Any other WireGuard .conf”. Otherwise use the HMA app with split tunneling, or pick a WireGuard provider above.",
    stepsId: [],
    noteId: "Kami tidak bisa memastikan dari halaman resmi HMA apakah unduhan .conf WireGuard manual tersedia. Kalau akun HMA kamu menyediakannya, impor lewat “File .conf WireGuard lain”. Kalau tidak, pakai aplikasi HMA dengan split tunneling, atau pilih provider WireGuard di atas.",
  },
];

export function providerById(id: string): Provider {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1];
}

export function providerName(p: Provider, lang: string): string {
  return lang === "id" && p.nameId ? p.nameId : p.name;
}
