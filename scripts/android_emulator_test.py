#!/usr/bin/env python3
"""Emulator smoke test Muse Deck Android (CI).

Alur yang dibuktikan di emulator sungguhan (bukan unit test):
install baru -> layar pilih bahasa -> tour 12 langkah di atas UI
nyata (chat layar penuh+indikator rute+navigasi bawah -> layar Akun -> + Tambah
akun -> radar/kotak keputusan -> Privasi+switch VPN -> Setelan;
Lanjut/Kembali/Selesai, screenshot tiap langkah) -> chat layar
penuh dengan indikator rute selalu kelihatan + navigasi bawah 6 tab auto-hide
(Chat/Akun/Project/Room/Privasi/Setelan, badge jumlah akun di Akun) +
layar Akun full-screen (judul+jumlah, search+chip nempel, grup
PIN+A-Z, avatar berwarna+kode negara+toggle, HANYA ultra-compact
tanpa toggle kepadatan, + Tambah akun + Tidurkan idle di bawah,
lonceng kotak keputusan) + layar File (daftar unduhan) + layar
Privasi (kartu rute, fail-closed selalu nyala, ringkasan
akun/RAM, unduhan terakhir) + layar Setelan (semua pengaturan
lama) ->
tambah akun -> import .conf dummy via SAF picker -> nyalakan VPN
-> consent VpnService -> endpoint dummy gagal -> status fail-closed jujur
(tidak crash, tidak bocor) -> matikan VPN -> Direct -> force-stop ->
launch lagi -> akun + profil persisten -> halaman uji getUserMedia
(origin muse.ai, debug saja) -> dialog izin mikrofon -> selalu izinkan
-> dialog izin Android -> hasil tes + RTCPeerConnection tetap diblokir
-> restart -> izin tersimpan tampil di Privasi -> cabut -> dialog muncul
lagi -> blokir -> restart -> keputusan blokir persisten. Di tengah:
ganti bahasa tampilan ke English dan kembali langsung, putar ulang
tour dari Setelan lalu Lewati, tour "Yang baru" 3 langkah untuk
pengguna lama hasil update (disimulasikan dengan mengembalikan
penanda whatsNewSeenVersion ke versi lama pada build debug;
tampil sekali, tidak tampil lagi sesudah Selesai+restart), dan
onboarding tidak tampil lagi setelah restart.

Screenshot + UI dump + logcat disimpan ke emulator-artifacts/ untuk
di-upload sebagai artifact workflow. Config dummy memakai endpoint
TEST-NET-3 (203.0.113.0/24, RFC 5737) yang tidak akan pernah menjawab,
dan key hasil generate deterministik yang bukan milik siapa pun.
"""
import base64
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PKG = os.environ.get("MUSEDECK_PKG", "com.musedeck.app.debug")
APK = sys.argv[1] if len(sys.argv) > 1 else ""
OUT = os.path.join(os.getcwd(), "emulator-artifacts")
os.makedirs(OUT, exist_ok=True)

step_no = 0


def adb(*args, timeout=120, binary=False):
    cmd = ["adb", *args]
    result = subprocess.run(cmd, capture_output=True, timeout=timeout)
    if binary:
        return result.stdout
    return result.stdout.decode("utf-8", "replace")


def screenshot(name):
    global step_no
    step_no += 1
    path = os.path.join(OUT, f"{step_no:02d}-{name}.png")
    data = adb("exec-out", "screencap", "-p", binary=True)
    with open(path, "wb") as f:
        f.write(data)
    print(f"[shot] {path} ({len(data)} bytes)", flush=True)
    return path


def dump_ui():
    adb("shell", "uiautomator", "dump", "/sdcard/window_dump.xml", timeout=60)
    xml = adb("exec-out", "cat", "/sdcard/window_dump.xml")
    return xml


def nodes(xml):
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return []
    return list(root.iter("node"))


def _offscreen_left(node):
    # Node di luar layar kiri (mis. chip filter yang tergeser
    # scroll horizontal): bounds-nya sepenuhnya di kiri layar.
    # Itu BUKAN terlihat/terketuk.
    m = re.match(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]",
                 node.get("bounds", ""))
    return bool(m) and int(m.group(3)) <= 0


def find(xml, text=None, contains=None, desc=None, cls=None):
    for n in nodes(xml):
        if _offscreen_left(n):
            continue
        t = n.get("text", "")
        d = n.get("content-desc", "")
        c = n.get("class", "")
        if text is not None and t.lower() != text.lower():
            continue
        if contains is not None and contains not in t:
            continue
        if desc is not None and desc not in d:
            continue
        if cls is not None and cls not in c:
            continue
        return n
    return None


def bounds_center(node, x_frac=0.5):
    m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds", ""))
    if not m:
        raise AssertionError(f"node tanpa bounds: {node.attrib}")
    x1, y1, x2, y2 = map(int, m.groups())
    return int(x1 + (x2 - x1) * x_frac), (y1 + y2) // 2


def tap_node(node, x_frac=0.5):
    x, y = bounds_center(node, x_frac)
    print(f"[tap] ({x},{y}) text={node.get('text')!r} class={node.get('class')}", flush=True)
    adb("shell", "input", "tap", str(x), str(y))
    time.sleep(1.2)


def find_all(xml, desc=None, text=None, contains=None):
    out = []
    for n in nodes(xml):
        if _offscreen_left(n):
            continue
        if desc is not None and desc not in n.get("content-desc", ""):
            continue
        if text is not None and n.get("text", "").lower() != text.lower():
            continue
        if contains is not None and contains not in n.get("text", ""):
            continue
        out.append(n)
    return out


def account_awake_switches(xml):
    # Switch akun yang bangun: content-desc aplikasi adalah
    # "Akun <nama> bangun. Matikan (Off) untuk ..." -- needle
    # lama "Akun bangun" bukan substring-nya (nama akun
    # ada di tengah), jadi tidak pernah ketemu. Akun tidur
    # berbunyi "Akun <nama> tidur ... Nyalakan (On)" dan
    # sengaja tidak ikut: indeks di sini = urutan akun bangun
    # yang terlihat, atas ke bawah.
    return find_all(xml, desc="bangun. Matikan (Off)")


def tap_desc(desc, index=0):
    # Menu akun ("…") tinggal di baris layar Akun: buka dulu.
    open_hub()
    node, _ = wait_for(f"desc {desc}", desc=desc)
    matches = find_all(dump_ui(), desc=desc)
    assert len(matches) > index, f"desc {desc} index {index} tidak ada"
    tap_node(matches[index])


def screen_width():
    out = adb("shell", "wm", "size")
    m = re.search(r"(\d+)x(\d+)", out)
    return int(m.group(1)) if m else 1080


def screen_height():
    out = adb("shell", "wm", "size")
    m = re.search(r"(\d+)x(\d+)", out)
    return int(m.group(2)) if m else 1920


def px_per_dp():
    out = adb("shell", "wm", "density")
    found = re.findall(r"density: (\d+)", out)
    dpi = int(found[-1]) if found else 420
    return dpi / 160.0


def assert_within_screen(xml, label):
    # Jangan pakai untuk hub: chip filter memang di baris scroll
    # horizontal, chip kanan sah berada di luar lebar layar.
    width = screen_width()
    bad = []
    for n in nodes(xml):
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", n.get("bounds", ""))
        if not m:
            continue
        x1, _y1, x2, _y2 = map(int, m.groups())
        if x2 <= 0:
            continue  # di luar layar, memang tidak terlihat
        if x1 < 0 or x2 > width + 2:
            bad.append((n.get("text", ""), n.get("bounds", "")))
    assert not bad, f"{label}: node keluar layar {width}px: {bad[:5]}"
    print(f"[ok] {label}: semua node di dalam lebar layar {width}px", flush=True)


def hub_open(xml=None):
    xml = xml or dump_ui()
    # Layar Akun: footer "+ Tambah akun + Tidurkan idle" nempel
    # di bawah, selalu terlihat di tab Akun (halaman GONE tidak
    # masuk dump). Tidak ada toggle kepadatan lagi.
    return (find(xml, contains="Tidurkan idle") is not None
            or find(xml, contains="Sleep idle") is not None)


def privacy_open(xml=None):
    xml = xml or dump_ui()
    return (find(xml, text="Impor file .conf") is not None
            or find(xml, text="Import .conf file") is not None)


def settings_open(xml=None):
    xml = xml or dump_ui()
    # Halaman bisa sedang ter-scroll: baris mana pun cukup bukti.
    return any(find(xml, text=row) is not None for row in (
        "VPN & jalur internet", "VPN & internet route",
        "Ulangi tour", "Replay the tour",
        "Notifikasi VPN, download, agent, pesan room",
        "VPN, download, agent, and room notifications",
        "Tetap berjalan di latar (keep-alive)",
        "Keep running in background (keep-alive)",
    ))


def files_open(xml=None):
    xml = xml or dump_ui()
    return (find(xml, contains="Folder bawaan") is not None
            or find(xml, contains="Folder custom") is not None
            or find(xml, contains="Default folder") is not None
            or find(xml, contains="Custom folder") is not None)


def chat_open(xml=None):
    xml = xml or dump_ui()
    # Indikator rute kecil di header Chat (satu-satunya tempat
    # label persis ini tampil): teks keadaan + desc detail
    # "Indikator rute: ● zona · bahasa · ...". Chip rute lama
    # ("● zona · bahasa · ..." sebagai teks) sudah dihapus di
    # chrome layar penuh; jangan cocokkan pola itu lagi --
    # teks detail yang sama hidup di dialog rute, bukan bukti
    # tab Chat yang sedang tampil.
    for n in nodes(xml):
        if _offscreen_left(n):
            continue
        if n.get("text", "") in (
                "● VPN", "● VPN?", "● Diblokir", "● Blocked",
                "● IP asli", "● Real IP"):
            return True
        desc = n.get("content-desc", "")
        if desc.startswith(("Indikator rute:",
                            "Route indicator:")):
            return True
    return False




def tap_tab(*labels):
    """Ketuk tab navigasi bawah (label paling bawah di layar;
    judul halaman berteks sama ada di atas)."""
    for attempt in range(3):
        xml = dump_ui()
        candidates = []
        for label in labels:
            candidates.extend(find_all(xml, text=label))
        # wm size tidak ikut rotasi; label tab adalah kandidat
        # paling bawah dan selalu di bawah judul halaman.
        bottom = [n for n in candidates
                  if bounds_center(n)[1] > 600]
        if bottom:
            tap_node(max(bottom, key=lambda n: bounds_center(n)[1]))
            time.sleep(0.8)
            return
        time.sleep(1.5)
    save_debug("tab-tidak-ketemu")
    raise AssertionError(f"tab navigasi bawah {labels} tidak ketemu")


def open_chat():
    if not chat_open():
        tap_tab("Chat")
    assert chat_open(), "tab Chat tidak terbuka"


def open_hub():
    """Buka layar Akun lewat tab Akun/Accounts di bar bawah."""
    if hub_open():
        return
    tap_tab("Akun", "Accounts")
    deadline = time.time() + 12
    while time.time() < deadline:
        if hub_open():
            print("[ok] layar Akun terbuka", flush=True)
            return
        time.sleep(1.0)
    save_debug("hub-tidak-terbuka")
    raise AssertionError("layar Akun tidak terbuka sesudah ketuk tab")


def close_hub():
    if not hub_open():
        return
    tap_tab("Chat")
    assert not hub_open(), "layar Akun tidak menutup ke Chat"
    assert chat_open(), "sesudah tutup Akun harus di Chat"


def open_privacy():
    if not privacy_open():
        tap_tab("Privasi", "Privacy")
    assert privacy_open(), "tab Privasi tidak terbuka"


def open_files():
    if not files_open():
        open_settings()
        row = scroll_page_until(text="Unduhan & folder")
        tap_node(row)
    assert files_open(), "Unduhan & folder tidak terbuka"


def projects_open(xml=None):
    xml = xml or dump_ui()
    # Kolom cari yang terisi query tidak lagi menampilkan
    # placeholder-nya, jadi judul + tombol + Project juga bukti.
    return (find(xml, contains="Cari project atau chat") is not None
            or find(xml, contains="Search projects or chats") is not None
            or (find(xml, contains="Project (") is not None
                and find(xml, text="+ Project") is not None))


def open_projects():
    if not projects_open():
        tap_tab("Project", "Projects")
    deadline = time.time() + 12
    while time.time() < deadline:
        if projects_open():
            print("[ok] layar Project terbuka", flush=True)
            return
        time.sleep(1.0)
    save_debug("projects-tidak-terbuka")
    raise AssertionError("layar Project tidak terbuka sesudah ketuk tab")


def scroll_overlay_until(text, tries=18, contains=False):
    """Geser halaman overlay (Room) sampai tombol berteks ini
    pusatnya di area yang bisa diketuk."""
    height = screen_height()
    for _ in range(tries):
        kw = {"contains": text} if contains else {"text": text}
        candidates = [n for n in find_all(dump_ui(), **kw)
                      if bounds_center(n)[1] <= int(height * 0.86)
                      and bounds_center(n)[1] >= 80]
        clickable = [n for n in candidates
                     if n.get("clickable") == "true"]
        if clickable:
            return clickable[0]
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.68)), str(screen_width() // 2),
            str(int(height * 0.40)), "350")
        time.sleep(1.0)
    screenshot("FAIL-scroll-overlay")
    raise AssertionError(f"tombol overlay tidak terjangkau: {text}")

def scroll_overlay_top():
    """Kembali ke atas halaman overlay: banner status room ada
    di puncak halaman, dan node di atas viewport tidak masuk
    dump uiautomator — tanpa ini jawaban tombol yang benar
    terbaca sebagai timeout."""
    height = screen_height()
    for _ in range(8):
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.35)), str(screen_width() // 2),
            str(int(height * 0.75)), "250")
    time.sleep(1.0)

def open_settings():
    if not settings_open():
        tap_tab("Setelan", "Settings")
    deadline = time.time() + 12
    while time.time() < deadline:
        if settings_open():
            return
        time.sleep(1.0)
    assert settings_open(), "tab Setelan tidak terbuka"





def scroll_hub_until(desc=None, text=None, contains=None, tries=22):
    open_hub()
    height = screen_height()
    # Daftar bisa tertinggal ter-scroll ke bawah (mis. sesudah
    # landscape): kembali ke atas dulu, baru cari ke bawah.
    for _ in range(6):
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.45)), str(screen_width() // 2),
            str(int(height * 0.72)), "250")
    time.sleep(0.8)
    for _ in range(tries):
        xml = dump_ui()
        if desc:
            node = find(xml, desc=desc)
        elif contains:
            node = find(xml, contains=contains)
        else:
            node = find(xml, text=text)
        # Baris di bawah lipatan daftar tetap ada di hierarki;
        # hanya yang pusatnya di area daftar yang bisa diketuk.
        if node is not None and bounds_center(node)[1] <= int(height * 0.88):
            return node
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.60)), str(screen_width() // 2),
            str(int(height * 0.38)), "350")
        time.sleep(1.0)
    screenshot("FAIL-scroll-hub")
    raise AssertionError(
        f"target hub tidak terjangkau: {desc or text or contains}")


def hub_row_height_dp(desc_contains):
    node = find(dump_ui(), desc=desc_contains)
    assert node is not None, f"baris hub {desc_contains} tidak ketemu"
    m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",
                 node.get("bounds", ""))
    assert m, f"baris hub tanpa bounds: {node.attrib}"
    return (int(m.group(4)) - int(m.group(2))) / px_per_dp()


def tap_account_row(name):
    # Baris akun ada di layar Akun. Nama akun
    # aktif juga tampil di bar atas (di belakang hub); baris hub
    # adalah node berteks sama jauh di bawah bar atas.
    open_hub()
    height = screen_height()
    for _ in range(6):
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.45)), str(screen_width() // 2),
            str(int(height * 0.72)), "250")
    time.sleep(0.8)
    for _ in range(22):
        matches = [n for n in find_all(dump_ui(), text=name)
                   if bounds_center(n)[1] > 250]
        visible = [n for n in matches
                   if bounds_center(n)[1] <= int(screen_height() * 0.88)]
        if visible:
            tap_node(max(visible, key=lambda n: bounds_center(n)[1]))
            return
        height = screen_height()
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(int(height * 0.60)), str(screen_width() // 2),
            str(int(height * 0.38)), "350")
        time.sleep(1.0)
    raise AssertionError(f"baris akun {name} tidak ketemu di hub")


PRIVACY_TARGETS = (
    "Impor file .conf", "Import .conf file",
    "Kelola profil VPN", "Manage VPN profiles",
    "terpilih:", "selected:",
    "Belum ada unduhan", "No downloads yet",
    "Fail-closed (selalu nyala)", "Fail-closed (always on)",
    "Saklar VPN", "VPN switch",
    "Akun aktif (bangun)", "Awake accounts", "RAM aplikasi",
    "App RAM now",
)


def _route_to_page(target):
    """Target Privasi dibuka di tab Privasi, sisanya Setelan."""
    if target and any(marker in target for marker in PRIVACY_TARGETS):
        open_privacy()
    else:
        open_settings()


def scroll_page_until(desc=None, text=None, contains=None, tries=22):
    _route_to_page(text or contains or desc)
    height = screen_height()
    for _ in range(tries):
        xml = dump_ui()
        candidates = find_all(xml, desc=desc, text=text,
                              contains=contains)
        # Hanya node yang pusatnya di area isi (di atas bar
        # navigasi bawah) yang bisa diketuk dengan aman; label
        # tab berteks sama (mis. Privasi) tidak boleh terketuk.
        in_content = [
            n for n in candidates
            if bounds_center(n)[1] <= int(height * 0.86)
        ]
        clickable = [n for n in in_content
                     if n.get("clickable") == "true"]
        if clickable:
            return clickable[0]
        if in_content and desc is None and text is None:
            return in_content[0]
        if in_content and len(candidates) == 1:
            return in_content[0]
        y1 = int(height * 0.66)
        y2 = int(height * 0.42)
        adb("shell", "input", "swipe", str(screen_width() // 2),
            str(y1), str(screen_width() // 2), str(y2), "350")
        time.sleep(1.0)
    screenshot("FAIL-scroll-page")
    raise AssertionError(
        f"target halaman tidak terjangkau: {desc or text or contains}")




def open_settings_row(row_text, settings_text=None):
    # Baris pengaturan: sebagian di tab Privasi (impor/kelola
    # profil), Unduhan via Setelan, sisanya tab Setelan.
    if row_text in ("Unduhan", "Downloads"):
        open_files()
        return
    row = scroll_page_until(text=row_text)
    xml = dump_ui()
    assert row.get("clickable") == "true", \
        f"baris {row_text} tidak clickable"
    assert_within_screen(xml, f"halaman sebelum {row_text}")
    tap_node(row)



def dismiss_anr(xml):
    # Emulator CI kadang memunculkan dialog ANR sistem ("System UI isn't
    # responding") yang menutupi aplikasi. Ketuk Wait, jangan Close app.
    if "isn't responding" in xml or "isn\u2019t responding" in xml:
        wait_btn = find(xml, text="Wait")
        if wait_btn is not None:
            print("[info] dialog ANR sistem, ketuk Wait", flush=True)
            tap_node(wait_btn)
            return True
    return False


def wait_for(label, timeout=30, **kwargs):
    deadline = time.time() + timeout
    anr_extensions = 0
    last_xml = ""
    while time.time() < deadline:
        last_xml = dump_ui()
        if dismiss_anr(last_xml):
            # ANR sistem bukan kegagalan aplikasi, tapi jangan loop selamanya.
            if anr_extensions < 5:
                deadline += 20
                anr_extensions += 1
            continue
        node = find(last_xml, **kwargs)
        if node is not None:
            print(f"[ok] ketemu: {label}", flush=True)
            return node, last_xml
        time.sleep(1.5)
    save_debug(label)
    raise AssertionError(f"timeout menunggu: {label} ({kwargs})")


def dismiss_announcement(timeout=12):
    # Papan pengumuman tampil tiap app dibuka (dan sesudah tour
    # pertama); tutup dulu supaya langkah berikutnya melihat app,
    # bukan papan. Judul papan jadi syarat, tombol Tutup/Close
    # saja tidak cukup (dialog lain juga punya).
    deadline = time.time() + timeout
    grace = time.time() + 4  # papan muncul 400-600ms sesudah pemicu
    while time.time() < deadline:
        xml = dump_ui()
        if (find(xml, contains="Selamat datang di Muse Deck") is None
                and find(xml, contains="Welcome to Muse Deck") is None):
            if time.time() >= grace:
                return False
            time.sleep(1.0)
            continue
        # ElementTree node tanpa anak itu falsy: jangan pakai `or`.
        node = find(xml, text="Tutup")
        if node is None:
            node = find(xml, text="Close")
        if node is not None:
            tap_node(node)
            print("[ok] papan pengumuman ditutup", flush=True)
            time.sleep(1.5)
            return True
        time.sleep(1.5)
    raise AssertionError("papan pengumuman tidak bisa ditutup")


def save_debug(tag):
    safe = re.sub(r"[^A-Za-z0-9_-]+", "-", tag)[:60]
    try:
        screenshot(f"FAIL-{safe}")
        with open(os.path.join(OUT, f"FAIL-{safe}.xml"), "w") as f:
            f.write(dump_ui())
        with open(os.path.join(OUT, "logcat.txt"), "w") as f:
            f.write(adb("logcat", "-d", "-t", "3000"))
    except Exception as e:  # debug tidak boleh menutupi error asli
        print(f"[warn] save_debug gagal: {e}", flush=True)


def assert_no_crash():
    log = adb("logcat", "-d", "-t", "4000")
    with open(os.path.join(OUT, "logcat.txt"), "w") as f:
        f.write(log)
    # FATAL untuk package kita: cek blok prosesnya.
    if "FATAL EXCEPTION" in log and f"Process: {PKG}" in log:
        save_debug("crash")
        raise AssertionError("FATAL EXCEPTION untuk Muse Deck di logcat")
    print("[ok] tidak ada crash Muse Deck di logcat", flush=True)


def dummy_conf():
    priv = base64.b64encode(bytes(range(32))).decode()
    pub = base64.b64encode(bytes(range(32, 64))).decode()
    return (
        "[Interface]\n"
        f"PrivateKey = {priv}\n"
        "Address = 10.7.0.2/32\n"
        "DNS = 1.1.1.1\n"
        "\n"
        "[Peer]\n"
        f"PublicKey = {pub}\n"
        "AllowedIPs = 0.0.0.0/0\n"
        "Endpoint = 203.0.113.10:51820\n"
        "PersistentKeepalive = 25\n"
    )


def launch():
    adb("shell", "am", "start", "-n", f"{PKG}/com.musedeck.app.MainActivity",
        "--ez", "musedeck_test_no_home", "true")
    time.sleep(4)
    dismiss_announcement()


def type_slow(text):
    # adb input text sekaligus kadang menggandakan/menelan karakter
    # di emulator CI (terbukti "tees@example.com"). Ketik per karakter.
    for ch in text:
        adb("shell", "input", "text", ch)
        time.sleep(0.09)


def launch_autofill_test():
    # Halaman uji autofill email hanya ada di build debug.
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    adb("shell", "am", "start", "-n", f"{PKG}/com.musedeck.app.MainActivity",
        "--ez", "musedeck_test_no_home", "true",
        "--ez", "musedeck_test_autofill", "true")
    time.sleep(4)
    dismiss_announcement()


def launch_artifact_test():
    # Halaman artifact-like lokal hanya ada di build debug.
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    adb("shell", "am", "start", "-n", f"{PKG}/com.musedeck.app.MainActivity",
        "--ez", "musedeck_test_no_home", "true",
        "--ez", "musedeck_test_artifact", "true")
    time.sleep(4)
    dismiss_announcement()


def launch_media_test():
    # Halaman uji getUserMedia hanya ada di build debug. Force-stop dulu:
    # activity singleTop tidak membaca extra baru saat masih hidup.
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    adb("shell", "am", "start", "-n", f"{PKG}/com.musedeck.app.MainActivity",
        "--ez", "musedeck_test_no_home", "true",
        "--es", "musedeck_test_media", "audio")
    time.sleep(4)
    dismiss_announcement()


def wait_test_result(timeout=40, contains=None):
    deadline = time.time() + timeout
    while time.time() < deadline:
        xml = dump_ui()
        if dismiss_anr(xml):
            continue
        for n in nodes(xml):
            t = n.get("text", "")
            if (t.startswith("HASIL TES:") and "menunggu" not in t
                    and (contains is None or contains in t)):
                print(f"[ok] hasil tes media: {t}", flush=True)
                return t
        time.sleep(1.5)
    save_debug("hasil-tes-media")
    raise AssertionError("timeout menunggu HASIL TES media")


def simulate_whats_new_upgrade():
    """Pengguna lama hasil update: data ada, penanda "Yang baru"
    masih versi lama. Build debug debuggable, jadi shared_prefs
    bisa dibaca/ditulis via run-as; ini meniru keadaan sesudah
    update dari v0.3.7 tanpa memasang APK lama."""
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    xml = adb("shell", "run-as", PKG, "cat",
              "shared_prefs/musedeck.xml")
    assert "whatsNewSeenVersion" in xml, \
        "penanda whatsNewSeenVersion tidak ada di prefs (run-as gagal?)"
    new_xml, n = re.subn(
        r'(<string name="whatsNewSeenVersion">)[^<]*(</string>)',
        r"\g<1>0.3.7\g<2>", xml)
    assert n == 1 and "0.3.7" in new_xml, "gagal menurunkan penanda Yang baru"
    result = subprocess.run(
        ["adb", "shell",
         f"run-as {PKG} sh -c 'cat > shared_prefs/musedeck.xml'"],
        input=new_xml.encode(), capture_output=True, timeout=60)
    assert result.returncode == 0, \
        f"tulis prefs gagal: {result.stderr.decode('utf-8', 'replace')}"
    check = adb("shell", "run-as", PKG, "cat",
                "shared_prefs/musedeck.xml")
    assert ">0.3.7<" in check, "penanda Yang baru tidak jadi 0.3.7"
    print("[ok] simulasi update: whatsNewSeenVersion=0.3.7",
          flush=True)


def main():
    if APK:
        print(adb("install", "-r", APK), flush=True)
    adb("shell", "pm", "clear", PKG)
    # Config dummy ke Download + Documents (SAF picker membaca keduanya).
    with open("/tmp/musedeck-dummy.conf", "w") as f:
        f.write(dummy_conf())
    adb("push", "/tmp/musedeck-dummy.conf", "/sdcard/Download/musedeck-dummy.conf")
    adb("shell", "mkdir", "-p", "/sdcard/Documents")
    adb("push", "/tmp/musedeck-dummy.conf", "/sdcard/Documents/musedeck-dummy.conf")

    time.sleep(20)  # biarkan SystemUI emulator CI tenang dulu
    launch()
    screenshot("language-picker")
    # Install baru (data dibersihkan): layar pilih bahasa besar dulu,
    # sebelum UI utama. Emulator berbahasa English, tapi kedua pilihan
    # harus tampil dan bisa dipilih.
    wait_for("layar pilih bahasa", contains="Pilih bahasa")
    wait_for("pilihan English", text="English")
    node, _ = wait_for("pilihan Bahasa Indonesia", text="Bahasa Indonesia")
    tap_node(node)
    # Tour 6 langkah dalam bahasa terpilih, di atas UI NYATA:
    # 1 chat layar penuh+indikator rute+navigasi bawah, 2-4 layar Akun,
    # 5 Privasi+switch VPN, 6 Setelan.
    wait_for("tour langkah 1", contains="Langkah 1 dari 12")
    wait_for("tour menunjuk indikator rute", contains="indikator rute")
    wait_for("tour: navigasi bawah terlihat", text="Setelan")
    wait_for("tour: lonceng keputusan terlihat", text="\U0001f514")
    assert chat_open(), "langkah 1 tour: harus di Chat"
    assert not hub_open(), "langkah 1 tour: Akun harus tertutup"
    screenshot("tour-step-1-chat-route")
    node, _ = wait_for("tombol Lanjut tour", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 2", contains="Langkah 2 dari 12")
    wait_for("tour langkah 2: layar Akun", text="Akun (1)")
    wait_for("tour langkah 2: baris akun", text="Akun 1")
    wait_for("tour langkah 2: chip Semua", text="Semua 1")
    wait_for("tour langkah 2: grup huruf A", text="A")
    assert hub_open(), "langkah 2 tour: Akun harus terbuka"
    xml = dump_ui()
    assert find(xml, text="Nyaman") is None, \
        "toggle kepadatan Nyaman harus sudah hilang"
    assert find(xml, text="Ringkas") is None, \
        "toggle kepadatan Ringkas harus sudah hilang"
    screenshot("tour-step-2-accounts")
    node, _ = wait_for("tombol Kembali tour", text="Kembali")
    tap_node(node)
    wait_for("tour kembali langkah 1", contains="Langkah 1 dari 12")
    assert not hub_open(), "Kembali ke langkah 1: Akun harus menutup"
    assert chat_open(), "Kembali ke langkah 1: harus di Chat"
    node, _ = wait_for("tombol Lanjut tour (lagi)", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 2 lagi", contains="Langkah 2 dari 12")
    assert hub_open(), "langkah 2 lagi: Akun harus terbuka lagi"
    node, _ = wait_for("tombol Lanjut ke 3", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 3", contains="Langkah 3 dari 12")
    wait_for("tour langkah 3: + Tambah akun",
             text="+ Tambah akun")
    wait_for("tour langkah 3: Tidurkan idle",
             contains="Tidurkan idle")
    wait_for("tour langkah 3: menu akun di baris",
             desc="Menu akun Akun 1")
    assert hub_open(), "langkah 3 tour: Akun harus terbuka"
    screenshot("tour-step-3-add-account")
    node, _ = wait_for("tombol Lanjut ke 4", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 4", contains="Langkah 4 dari 12")
    wait_for("tour langkah 4: chip Perlu keputusan",
             contains="Perlu keputusan")
    wait_for("tour langkah 4: oranye senyap lama",
             contains="senyap lama")
    wait_for("tour langkah 4: auto-approve ALL bawaan",
             contains="Auto-approve ALL nyala secara bawaan")
    assert hub_open(), "langkah 4 tour: Akun harus terbuka"
    screenshot("tour-step-4-radar-inbox")
    for step, needle in ((5, "Project"), (6, "Supabase"), (7, "token")):
        node, _ = wait_for(f"tombol Lanjut ke {step}", text="Lanjut")
        tap_node(node)
        wait_for(f"tour langkah {step}", contains=f"Langkah {step} dari 12")
        wait_for(f"tour langkah {step}: {needle}", contains=needle)
    node, _ = wait_for("tombol Lanjut ke 8", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 8", contains="Langkah 8 dari 12")
    wait_for("tour langkah 8: switch VPN", text="VPN", cls="Switch")
    assert privacy_open(), "langkah 8 tour: Privasi harus terbuka"
    screenshot("tour-step-8-privacy-vpn")
    for step, needle in ((9, "Panggilan suara"),
                         (10, "keep-alive"),
                         (11, "file sesi")):
        node, _ = wait_for(f"tombol Lanjut ke {step}", text="Lanjut")
        tap_node(node)
        wait_for(f"tour langkah {step}",
                 contains=f"Langkah {step} dari 12")
        wait_for(f"tour langkah {step}: {needle}", contains=needle)
    node, _ = wait_for("tombol Lanjut ke 12", text="Lanjut")
    tap_node(node)
    wait_for("tour langkah 12", contains="Langkah 12 dari 12")
    wait_for("langkah 12 tour: Setelan terbuka",
             text="VPN & jalur internet")
    screenshot("tour-step-12-settings")
    node, _ = wait_for("tombol Selesai tour", text="Selesai")
    tap_node(node)
    print("[ok] pilih bahasa + tour 12 langkah di UI nyata jalan",
          flush=True)
    dismiss_announcement()
    screenshot("launch")
    # Chat layar penuh: header satu baris + indikator rute
    # selalu kelihatan + navigasi bawah 6 tab, TANPA daftar akun.
    xml = dump_ui()
    assert chat_open(xml), "sesudah tour harus di Chat"
    assert find(xml, text="\u2630") is not None, \
        "tombol menu header (tampil/sembunyi nav) harus tampil"
    assert find(xml, text="\U0001f514") is not None, \
        "lonceng kotak keputusan tidak tampil di header chat"
    for tab in ("Chat", "Akun", "Project", "Room", "Privasi", "Setelan"):
        assert find(xml, text=tab) is not None, \
            f"tab navigasi bawah {tab} tidak tampil"
    assert not hub_open(xml), "Akun harus tertutup sesudah tour"
    assert find(xml, text="+ Tambah akun") is None, \
        "daftar akun harus tersembunyi di Chat"
    assert find(xml, text="Nyaman") is None
    assert find(xml, text="Ringkas") is None
    wait_for("akun aktif di header chat", text="Akun 1")
    wait_for("indikator rute IP asli", contains="IP asli")
    wait_for("indikator rute detail di desc", desc="Indikator rute:")
    assert_within_screen(xml, "chat + navigasi bawah")
    screenshot("main-chat-bottom-nav")
    print("[ok] chat layar penuh + indikator rute + 6 tab", flush=True)

    # Nav auto-hide: swipe ke atas di chat menyembunyikan bar
    # bawah (sesudah jari lepas); tombol menu header tetap
    # kelihatan dan mengembalikannya. Tidak ada pil melayang
    # yang menutupi kotak tulis.
    adb("shell", "input", "swipe", str(screen_width() // 2),
        str(screen_height() * 3 // 4), str(screen_width() // 2),
        str(screen_height() // 4), "300")
    time.sleep(1.0)
    xml = dump_ui()
    assert find(xml, text="Setelan") is None, \
        "nav bawah harus sembunyi sesudah swipe ke atas"
    assert find(xml, contains="\u2303 Menu") is None, \
        "tidak boleh ada pil Menu melayang di atas composer"
    toggle, _ = wait_for("tombol menu header tetap tampil",
                         desc="Menu bawah:")
    tap_node(toggle)
    wait_for("nav kembali sesudah ketuk menu header",
             text="Setelan")
    print("[ok] nav auto-hide + menu header", flush=True)

    # Layar Akun lewat tab: judul+jumlah, search+chip nempel,
    # grup A-Z, kode negara, footer + Tambah + Tidurkan idle.
    open_hub()
    wait_for("akun: judul Akun (1)", text="Akun (1)")
    wait_for("akun: baris Akun 1", text="Akun 1")
    wait_for("akun: menu akun di baris", desc="Menu akun Akun 1")
    wait_for("akun: grup huruf A", text="A")
    for chip in ("Semua 1", "Aktif 1", "Tidur 0", "Pin 0",
                 "Bekerja 0", "Perlu keputusan 0"):
        wait_for(f"akun: chip {chip}", text=chip)
    xml = dump_ui()
    assert find(xml, text="Nyaman") is None, \
        "toggle Nyaman masih ada di layar Akun"
    assert find(xml, text="Ringkas") is None, \
        "toggle Ringkas masih ada di layar Akun"
    assert find(xml, cls="EditText") is not None, \
        "akun: kolom cari tidak ada"
    wait_for("akun: urutan", contains="Urut:")
    wait_for("akun: Tidurkan idle", contains="Tidurkan idle")
    wait_for("akun: + Tambah akun", text="+ Tambah akun")
    screenshot("accounts-open")
    adb("shell", "input", "keyevent", "4")  # BACK -> Chat
    time.sleep(1.2)
    assert not hub_open(), "Back tidak kembali dari Akun"
    assert chat_open(), "Back dari Akun harus ke Chat"
    print("[ok] layar Akun dari tab, Back kembali ke Chat",
          flush=True)

    # Layar File: daftar unduhan (masih kosong) + folder.
    open_files()
    wait_for("file: folder bawaan", contains="Folder bawaan")
    wait_for("file: kosong jujur",
             contains="Belum ada unduhan")
    screenshot("files-open")
    print("[ok] layar File tampil", flush=True)

    # Layar Privasi: kartu rute + fail-closed + ringkasan.
    open_privacy()
    wait_for("privasi: kartu rute", contains="VPN mati")
    wait_for("privasi: fail-closed selalu nyala",
             contains="Fail-closed (selalu nyala)")
    scroll_page_until(contains="Akun aktif (bangun)")
    scroll_page_until(contains="RAM aplikasi")
    scroll_page_until(contains="Belum ada unduhan")
    print("[ok] privasi: unduhan terakhir", flush=True)
    scroll_page_until(text="Impor file .conf")
    print("[ok] privasi: impor .conf", flush=True)
    screenshot("privacy-open")
    print("[ok] layar Privasi tampil", flush=True)

    # Layar Setelan: semua pengaturan lama, teks utuh.
    open_settings()
    for row in ("Jalur internet / VPN (tab Privasi)",
                "Privasi halaman: timezone, bahasa, lokasi, mic/kamera",
                "Tes kebocoran IP/timezone",
                "Bahasa tampilan (Indonesia/English)",
                "Pembaruan aplikasi",
                "Diagnostik (laporan untuk dibagikan)",
                "Unduhan & folder",
                "Notifikasi VPN, download, agent, pesan room",
                "Room & broadcast",
                "Ulangi tour"):
        node = scroll_page_until(text=row)
        print(f"[ok] setelan berisi {row}", flush=True)
    assert_within_screen(dump_ui(), "setelan terbuka (scroll)")
    screenshot("settings-open")
    print("[ok] layar Setelan berisi semua pengaturan lama",
          flush=True)
    open_chat()

    # --- navigasi halaman: kembali/muat ulang di header,
    # maju/beranda di menu ⋮ (chrome ramping; bukan tombol
    # header lagi) ---
    def tap_header(desc):
        node, _ = wait_for(f"tombol header {desc}", desc=desc)
        assert node.get("clickable") == "true", \
            f"{desc} tidak clickable"
        tap_node(node)
        assert chat_open(), "tetap di Chat sesudah tombol header"

    def tap_overflow(choice):
        node, _ = wait_for("tombol menu chat ⋮",
                           desc="Menu chat lainnya")
        assert node.get("clickable") == "true", \
            "menu chat ⋮ tidak clickable"
        tap_node(node)
        wait_for("dialog Menu chat", text="Menu chat")
        node, _ = wait_for(f"pilihan ⋮ {choice}",
                           contains=choice)
        assert node.get("clickable") == "true", \
            f"pilihan {choice} tidak clickable"
        tap_node(node)
        assert chat_open(), "tetap di Chat sesudah pilihan ⋮"

    tap_header("Kembali ke halaman sebelumnya")
    tap_overflow("Maju ke halaman berikutnya")
    tap_header("Muat ulang halaman")
    tap_overflow("Ke beranda Muse")
    print("[ok] header back/reload + ⋮ forward/home bisa diklik",
          flush=True)
    # Beranda memuat muse.ai asli: halaman login harus terbaca
    # "Belum login" di baris akun (bukti bug HP fisik beres),
    # bukan "Sudah login".
    open_hub()
    wait_for("status Belum login di halaman login asli",
             contains="Belum login", timeout=40)
    screenshot("hub-login-page-belum-login")
    close_hub()
    print("[ok] halaman login asli -> status Belum login", flush=True)

    # --- tambah akun ---
    for attempt in range(3):
        open_hub()
        node, _ = wait_for("tombol + Tambah akun", text="+ Tambah akun")
        tap_node(node)
        try:
            wait_for("dialog Tambah akun", text="Tambah akun", timeout=10)
            break
        except AssertionError:
            if attempt == 2:
                raise
            print("[info] dialog Tambah akun belum tampil, ketuk lagi",
                  flush=True)
    screenshot("add-account-dialog")
    node, _ = wait_for("tombol Tambah", text="Tambah")
    tap_node(node)
    wait_for("akun aktif Akun 2 di header chat", text="Akun 2")
    screenshot("account-added")
    print("[ok] tambah akun jalan", flush=True)

    # --- import .conf dummy via SAF (Privasi -> Impor file .conf) ---
    open_settings_row("Impor file .conf")
    time.sleep(2)
    screenshot("saf-picker")
    # File mungkin langsung di Recent, atau perlu buka root Downloads/Documents.
    found = None
    for attempt in range(10):
        xml = dump_ui()
        found = find(xml, contains="musedeck-dummy")
        if found is not None:
            break
        root_btn = None
        for kwargs in ({"desc": "Show roots"}, {"text": "Downloads"},
                       {"text": "Documents"},
                       {"desc": "Open navigation drawer"}):
            root_btn = find(xml, **kwargs)
            if root_btn is not None:
                break
        if root_btn is None:
            # Picker mungkin masih memuat; beri waktu, jangan langsung gagal.
            time.sleep(2)
            continue
        tap_node(root_btn)
        time.sleep(1.5)
        xml = dump_ui()
        target = find(xml, text="Downloads")
        if target is None:
            target = find(xml, text="Documents")
        if target is not None and find(xml, contains="musedeck-dummy") is None:
            tap_node(target)
            time.sleep(1.5)
    if found is None:
        xml = dump_ui()
        found = find(xml, contains="musedeck-dummy")
    if found is None:
        save_debug("saf-file-tidak-ketemu")
        raise AssertionError("musedeck-dummy.conf tidak tampil di SAF picker")
    tap_node(found)
    wait_for("dialog Nama profil VPN", text="Nama profil VPN")
    screenshot("import-name-dialog")
    node, _ = wait_for("tombol Simpan", text="Simpan")
    tap_node(node)
    time.sleep(3)
    screenshot("after-save-profile")
    # Profil terpilih tampil di baris Kelola profil VPN (Privasi).
    scroll_page_until(contains="terpilih: musedeck-dummy")
    print("[ok] profil terpilih tampil di Privasi", flush=True)
    screenshot("privacy-profile-selected")
    node, _ = wait_for("baris Kelola profil VPN",
                       contains="Kelola profil VPN")
    tap_node(node)
    wait_for("dialog Profil VPN", text="Profil VPN")
    screenshot("manage-profiles")
    node, _ = wait_for("tombol Tutup profil", text="Tutup")
    tap_node(node)
    screenshot("profile-imported")
    print("[ok] import .conf dummy jalan", flush=True)

    # --- privacy isolation + tes kebocoran ---
    open_settings_row("Privasi halaman: timezone, bahasa, lokasi, mic/kamera")
    wait_for("dialog Privasi", contains="Privasi / isolasi")
    screenshot("privacy-dialog")
    adb("shell", "input", "keyevent", "4")  # BACK tutup dialog
    time.sleep(1.2)
    assert settings_open(), "Back dari dialog Privasi harus ke Setelan"
    print("[ok] Back dari dialog Privasi kembali ke Setelan", flush=True)
    open_settings_row("Tes kebocoran IP/timezone")
    wait_for("hasil tes kebocoran", contains="IP publik yang terlihat", timeout=30)
    wait_for("gps diblokir di tes", contains="Lokasi GPS: diblokir")
    screenshot("leak-test")
    node, _ = wait_for("tombol Tutup tes", text="Tutup")
    tap_node(node)
    print("[ok] privacy isolation + tes kebocoran tampil", flush=True)

    # --- nyalakan VPN: consent -> connecting -> failed fail-closed ---
    # Switch VPN di layar Privasi, di bawah kartu rute.
    open_privacy()
    # Switch bisa di bawah lipatan sesudah dialog tes kebocoran
    # (posisi scroll Privasi tertinggal di bawah): scroll sampai
    # ketemu, jangan anggap halaman selalu di posisi atas.
    try:
        switch = scroll_page_until(desc="Saklar VPN")
    except AssertionError:
        save_debug("switch-vpn-tidak-ketemu")
        raise AssertionError("switch VPN tidak ketemu")
    for _attempt in range(3):
        tap_node(switch, x_frac=0.85)
        time.sleep(2)
        xml = dump_ui()
        now = find(xml, text="VPN", cls="Switch")
        if (now is not None and now.get("checked") == "true") or \
                find(xml, contains="Menyambung VPN") is not None or \
                find(xml, text="OK") is not None:
            break
        switch = now or switch
        print("[info] switch VPN belum berubah, ketuk lagi", flush=True)
    # Dialog consent sistem bisa lambat tampil di emulator CI: tunggu.
    consent_ok = None
    for _ in range(25):
        xml = dump_ui()
        # Catatan: ElementTree Element tanpa anak bernilai falsy, jadi
        # rantai `find(...) or find(...)` akan melewatkan tombol daun.
        for label in ("OK", "Allow", "Izinkan"):
            consent_ok = find(xml, text=label)
            if consent_ok is not None:
                break
        if consent_ok is not None:
            break
        if find(xml, contains="Menyambung VPN") is not None:
            break
        time.sleep(1.5)
    screenshot("vpn-consent")
    if consent_ok is not None:
        tap_node(consent_ok)
        print("[ok] consent VpnService disetujui", flush=True)
    else:
        print("[info] dialog consent tidak tampil (mungkin sudah pernah disetujui)", flush=True)
    # Status menyambung paling jujur terlihat di overlay Chat
    # (kartu Privasi bisa sedang ter-scroll ke bawah).
    open_chat()
    wait_for("status Menyambung VPN", contains="Menyambung VPN", timeout=20)
    screenshot("vpn-connecting")
    # Endpoint dummy tidak akan pernah menjawab: harus berakhir FAILED
    # fail-closed (overlay + status jujur), bukan crash/bocor/connected palsu.
    wait_for("status VPN gagal fail-closed", contains="VPN gagal", timeout=60)
    wait_for("overlay trafik diblokir", contains="diblokir", timeout=10)
    screenshot("vpn-failed-blocked")
    print("[ok] VPN endpoint dummy -> gagal fail-closed, UI jujur", flush=True)
    assert_no_crash()
    # Tombol Coba lagi di overlay benar-benar menyambung ulang
    # (dan gagal lagi dengan jujur, endpoint dummy tetap mati).
    open_chat()
    node, _ = wait_for("tombol Coba lagi overlay", text="Coba lagi")
    tap_node(node)
    wait_for("retry: menyambung lagi", contains="Menyambung VPN", timeout=20)
    wait_for("retry: gagal lagi fail-closed", contains="VPN gagal",
             timeout=60)
    screenshot("vpn-retry-failed-blocked")
    print("[ok] Coba lagi VPN klik nyata -> sambung ulang -> gagal jujur",
          flush=True)

    # --- matikan VPN -> Direct ---
    # Tombolnya di overlay fail-closed Chat (switch VPN hidup
    # di Privasi, bukan di Chat lagi). Bukti Direct = indikator
    # header persis "● IP asli"; teks chip lama "VPN mati"
    # tidak lagi tampil di Chat, dan pesan overlay sendiri
    # mengandung "IP asli" selagi masih terblokir.
    open_chat()
    off, _ = wait_for("tombol Matikan VPN di overlay",
                      text="Matikan VPN")
    tap_node(off)
    wait_for("kembali Direct: indikator IP asli",
             text="● IP asli", timeout=20)
    assert chat_open(), "sesudah Matikan VPN harus di Chat"
    screenshot("vpn-off-direct")
    print("[ok] matikan VPN -> Direct", flush=True)

    # --- persistensi: force-stop + launch lagi ---
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    screenshot("relaunch")
    wait_for("Akun 2 persisten (header chat)", text="Akun 2")
    scroll_page_until(contains="terpilih: musedeck-dummy")
    print("[ok] profil persisten di Privasi", flush=True)
    open_chat()
    open_hub()
    wait_for("Akun 1 persisten di hub", text="Akun 1")
    wait_for("Akun 2 persisten di hub", text="Akun 2")
    close_hub()
    wait_for("status tetap Direct setelah restart", contains="IP asli")
    print("[ok] akun + profil persisten setelah force-stop/restart", flush=True)
    assert_no_crash()

    # --- bahasa tampilan: onboarding tidak tampil lagi, ganti langsung ---
    xml = dump_ui()
    assert find(xml, contains="Pilih bahasa") is None, \
        "onboarding tampil lagi setelah restart"
    open_settings_row("Bahasa tampilan (Indonesia/English)")
    wait_for("dialog Bahasa tampilan", contains="Bahasa tampilan")
    screenshot("language-dialog")
    node, _ = wait_for("pilihan English di dialog", text="English")
    tap_node(node)
    # Rebuild bahasa mempertahankan tab Setelan.
    wait_for("UI English: Settings", text="Settings")
    open_chat()
    wait_for("UI English: Real IP indicator", contains="Real IP")
    scroll_page_until(contains="Internet route")
    scroll_page_until(text="Replay the tour")
    print("[ok] UI English: Settings rows + route indicator",
          flush=True)
    open_hub()
    wait_for("accounts English: Accounts (2)", text="Accounts (2)")
    xml = dump_ui()
    assert find(xml, text="Comfortable") is None, \
        "density toggle Comfortable harus hilang"
    assert find(xml, text="Compact") is None, \
        "density toggle Compact harus hilang"
    wait_for("accounts English: chip All", text="All 2")
    wait_for("accounts English: chip Active", text="Active 2")
    wait_for("accounts English: Sleep idle",
             contains="Sleep idle")
    wait_for("accounts English: chip Needs decision",
             contains="Needs decision")
    screenshot("accounts-english")
    close_hub()
    screenshot("ui-english")
    print("[ok] ganti bahasa ke English langsung tanpa restart", flush=True)
    open_settings_row("Display language (Indonesian/English)")
    wait_for("dialog Display language", contains="Display language")
    node, _ = wait_for("pilihan Bahasa Indonesia di dialog",
                       text="Bahasa Indonesia")
    tap_node(node)
    wait_for("UI Indonesia lagi: Setelan", text="Setelan")
    open_chat()
    wait_for("UI Indonesia lagi: indikator IP asli",
             contains="IP asli")
    print("[ok] ganti kembali ke Bahasa Indonesia langsung", flush=True)

    # --- putar ulang tour dari Setelan, lalu Lewati ---
    open_settings_row("Ulangi tour")
    wait_for("tour ulang langkah 1", contains="Langkah 1 dari 12")
    screenshot("tour-replay-step-1")
    node, _ = wait_for("tombol Lewati tour ulang", text="Lewati")
    tap_node(node)
    assert chat_open(), "sesudah Lewati harus kembali ke Chat"
    assert not hub_open(), "Akun harus tertutup sesudah tour"
    print("[ok] tour diputar ulang dari Setelan, Lewati jalan", flush=True)
    assert_no_crash()

    # --- "Yang baru" pengguna lama hasil update: sekali saja ---
    simulate_whats_new_upgrade()
    launch()
    wait_for("yang baru langkah 1", contains="Langkah 1 dari 12",
             timeout=40)
    wait_for("yang baru: navigasi bawah",
             contains="Yang baru: chat layar penuh")
    assert chat_open(), "yang baru langkah 1: harus di Chat"
    assert not hub_open(), "yang baru langkah 1: Akun tertutup"
    screenshot("whatsnew-step-1-nav")
    for step, needle in ((2,"mode tanpa VPN"),(3,"Tab Project"),
                         (4,"Akun ultra-compact"),
                         (5,"Auto-approve ALL"),(6,"Supabase"),
                         (7,"token"),(8,"Privasi + Room"),
                         (9,"Panggilan suara"),(10,"Shortcut"),
                         (11,"tetap berjalan"),
                         (12,"file sesi")):
        node, _ = wait_for(f"tombol Lanjut yang baru ke {step}", text="Lanjut")
        tap_node(node)
        wait_for(f"yang baru langkah {step}", contains=f"Langkah {step} dari 12")
        wait_for(f"yang baru {step}: {needle}", contains=needle)
    node, _ = wait_for("tombol Selesai yang baru", text="Selesai")
    tap_node(node)
    assert chat_open(), "sesudah Yang baru harus kembali ke Chat"
    assert not hub_open(), "Akun harus tertutup sesudah Yang baru"
    print("[ok] Yang baru 12 langkah jalan untuk pengguna lama",
          flush=True)
    # Sekali saja: restart tidak memunculkannya lagi, akun utuh.
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    wait_for("Akun 2 sesudah restart Yang baru", text="Akun 2")
    time.sleep(3)  # beri kesempatan tour terlambat muncul (tidak boleh)
    xml = dump_ui()
    assert find(xml, contains="Langkah 1 dari 12") is None, \
        "Yang baru tampil lagi sesudah Selesai+restart"
    assert find(xml, contains="Yang baru:") is None, \
        "kartu Yang baru tampil lagi sesudah Selesai+restart"
    print("[ok] Yang baru hanya sekali, tidak tampil lagi", flush=True)
    assert_no_crash()

    # --- layar Akun ultra-compact satu mode + email per akun ---
    open_hub()
    wait_for("akun: header", text="Akun (2)")
    wait_for("akun: baris Akun 1", text="Akun 1")
    wait_for("akun: baris Akun 2", text="Akun 2")
    wait_for("akun: switch On", text="On")
    wait_for("akun: grup huruf A", text="A")
    for chip in ("Semua 2", "Aktif 2", "Tidur 0", "Pin 0",
                 "Bekerja 0", "Perlu keputusan 0"):
        wait_for(f"akun: chip {chip}", text=chip)
    xml = dump_ui()
    assert find(xml, text="Grid") is None, "tombol Grid harus sudah hilang"
    assert find(xml, text="Nyaman") is None, \
        "toggle Nyaman harus sudah hilang sepenuhnya"
    assert find(xml, text="Ringkas") is None, \
        "toggle Ringkas harus sudah hilang sepenuhnya"
    screenshot("accounts-list")
    print("[ok] layar Akun ultra-compact, tanpa toggle kepadatan",
          flush=True)
    # Baris ultra-compact, target sentuh tetap >= 44dp.
    height_dp = hub_row_height_dp("Akun 1,")
    assert 44 <= height_dp <= 56, \
        f"baris ultra-compact harus 44-56dp, dapat {height_dp:.1f}dp"
    print(f"[ok] baris ultra-compact: {height_dp:.1f}dp", flush=True)
    # Restart: tetap ultra-compact, toggle tidak muncul lagi.
    close_hub()
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    wait_for("Akun 2 sesudah restart", text="Akun 2")
    open_hub()
    height_dp = hub_row_height_dp("Akun 1,")
    assert 44 <= height_dp <= 56, \
        f"sesudah restart baris berubah: {height_dp:.1f}dp"
    xml = dump_ui()
    assert find(xml, text="Nyaman") is None
    assert find(xml, text="Ringkas") is None
    print("[ok] ultra-compact awet restart, tanpa toggle",
          flush=True)
    # Lonceng = kotak keputusan: catatan auto-approve + kosong jujur.
    close_hub()
    node, _ = wait_for("lonceng kotak keputusan", text="\U0001f514")
    tap_node(node)
    wait_for("kotak keputusan: catatan persetujuan",
             contains="kartu yang tidak di-auto-approve")
    wait_for("kotak keputusan: kosong jujur",
             contains="Tidak ada akun yang menunggu keputusan")
    assert hub_open(), "lonceng harus membuka hub kotak keputusan"
    screenshot("hub-decision-inbox")
    node, _ = wait_for("chip Semua dari kotak keputusan",
                       text="Semua 2")
    tap_node(node)
    wait_for("kembali semua akun di hub", text="Akun 1")
    print("[ok] lonceng kotak keputusan + catatan persetujuan",
          flush=True)
    tap_desc("Menu akun Akun 2")
    wait_for("menu akun tampil", text="Info akun")
    screenshot("account-menu")
    node, _ = wait_for("tombol Batal menu akun (screenshot)", text="Batal")
    tap_node(node)

    # --- lebar 360dp + font besar: teks utuh, bisa diklik ---
    adb("shell", "wm", "density", "480")  # 1080px / 480dpi = 360dp
    adb("shell", "settings", "put", "system", "font_scale", "1.3")
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    assert chat_open(), "chat 360dp font besar tidak terbuka"
    wait_for("indikator rute 360dp", contains="IP asli")
    for tab in ("Chat", "Akun", "Project", "Room", "Privasi", "Setelan"):
        wait_for(f"tab 360dp {tab}", text=tab)
    assert_within_screen(dump_ui(), "chat 360dp font 1.3")
    screenshot("main-360dp-font-besar")
    open_privacy()
    for row in ("Impor file .conf", "Fail-closed (selalu nyala)"):
        scroll_page_until(contains=row)
        print(f"[ok] baris Privasi utuh 360dp {row}", flush=True)
    screenshot("privacy-360dp-font-besar")
    open_settings()
    for row in ("Jalur internet / VPN (tab Privasi)",
                "Privasi halaman: timezone, bahasa, lokasi, mic/kamera",
                "Tes kebocoran IP/timezone",
                "Bahasa tampilan (Indonesia/English)",
                "Pembaruan aplikasi",
                "Diagnostik (laporan untuk dibagikan)",
                "Unduhan & folder",
                "Notifikasi VPN, download, agent, pesan room",
                "Room & broadcast",
                "Ulangi tour"):
        scroll_page_until(text=row)
        print(f"[ok] baris Setelan utuh 360dp {row}", flush=True)
    assert_within_screen(dump_ui(), "setelan 360dp font 1.3")
    screenshot("settings-360dp-font-besar")
    # Layar Akun 360dp font besar: judul/baris/footer utuh.
    # (Chip memang scroll horizontal, jadi tanpa assert lebar.)
    open_hub()
    wait_for("akun 360dp: judul", text="Akun (2)")
    wait_for("akun 360dp: baris Akun 1", text="Akun 1")
    wait_for("akun 360dp: + Tambah akun", text="+ Tambah akun")
    wait_for("akun 360dp: Tidurkan idle",
             contains="Tidurkan idle")
    xml = dump_ui()
    assert find(xml, text="Nyaman") is None
    assert find(xml, text="Ringkas") is None
    screenshot("accounts-360dp-font-besar")
    close_hub()
    # Baris tetap bisa diklik nyata pada font besar.
    open_settings_row("Bahasa tampilan (Indonesia/English)")
    wait_for("dialog Bahasa dari 360dp", contains="Bahasa tampilan")
    node, _ = wait_for("tombol Tutup Bahasa 360dp", text="Tutup")
    tap_node(node)
    adb("shell", "wm", "density", "reset")
    adb("shell", "settings", "put", "system", "font_scale", "1.0")
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    assert chat_open(), "chat normal lagi tidak terbuka"
    print("[ok] 360dp + font besar: teks utuh, semua tab bisa diklik",
          flush=True)

    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Email login", text="Email login")
    tap_node(node)
    wait_for("dialog Email login", text="Email login")
    wait_for("dialog email menyebut password tidak disimpan",
             contains="Password tidak pernah")
    screenshot("email-dialog")
    xml = dump_ui()
    edit = find(xml, cls="EditText")
    assert edit is not None, "field email tidak ketemu"
    tap_node(edit)
    type_slow("tes@example.com")
    time.sleep(1)
    # Verifikasi isi field; ulangi sekali bila emulator salah ketik.
    xml = dump_ui()
    edit = find(xml, cls="EditText")
    if edit is None or edit.get("text", "") != "tes@example.com":
        adb("shell", "input", "keycombination", "113", "29")  # Ctrl+A
        time.sleep(0.5)
        type_slow("tes@example.com")
        time.sleep(1)
    adb("shell", "input", "keyevent", "4")  # BACK: sembunyikan keyboard
    time.sleep(1)
    node, _ = wait_for("tombol Simpan email", text="Simpan")
    tap_node(node)
    time.sleep(1.5)
    # Email tersimpan tampil di judul menu akun aktif.
    tap_desc("Menu akun Akun 2")
    wait_for("email tampil di menu akun", contains="tes@example.com")
    screenshot("email-saved")
    node, _ = wait_for("tombol Batal menu akun", text="Batal")
    tap_node(node)
    print("[ok] email login per akun tersimpan", flush=True)

    # --- pembaruan: dialog, cek manual jujur, notifikasi berkala ---
    adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS")
    open_settings_row("Pembaruan aplikasi")
    wait_for("dialog Pembaruan versi saat ini", contains="Versi saat ini:")
    wait_for("dialog Pembaruan repo publik", contains="moccalatte/muse-deck")
    screenshot("updates-dialog")
    node, _ = wait_for("notifikasi berkala mati", contains="Notifikasi berkala")
    tap_node(node)
    wait_for("notifikasi berkala nyala", contains="Notifikasi berkala")
    xml = dump_ui()
    assert "✓" in xml, "tanda nyala notifikasi berkala tidak tampil"
    node, _ = wait_for("notifikasi berkala (matikan lagi)",
                       contains="Notifikasi berkala")
    tap_node(node)
    wait_for("dialog pembaruan lagi", contains="Versi saat ini:")
    node, _ = wait_for("tombol Periksa sekarang", text="Periksa sekarang")
    tap_node(node)
    # Repo publik: terbaru/versi baru, atau jujur tidak bisa diakses
    # saat jaringan emulator gagal. Tidak boleh crash dan tidak
    # boleh mengklaim terbaru palsu dari kegagalan akses.
    deadline = time.time() + 40
    outcome = None
    while time.time() < deadline:
        xml = dump_ui()
        if dismiss_anr(xml):
            continue
        for marker in ("tidak bisa diakses", "Sudah versi terbaru",
                       "tersedia", "gagal karena jaringan",
                       "Belum ada rilis"):
            if marker in xml:
                outcome = marker
                break
        if outcome:
            break
        time.sleep(1.5)
    assert outcome, "hasil cek pembaruan tidak tampil"
    print(f"[ok] cek pembaruan manual jujur: {outcome}", flush=True)
    screenshot("update-check-result")
    if outcome == "tersedia":
        node, _ = wait_for("tombol Lewati versi ini",
                           text="Lewati versi ini")
        tap_node(node)
        print("[ok] Lewati versi ini jalan", flush=True)
    else:
        node, _ = wait_for("tombol Tutup hasil pembaruan", text="Tutup")
        tap_node(node)

    # --- diagnostik: laporan tampil tanpa email akun ---
    open_settings_row("Diagnostik (laporan untuk dibagikan)")
    wait_for("laporan diagnostik versi", contains="Versi aplikasi:")
    xml = dump_ui()
    assert "tes@example.com" not in xml, \
        "email akun bocor ke laporan diagnostik"
    screenshot("diagnostics-dialog")
    node, _ = wait_for("tombol Tutup diagnostik", text="Tutup")
    tap_node(node)
    print("[ok] diagnostik tampil, tanpa email akun", flush=True)
    assert_no_crash()

    # --- info akun: sesi + kuota jujur tidak dikarang ---
    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Info akun", text="Info akun")
    tap_node(node)
    wait_for("info sesi jujur", contains="diketahui")
    wait_for("info kuota jujur", contains="Kuota/kredit: tidak ditampilkan")
    screenshot("account-info")
    node, _ = wait_for("tombol Tutup info", text="Tutup")
    tap_node(node)
    print("[ok] info akun jujur soal kuota", flush=True)

    # --- cookie sesi: impor terenkripsi, status, hapus ---
    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Cookie sesi", text="Cookie sesi")
    tap_node(node)
    wait_for("peringatan cookie kunci masuk", contains="setara kunci masuk")
    wait_for("cookie awal 0", contains="0 cookie tersimpan")
    screenshot("cookie-dialog")
    node, _ = wait_for("tombol Impor cookie",
                       text="Impor / perbarui cookie")
    tap_node(node)
    wait_for("dialog Impor cookie", text="Impor cookie sesi")
    xml = dump_ui()
    edit = find(xml, cls="EditText")
    assert edit is not None, "field cookie tidak ketemu"
    tap_node(edit)
    type_slow("sesi=abc123")
    time.sleep(1)
    adb("shell", "input", "keyevent", "4")  # BACK: sembunyikan keyboard
    time.sleep(1)
    node, _ = wait_for("tombol Simpan terenkripsi",
                       text="Simpan terenkripsi")
    tap_node(node)
    time.sleep(2)
    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Cookie sesi (tersimpan)", text="Cookie sesi")
    tap_node(node)
    wait_for("cookie tersimpan 1", contains="1 cookie tersimpan")
    xml = dump_ui()
    assert "abc123" not in xml, "nilai cookie tampil di UI"
    screenshot("cookie-stored")
    node, _ = wait_for("tombol Hapus cookie",
                       text="Hapus cookie tersimpan")
    tap_node(node)
    time.sleep(1.5)
    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Cookie sesi (dihapus)", text="Cookie sesi")
    tap_node(node)
    wait_for("cookie kembali 0", contains="0 cookie tersimpan")
    node, _ = wait_for("tombol Tutup cookie", text="Tutup")
    tap_node(node)
    print("[ok] cookie impor/status/hapus, nilai tidak tampil", flush=True)

    # --- layar File: folder bawaan tampil ---
    open_files()
    wait_for("folder bawaan Downloads", contains="Folder bawaan: Downloads")
    screenshot("files-page")
    print("[ok] layar File tampil", flush=True)
    open_chat()

    # --- notifikasi peristiwa: toggle suara ---
    open_settings_row("Notifikasi VPN, download, agent, pesan room")
    wait_for("dialog Notifikasi", contains="Notifikasi sistem")
    node, _ = wait_for("toggle suara", contains="Suara notifikasi")
    tap_node(node)
    wait_for("dialog notifikasi lagi", contains="Notifikasi sistem")
    xml = dump_ui()
    # VPN + download bawaan nyala, suara baru dinyalakan: 3 tanda.
    assert xml.count("✓") >= 3, "tanda toggle notifikasi tidak lengkap"
    screenshot("notifications-dialog")
    node, _ = wait_for("toggle suara (matikan)", contains="Suara notifikasi")
    tap_node(node)
    wait_for("dialog notifikasi akhir", contains="Notifikasi sistem")
    node, _ = wait_for("tombol Tutup notifikasi", text="Tutup")
    tap_node(node)
    print("[ok] toggle notifikasi peristiwa + suara jalan", flush=True)
    assert_no_crash()

    # --- autofill email di halaman uji (origin muse.ai, debug) ---
    launch_autofill_test()
    result = wait_test_result(contains="autofill=")
    screenshot("autofill-result")
    assert "autofill=email-filled" in result, \
        f"email tidak terisi otomatis: {result}"
    assert "password=empty" in result, \
        f"field password ikut terisi: {result}"
    # Halaman form login = status akun "Belum login", bukan
    # "Sudah login" (bug HP fisik).
    open_hub()
    wait_for("status Belum login di form login", text="Belum login · baru saja",
             timeout=15)
    screenshot("hub-login-status-belum-login")
    close_hub()
    print("[ok] autofill email terisi, password kosong", flush=True)
    assert_no_crash()

    # --- artifact-like: render/tombol/storage/download/permission ---
    # Akun 2: storage fresh, lalu Akun 1 juga fresh
    # (isolasi per akun), kembali Akun 2 existing (persisten).
    tap_account_row("Akun 2")
    launch_artifact_test()
    result = wait_test_result(contains="artifact=")
    screenshot("artifact-result")
    for marker in ("artifact=render-ok", "button=clicked",
                   "storage=fresh", "download-link=present",
                   "external-link=present", "rtc=blocked",
                   "route=direct"):
        assert marker in result, f"artifact {marker} gagal: {result}"
    assert "perm=prompt" in result or "perm=granted" in result, \
        f"permission query artifact aneh: {result}"
    print(f"[ok] artifact render/tombol/permission/route: {result}",
          flush=True)
    wait_for("download artifact dimulai",
             contains="download-started:artifact-download.txt", timeout=20)
    print("[ok] artifact download listener jalan", flush=True)
    # Download media fatal: file NYATA di folder Downloads dengan
    # nama+ekstensi benar, magic bytes cocok, duplikat tidak menimpa,
    # nama generik tidak jadi download.bin.
    expected_media = {
        "artifact-download.txt": b"artifact",
        "muse-test-photo.png": b"\x89PNG",
        "muse-test-photo (1).png": b"\x89PNG",
        "muse-test-photo.jpg": b"\xff\xd8\xff",
        "muse-test-video.mp4": b"ftyp",
        "muse-test-doc.pdf": b"%PDF-",
        "muse-test-archive.zip": b"PK\x03\x04",
        "muse-test-audio.wav": b"RIFF",
        "muse-test-notes.txt": b"catatan",
        "muse-test-data.json": b'{"muse"',
        "muse-test-table.csv": b"nama,nilai",
        "muse-test-artifact.html": b"<!doctype html>",
        "Card final Kaggle.png": b"\x89PNG",
    }
    # Foto -> Pictures/Muse Deck, video -> Movies/Muse Deck
    # (Galeri), file lain -> Downloads.
    def media_dir(name):
        if name.endswith((".png", ".jpg")):
            return "/sdcard/Pictures/Muse Deck"
        if name.endswith(".mp4"):
            return "/sdcard/Movies/Muse Deck"
        return "/sdcard/Download"
    deadline = time.time() + 90
    names = set()
    generic = []
    while time.time() < deadline:
        names = set()
        for folder in ("/sdcard/Download",
                       "/sdcard/Pictures/Muse Deck",
                       "/sdcard/Movies/Muse Deck"):
            listing = adb("shell", f"ls '{folder}' 2>/dev/null")
            names.update(listing.splitlines())
        generic = [n for n in names
                   if n.startswith("muse-image-") and n.endswith(".png")]
        if all(name in names for name in expected_media) and generic:
            break
        time.sleep(3)
    assert "download.bin" not in names, \
        f"download.bin muncul: {sorted(names)}"
    generic = sorted(generic)
    assert generic, f"nama generik tidak jadi muse-image-*.png: {sorted(names)}"
    expected_media[generic[0]] = b"\x89PNG"
    dl_dir = os.path.join(OUT, "downloads")
    os.makedirs(dl_dir, exist_ok=True)
    for name, magic in sorted(expected_media.items()):
        assert name in names, \
            f"file download {name} tidak ada: {sorted(names)}"
        local = os.path.join(dl_dir, name)
        adb("pull", f"{media_dir(name)}/{name}", local)
        with open(local, "rb") as fh:
            head = fh.read(16)
        size = os.path.getsize(local)
        assert size > 0, f"{name} kosong"
        if name.endswith(".mp4"):
            assert head[4:8] == magic, f"{name} magic salah: {head!r}"
        else:
            assert head.startswith(magic), \
                f"{name} magic salah: {head!r}"
        print(f"[ok] download {name} di {media_dir(name)}: "
              f"{size} byte, magic={head[:8].hex()}", flush=True)
    screenshot("download-media-selesai")
    print("[ok] download matriks terbukti: foto/video di Galeri "
          "(Pictures/Movies Muse Deck), file lain di Downloads, "
          "tanpa download.bin, tanpa overwrite", flush=True)

    # Layar File: file terakhir tampil, bisa Buka/Bagikan.
    open_files()
    wait_for("unduhan terakhir tampil",
             contains="muse-test-artifact.html", timeout=15)
    screenshot("downloads-recent-list")
    node, _ = wait_for("file unduhan terakhir",
                       contains="muse-test-artifact.html")
    tap_node(node)
    wait_for("pilihan Buka/Bagikan", text="Bagikan…", timeout=15)
    screenshot("downloads-open-share")
    node, _ = wait_for("tombol Batal buka/bagikan", text="Batal")
    tap_node(node)
    print("[ok] layar File: file terakhir + Buka/Bagikan tampil",
          flush=True)

    tap_account_row("Akun 1")
    launch_artifact_test()
    result = wait_test_result(contains="artifact=")
    assert "storage=fresh" in result, \
        f"storage artifact tidak terisolasi per akun: {result}"
    print("[ok] artifact storage terisolasi per akun", flush=True)
    tap_account_row("Akun 2")
    launch_artifact_test()
    result = wait_test_result(contains="artifact=")
    assert "storage=existing" in result, \
        f"storage artifact akun tidak persisten: {result}"
    print("[ok] artifact storage persisten di akun yang sama", flush=True)
    assert_no_crash()

    # --- tautan eksternal: ketuk link keluar -> browser sistem ---
    # Halaman akun tidak boleh berpindah; sesudah Back, artifact
    # yang sama harus tampil lagi.
    node, _ = wait_for("link keluar artifact", text="Link keluar",
                       timeout=15)
    tap_node(node)
    deadline = time.time() + 30
    foreground = ""
    while time.time() < deadline:
        foreground = adb("shell", "dumpsys", "window", "windows")
        if "example.com" in foreground or "chrome" in foreground.lower() \
                or "browser" in foreground.lower():
            break
        time.sleep(2)
    screenshot("external-link-browser")
    assert ("example.com" in foreground
            or "chrome" in foreground.lower()
            or "browser" in foreground.lower()), \
        "link eksternal tidak membuka browser sistem"
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    time.sleep(2)
    wait_for("kembali ke halaman akun", text="Link keluar", timeout=15)
    print("[ok] link eksternal membuka browser sistem, "
          "halaman akun utuh", flush=True)

    # --- tidurkan akun: WebView mati, sesi tetap, bangun lagi ---
    # Akun aktif Akun 2 sesudah artifact. Switch On/Off di baris
    # akun + status "Tidur (hemat RAM)" adalah penandanya.
    tap_desc("Menu akun Akun 2")
    node, _ = wait_for("menu Tidurkan akun",
                       text="Tidurkan akun (hemat RAM)")
    tap_node(node)
    open_hub()
    wait_for("status Akun 2 tidur", contains="Tidur (hemat RAM)")
    wait_for("switch Off tampil", text="Off")
    screenshot("hub-account-sleeping")
    print("[ok] tidurkan akun: status tidur + switch Off", flush=True)
    # Ketuk baris akun tidur = bangun + pindah ke akun itu, hub tutup.
    tap_account_row("Akun 2")
    assert not hub_open(), "memilih akun harus kembali ke Chat"
    assert chat_open(), "memilih akun harus membuka Chat"
    open_hub()
    wait_for("ketuk baris tidur membangunkan", text="On")
    screenshot("hub-account-woken")
    print("[ok] ketuk baris tidur membangunkan akun", flush=True)
    # Switch On/Off di baris akun diklik langsung (bukan lewat menu).
    switches = account_awake_switches(dump_ui())
    assert len(switches) >= 2, "switch On akun tidak ketemu"
    tap_node(switches[1], x_frac=0.85)
    wait_for("switch Off menidurkan Akun 2", contains="Tidur (hemat RAM)")
    screenshot("hub-account-switch-off")
    tap_account_row("Akun 2")
    open_hub()
    wait_for("Akun 2 bangun lagi", text="On")
    close_hub()
    print("[ok] switch On/Off baris akun bisa diklik langsung", flush=True)
    assert_no_crash()

    # --- izin mikrofon: dialog aplikasi -> selalu izinkan -> izin Android ---
    launch_media_test()
    wait_for("dialog Izinkan mikrofon", contains="Izinkan mikrofon?")
    wait_for("dialog menyebut akun + host", contains="muse.ai meminta akses mikrofon")
    screenshot("mic-permission-dialog")
    node, _ = wait_for("pilihan selalu izinkan",
                       text="Selalu izinkan untuk akun ini")
    tap_node(node)
    # Dialog runtime Android (RECORD_AUDIO) sesudah persetujuan aplikasi.
    runtime_btn = None
    for _ in range(20):
        xml = dump_ui()
        if dismiss_anr(xml):
            continue
        for label in ("While using the app", "Allow", "Izinkan"):
            runtime_btn = find(xml, text=label)
            if runtime_btn is not None:
                break
        if runtime_btn is not None:
            break
        if find(xml, contains="HASIL TES:") is not None and \
                "menunggu" not in xml:
            break
        time.sleep(1.5)
    screenshot("mic-runtime-permission")
    if runtime_btn is not None:
        tap_node(runtime_btn)
        print("[ok] izin mikrofon Android disetujui", flush=True)
    else:
        print("[info] dialog izin Android tidak tampil "
              "(mungkin sudah pernah disetujui)", flush=True)
    result = wait_test_result()
    screenshot("mic-test-result")
    # Grant tidak boleh berakhir NotAllowedError. Emulator tanpa mic
    # fisik boleh menjawab NotFound/NotReadable (perangkat tidak ada);
    # itu batas emulator, bukan penolakan izin.
    assert "NotAllowedError" not in result, f"mikrofon tetap ditolak: {result}"
    assert "RTC diblokir" in result, f"RTCPeerConnection tidak diblokir: {result}"
    assert "perm=prompt" in result, f"permissions.query bukan prompt: {result}"
    print("[ok] dialog mic -> grant, RTC tetap diblokir, query=prompt",
          flush=True)

    # --- persistensi: restart -> izin tersimpan tampil di Privasi ---
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    open_settings_row("Privasi halaman: timezone, bahasa, lokasi, mic/kamera")
    node, _ = wait_for("izin tersimpan (1)",
                       contains="Izin mikrofon/kamera tersimpan (1)")
    tap_node(node)
    wait_for("entri mikrofon selalu izinkan",
             contains="Mikrofon: selalu izinkan")
    screenshot("mic-saved-permission")
    print("[ok] izin selalu persisten setelah restart", flush=True)

    # --- cabut izin -> dialog harus muncul lagi -> blokir ---
    node, _ = wait_for("entri izin untuk dicabut",
                       contains="Mikrofon: selalu izinkan")
    tap_node(node)
    node, _ = wait_for("tombol cabut izin",
                       text="Cabut izin (tanya lagi nanti)")
    tap_node(node)
    wait_for("izin kosong setelah dicabut",
             contains="Belum ada izin tersimpan")
    screenshot("mic-permission-revoked")
    node, _ = wait_for("tombol Tutup daftar izin", text="Tutup")
    tap_node(node)

    launch_media_test()
    wait_for("dialog mic muncul lagi setelah dicabut",
             contains="Izinkan mikrofon?")
    screenshot("mic-dialog-after-revoke")
    node, _ = wait_for("pilihan Blokir", text="Blokir")
    tap_node(node)
    result = wait_test_result()
    screenshot("mic-blocked-result")
    assert "NotAllowedError" in result, f"blokir tidak menolak: {result}"
    assert "RTC diblokir" in result, f"RTC tidak diblokir: {result}"
    print("[ok] cabut -> tanya lagi -> blokir menolak getUserMedia",
          flush=True)

    # --- keputusan blokir persisten setelah restart ---
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    open_settings_row("Privasi halaman: timezone, bahasa, lokasi, mic/kamera")
    node, _ = wait_for("izin tersimpan (1) blokir",
                       contains="Izin mikrofon/kamera tersimpan (1)")
    tap_node(node)
    wait_for("entri mikrofon diblokir", contains="Mikrofon: diblokir")
    screenshot("mic-blocked-saved")
    print("[ok] keputusan blokir persisten setelah restart", flush=True)

    # --- tema gelap: chat + Privasi + Akun tetap terbaca ---
    adb("shell", "cmd", "uimode", "night", "yes")
    adb("shell", "am", "force-stop", PKG)
    time.sleep(1)
    launch()
    assert chat_open(), "chat tema gelap tidak terbuka"
    screenshot("main-dark")
    open_privacy()
    wait_for("privasi tema gelap", contains="Fail-closed")
    screenshot("privacy-dark")
    open_hub()
    wait_for("akun tema gelap", text="Akun (2)")
    xml = dump_ui()
    assert find(xml, text="Ringkas") is None
    screenshot("accounts-dark")
    close_hub()
    adb("shell", "cmd", "uimode", "night", "no")
    print("[ok] tema gelap: chat + Privasi + Akun tampil", flush=True)

    # --- QA: 11 akun, nama panjang, campuran On/Off ---
    for n in range(3, 12):
        open_hub()
        node, _ = wait_for(f"+ Tambah akun di hub ke-{n}",
                           text="+ Tambah akun")
        tap_node(node)
        wait_for(f"dialog Tambah akun ke-{n}", text="Tambah akun")
        node, _ = wait_for(f"tombol Tambah ke-{n}", text="Tambah")
        tap_node(node)
        wait_for(f"akun aktif Akun {n}", text=f"Akun {n}")
        assert not hub_open(), "tambah akun harus menutup hub"
    open_hub()
    wait_for("11 akun di hub", text="Akun (11)")
    wait_for("chip Semua 11", text="Semua 11")
    screenshot("hub-11-accounts-top")
    node = scroll_hub_until(text="Akun 11")
    screenshot("hub-11-accounts-scrolled")
    wait_for("+ Tambah akun tetap di bawah hub", text="+ Tambah akun")
    print("[ok] 11 akun: hub scroll rapi sampai Akun 11",
          flush=True)
    close_hub()
    # Badge tab Akun = 11, Privasi/Setelan tetap langsung
    # terjangkau walau akun banyak.
    xml = dump_ui()
    assert find(xml, text="11") is not None, \
        "badge jumlah akun 11 tidak tampil di tab Akun"
    open_privacy()
    wait_for("Privasi terjangkau sesudah 11 akun",
             text="Impor file .conf")
    screenshot("privacy-11-accounts")
    print("[ok] 11 akun: badge tab + Privasi terjangkau", flush=True)
    open_chat()
    screenshot("main-11-accounts")
    wait_for("webview area tetap ada (header)", desc="Muat ulang halaman")
    # Ganti nama akun aktif jadi sangat panjang lewat menu ...
    # di baris hub (buka hub dulu, scroll daftar hub).
    node = scroll_hub_until(desc="Menu akun Akun 11")
    tap_node(node)
    node, _ = wait_for("menu Ganti nama akun", text="Ganti nama akun")
    tap_node(node)
    wait_for("dialog Ganti nama akun", text="Ganti nama akun")
    xml = dump_ui()
    edit = find(xml, cls="EditText")
    assert edit is not None, "field nama tidak ketemu"
    tap_node(edit)
    adb("shell", "input", "keycombination", "113", "29")  # Ctrl+A
    time.sleep(0.5)
    type_slow("Akun_Kerja_Utama_Sangat_Panjang_Sekali_2026")
    adb("shell", "input", "keyevent", "4")
    time.sleep(1)
    node, _ = wait_for("tombol Simpan nama", text="Simpan")
    tap_node(node)
    time.sleep(1)
    close_hub()  # menu akun tidak menutup Akun; header di Chat
    wait_for("nama panjang di header chat",
             contains="Akun_Kerja_Utama_Sangat_Panjang")
    assert_within_screen(dump_ui(), "header chat nama panjang")
    screenshot("main-long-account-name")
    print("[ok] nama akun sangat panjang tidak keluar layar", flush=True)
    # Campuran On/Off: tidurkan dua akun pertama dari layar Akun.
    open_hub()
    switches = account_awake_switches(dump_ui())
    assert len(switches) >= 2, "switch akun untuk campuran On/Off"
    tap_node(switches[1], x_frac=0.85)
    time.sleep(1)
    switches = account_awake_switches(dump_ui())
    tap_node(switches[0], x_frac=0.85)
    wait_for("status tidur campuran", contains="Tidur (hemat RAM)")
    wait_for("switch Off campuran", text="Off")
    wait_for("switch On campuran", text="On")
    screenshot("hub-mixed-on-off")
    print("[ok] campuran On/Off di daftar 11 akun", flush=True)
    close_hub()

    # --- QA: rotasi landscape ---
    adb("shell", "settings", "put", "system", "accelerometer_rotation", "0")
    adb("shell", "settings", "put", "system", "user_rotation", "1")
    time.sleep(3)
    assert chat_open(), "chat landscape tidak terbuka"
    screenshot("main-landscape")
    open_privacy()
    screenshot("privacy-landscape")
    open_hub()
    wait_for("akun landscape", contains="Akun (11)")
    screenshot("accounts-landscape")
    close_hub()
    adb("shell", "settings", "put", "system", "user_rotation", "0")
    # Tetap kunci portrait: sensor emulator bisa memutar balik ke
    # landscape dan mengacaukan koordinat scroll berikutnya.
    time.sleep(3)
    assert chat_open(), "kembali portrait harus di Chat"
    print("[ok] rotasi landscape + Privasi + Akun, kembali portrait",
          flush=True)

    # --- QA: hapus akun AKTIF saat layar Akun terbuka ---
    node = scroll_hub_until(
        # Nama tersimpan dipotong sanitizeName ke 40 karakter.
        desc="Menu akun Akun_Kerja_Utama_Sangat_Panjang_Sekali_2")
    tap_node(node)
    node, _ = wait_for("menu Hapus akun", text="Hapus akun")
    tap_node(node)
    wait_for("konfirmasi hapus akun aktif", contains="Hapus akun")
    screenshot("delete-active-account-confirm")
    node, _ = wait_for("tombol Hapus", text="Hapus")
    tap_node(node)
    time.sleep(2)
    xml = dump_ui()
    assert find(xml, contains="Akun_Kerja_Utama") is None, \
        "akun aktif terhapus masih tampil"
    close_hub()
    wait_for("akun pengganti tampil di bar atas", text="Akun 1")
    screenshot("after-delete-active-account")
    print("[ok] hapus akun aktif: fallback akun pertama tampil",
          flush=True)

    # --- QA: tidurkan akun AKTIF dari layar Akun ---
    # Akun 1 sedang tidur (campuran tadi): bangunkan lewat barisnya,
    # lalu tidurkan lagi lewat switch-nya selagi aktif.
    tap_account_row("Akun 1")
    wait_for("Akun 1 aktif sesudah bangun", text="Akun 1")
    open_hub()
    switches = account_awake_switches(dump_ui())
    assert switches, "switch Akun 1 aktif tidak ketemu"
    tap_node(switches[0], x_frac=0.85)
    time.sleep(2)
    xml = dump_ui()
    assert find(xml, text="Akun 1") is not None  # barisnya tetap ada
    screenshot("hub-sleep-active-account")
    close_hub()
    xml = dump_ui()
    top = find(xml, text="Akun 1")
    print("[ok] tidurkan akun aktif dari hub: UI tetap hidup, "
          f"bar atas Akun 1 node={'ada' if top else 'pindah'}",
          flush=True)
    # --- Room & broadcast: halaman full-screen, Save terlihat ---
    tap_tab("Room")
    node, _ = wait_for("tombol Simpan room", contains="Simpan")
    assert node.get("clickable") == "true"
    xml = dump_ui()
    assert find(xml, contains="Supabase") is not None
    assert_within_screen(xml, "halaman Room & broadcast")
    screenshot("room-broadcast-page")
    # Tombol room diklik SUNGGUHAN (tanpa Supabase): tiap klik
    # harus menjawab jujur di banner status, bukan tombol mati.
    # Tes koneksi dengan field kosong:
    node = scroll_overlay_until("Tes koneksi")
    tap_node(node)
    wait_for("room: tes koneksi kosong menjawab",
             contains="Isi Supabase URL dan kuncinya dulu")
    screenshot("room-test-connection-empty")
    # Buat room tanpa judul:
    node = scroll_overlay_until("Buat room")
    tap_node(node)
    scroll_overlay_top()
    wait_for("room: buat tanpa judul menjawab",
             contains="Judul room belum diisi")
    screenshot("room-create-empty-title")
    # Gabung tanpa link undangan: tombolnya di dalam disclosure
    # "Pilihan lanjutan" yang tertutup secara default — buka dulu.
    node = scroll_overlay_until(
        "Pilihan lanjutan — gabung pakai link undangan",
        contains=True)
    tap_node(node)
    node = scroll_overlay_until("Gabung room")
    tap_node(node)
    scroll_overlay_top()
    wait_for("room: gabung tanpa link menjawab",
             contains="Link undangan belum lengkap")
    screenshot("room-join-empty-link")
    print("[ok] tombol room menjawab jujur tanpa Supabase "
          "(tes koneksi/buat/gabung)", flush=True)
    adb("shell", "input", "keyevent", "4")  # Back menutup halaman
    time.sleep(1.5)
    assert chat_open(), "Back dari Room harus kembali ke Chat"
    print("[ok] Room & broadcast full-screen + Simpan + Back",
          flush=True)

    # --- Project: tab sendiri full-screen, buat project,
    # tempel link side chat, side chat baru terlacak+batal ---
    open_projects()
    wait_for("project: judul Project (0)", text="Project (0)")
    wait_for("project: kosong jujur",
             contains="Belum ada project")
    screenshot("projects-page-empty")
    node, _ = wait_for("tombol + Project", text="+ Project")
    tap_node(node)
    wait_for("dialog Project baru", text="Project baru")
    xml = dump_ui()
    edit = find(xml, cls="EditText")
    assert edit is not None, "field nama project tidak ketemu"
    tap_node(edit)
    type_slow("ProyekSmoke")
    time.sleep(0.8)
    adb("shell", "input", "keyevent", "4")  # sembunyikan keyboard
    time.sleep(0.8)
    node, _ = wait_for("tombol Simpan project", text="Simpan")
    tap_node(node)
    wait_for("project: judul Project (1)", text="Project (1)")
    wait_for("project: nama tampil", text="ProyekSmoke")
    wait_for("project: tombol side chat baru",
             text="+ Side chat baru")
    wait_for("project: tombol tempel link", text="Tempel link…")
    screenshot("projects-page-created")
    print("[ok] tab Project sendiri + buat project", flush=True)
    # Tempel link: simpan side chat sungguhan ke project.
    node, _ = wait_for("tombol Tempel link", text="Tempel link…")
    tap_node(node)
    wait_for("dialog Tambah side chat", text="Tambah side chat")
    edits = [n for n in nodes(dump_ui())
             if "EditText" in n.get("class", "")]
    edits.sort(key=lambda n: bounds_center(n)[1])
    assert len(edits) >= 2, "field judul/link side chat kurang"
    tap_node(edits[0])
    type_slow("ChatSmoke")
    time.sleep(0.6)
    edits = [n for n in nodes(dump_ui())
             if "EditText" in n.get("class", "")]
    edits.sort(key=lambda n: bounds_center(n)[1])
    tap_node(edits[1])
    type_slow("https://muse.ai/chat/smoke-1")
    time.sleep(0.8)
    adb("shell", "input", "keyevent", "4")  # sembunyikan keyboard
    time.sleep(0.8)
    screenshot("projects-paste-link-dialog")
    node, _ = wait_for("tombol Simpan side chat", text="Simpan")
    tap_node(node)
    wait_for("side chat tersimpan tampil", text="ChatSmoke")
    screenshot("projects-chat-saved")
    print("[ok] tempel link side chat tersimpan di project",
          flush=True)
    # Cari di halaman Project: cocok + tidak cocok jujur.
    xml = dump_ui()
    search = find(xml, cls="EditText")
    assert search is not None, "kolom cari project tidak ada"
    tap_node(search)
    type_slow("ChatSmoke")
    time.sleep(1.0)
    wait_for("cari project: chat cocok tampil", text="ChatSmoke")
    adb("shell", "input", "keyevent", "4")
    time.sleep(0.8)
    screenshot("projects-search-match")
    # Side chat baru: dialog -> Buka chat baru -> banner
    # pelacakan tampil -> Batalkan pelacakan -> banner hilang.
    # (Tertangkapnya chat asli butuh login muse.ai; aturan
    # capture dibuktikan unit test, di sini klik+ banner nyata.)
    node, _ = wait_for("tombol + Side chat baru",
                       text="+ Side chat baru")
    tap_node(node)
    wait_for("dialog side chat baru",
             contains="Side chat baru di")
    wait_for("dialog side chat: tanpa salin link",
             contains="tanpa menyalin link")
    screenshot("projects-new-side-chat-dialog")
    node, _ = wait_for("tombol Buka chat baru",
                       text="Buka chat baru")
    tap_node(node)
    node, _ = wait_for("banner pelacakan + tombol batal",
                       text="Batalkan pelacakan", timeout=45)
    screenshot("projects-tracking-banner")
    tap_node(node)
    time.sleep(2.0)
    xml = dump_ui()
    assert find(xml, text="Batalkan pelacakan") is None, \
        "banner pelacakan masih tampil sesudah dibatalkan"
    screenshot("projects-tracking-cancelled")
    print("[ok] side chat baru: banner pelacakan + batal nyata",
          flush=True)
    # Project + chat tempel tetap ada sesudah pelacakan batal.
    open_projects()
    wait_for("project tetap Project (1)", text="Project (1)")
    wait_for("chat tempel tetap ada", text="ChatSmoke")
    screenshot("projects-after-tracking-cancel")

    # --- Auto-approve ALL bawaan nyala: menu akun -> dialog
    # status ALL + peringatan DWYOR -> matikan -> nyalakan lagi
    # wajib peringatan pertama -> terima (keadaan bersih: nyala
    # seperti bawaan) ---
    node = scroll_hub_until(desc="Menu akun Akun 1")
    tap_node(node)
    node, _ = wait_for("menu Auto-approve nyala ALL",
                       text="Auto-approve: nyala — ALL (DWYOR)")
    tap_node(node)
    wait_for("dialog auto-approve status ALL",
             contains="Status: Nyala — approve ALL (DWYOR)")
    wait_for("dialog auto-approve: peringatan DWYOR",
             contains="PERINGATAN (DWYOR)")
    screenshot("auto-approve-dialog")
    node, _ = wait_for(
        "saklar auto-approve ALL",
        text="Auto-approve ALL (DWYOR)")
    tap_node(node, x_frac=0.9)  # matikan
    wait_for("toast auto-approve mati",
             contains="Auto-approve mati untuk")
    screenshot("auto-approve-off")
    node, _ = wait_for(
        "saklar auto-approve ALL lagi",
        text="Auto-approve ALL (DWYOR)")
    tap_node(node, x_frac=0.9)  # nyalakan: peringatan dulu
    wait_for("peringatan auto-approve pertama",
             contains="Nyalakan auto-approve untuk")
    screenshot("auto-approve-warning")
    node, _ = wait_for("tombol Saya paham",
                       text="Saya paham — nyalakan")
    tap_node(node)
    wait_for("status auto-approve nyala lagi",
             contains="Status: Nyala — approve ALL (DWYOR)")
    screenshot("auto-approve-on-again")
    adb("shell", "input", "keyevent", "4")  # tutup dialog
    time.sleep(1.0)
    print("[ok] auto-approve ALL: bawaan nyala + mati + peringatan + nyala lagi",
          flush=True)

    assert_no_crash()
    print("EMULATOR TEST LULUS", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"EMULATOR TEST GAGAL: {e}", flush=True)
        save_debug("gagal")
        sys.exit(1)
