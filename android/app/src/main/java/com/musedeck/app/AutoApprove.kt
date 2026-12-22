package com.musedeck.app

/**
 * Auto-approve prompt persetujuan Muse di halaman akun.
 *
 * Script dijalankan berkala oleh MainActivity lewat evaluateJavascript
 * pada WebView akun yang bangun. Aturan amannya sama dengan versi
 * desktop (src-tauri/src/autoapprove.js):
 * - hanya host muse.ai,
 * - hanya tombol setujui yang sekartu dengan tombol tolak dan kartunya
 *   menyebut approval,
 * - tidak pernah mengeklik tolak,
 * - melewati prompt mikrofon/kamera/lokasi/notifikasi,
 * - maksimal [MAX_CLICKS_PER_SCAN] klik per pemindaian, jeda 3 detik
 *   per tombol supaya prompt yang terus dirender ulang tidak jadi loop.
 *
 * Mengembalikan jumlah tombol yang diklik (0..[MAX_CLICKS_PER_SCAN]).
 */
object AutoApprove {
    const val MAX_CLICKS_PER_SCAN = 3
    /** Batas approval otomatis per akun dalam jendela bergulir. */
    const val HOURLY_CAP = 20
    const val WINDOW_MS = 60L * 60 * 1000

    /**
     * Jendela bergulir approval otomatis per akun (memori saja).
     * Event yang lebih tua dari [WINDOW_MS] dipangkas, jadi fitur
     * menyala lagi sendiri tanpa restart atau reload.
     */
    class ApprovalWindow {
        private val events = mutableListOf<Long>()

        /** Masih boleh klik sekarang? Event lama dipangkas dulu. */
        fun allowed(nowMs: Long): Boolean {
            prune(nowMs)
            return events.size < HOURLY_CAP
        }

        /** Catat [count] klik; true bila batas tercapai (jeda). */
        fun record(nowMs: Long, count: Int): Boolean {
            repeat(count) { events.add(nowMs) }
            prune(nowMs)
            return events.size >= HOURLY_CAP
        }

        /** Salinan timestamp (dipangkas dulu bila [nowMs] diisi). */
        fun timestamps(nowMs: Long? = null): List<Long> {
            if (nowMs != null) prune(nowMs)
            return events.toList()
        }

        private fun prune(nowMs: Long) {
            // Half-open window [t, t+WINDOW): an event at t expires
            // exactly at t+WINDOW, same rule as the desktop version.
            events.removeAll { it + WINDOW_MS <= nowMs }
        }

        companion object {
            /** Pulihkan dari simpanan; event kedaluwarsa langsung dibuang. */
            fun fromTimestamps(stamps: List<Long>, nowMs: Long): ApprovalWindow =
                ApprovalWindow().apply {
                    events.addAll(stamps.filter { it + WINDOW_MS > nowMs })
                }
        }
    }

    /**
     * Format simpan ringkas: `akunId|ts,ts;akunId2|ts`. Id akun adalah
     * UUID (tanpa `|`/`;`), jadi pemisah ini aman dan bisa diuji murni.
     */
    fun encodeWindows(
        windows: Map<String, ApprovalWindow>,
        nowMs: Long
    ): String = windows.entries
        .mapNotNull { (id, window) ->
            val stamps = window.timestamps(nowMs)
            if (stamps.isEmpty()) null else id + "|" + stamps.joinToString(",")
        }
        .joinToString(";")

    fun decodeWindows(
        raw: String?,
        nowMs: Long
    ): MutableMap<String, ApprovalWindow> {
        val out = mutableMapOf<String, ApprovalWindow>()
        if (raw.isNullOrBlank()) return out
        for (part in raw.split(";")) {
            val sep = part.indexOf('|')
            if (sep <= 0) continue
            val id = part.substring(0, sep)
            val stamps = part.substring(sep + 1)
                .split(",")
                .mapNotNull { it.toLongOrNull() }
            if (stamps.isEmpty()) continue
            out[id] = ApprovalWindow.fromTimestamps(stamps, nowMs)
        }
        return out
    }

    fun scanScript(): String = """
        (function(){try{
          var host=location.hostname.toLowerCase();
          if(!(host==='muse.ai'||host.endsWith('.muse.ai')))return 0;
          var BTN='button, [role="button"], input[type="button"], input[type="submit"]';
          var ALLOW_ALL=/^(allow all|always allow|allow always|allow everything|allow for all|allow for this chat|allow all (sites|actions|requests)|yes,? allow all|izinkan semua|setujui semua)\b/;
          var ALLOW=/^(allow|allow once|allow this time|allow access|yes,? allow|approve|approve once|accept|setujui|izinkan|terima)\b/;
          var DENY=/^(deny|don'?t allow|do not allow|block|reject|decline|not now|no thanks|cancel|tolak|batalkan|jangan izinkan)\b/;
          // Kartu approval Muse asli hanya berlabel Allow/Deny tanpa kata
          // "approval", jadi label allow yang persis sudah cukup bila
          // sibling tolak dan cek keamanan lain setuju.
          var EXACT=/^(approve|approve once|allow|allow once|accept|approve all|allow all|accept all|izinkan|setujui|terima)$/;
          var APPROVAL=/(approv|permission|persetujuan|perizinan|proceed|confirm|run anyway|command|tool call)/i;
          var UNSAFE=/(microphone|camera|location|geolocation|notification|clipboard|mikrofon|kamera|lokasi|notifikasi|papan klip)/i;
          // Banner cookie juga memasangkan Accept dengan Reject: jangan disentuh.
          var CONSENT=/(cookie|consent|privacy policy|gdpr|kuki|persetujuan privasi)/i;
          function norm(s){return String(s||'').replace(/[\u2018\u2019]/g,"'").replace(/\s+/g,' ').trim().toLowerCase();}
          function labelOf(el){var raw=(el.getAttribute&&(el.getAttribute('aria-label')||el.title))||'';if(!raw)raw=el.innerText||el.textContent||el.value||'';return norm(raw);}
          function visible(el){if(!el.isConnected)return false;if(el.disabled||el.getAttribute('aria-disabled')==='true')return false;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;var cs=getComputedStyle(el);return cs.visibility!=='hidden'&&cs.display!=='none'&&cs.pointerEvents!=='none'&&Number(cs.opacity)>0.05;}
          function classify(b){var l=labelOf(b);if(!l||l.length>60)return null;if(ALLOW_ALL.test(l))return 'all';if(ALLOW.test(l))return 'once';if(DENY.test(l))return 'deny';return null;}
          function allButtons(root,out){var list=root.querySelectorAll(BTN);for(var i=0;i<list.length;i++)out.push(list[i]);var nodes=root.querySelectorAll('*');for(var n=0;n<nodes.length&&n<4000&&out.length<400;n++){if(nodes[n].shadowRoot)allButtons(nodes[n].shadowRoot,out);}return out;}
          function findCard(btn){var node=btn.parentElement;for(var d=0;node&&d<10;d++,node=node.parentElement){if(node===document.body||node===document.documentElement)return null;var bs=allButtons(node,[]);if(bs.length>12)return null;for(var i=0;i<bs.length;i++){if(bs[i]!==btn&&classify(bs[i])==='deny')return node;}}return null;}
          function click(el){var o={bubbles:true,cancelable:true,composed:true,view:window};try{el.dispatchEvent(new PointerEvent('pointerdown',o));el.dispatchEvent(new MouseEvent('mousedown',o));el.dispatchEvent(new PointerEvent('pointerup',o));el.dispatchEvent(new MouseEvent('mouseup',o));}catch(e){}el.click();}
          var now=Date.now();var n=0;var btns=allButtons(document,[]);
          for(var i=0;i<btns.length&&i<400&&n<$MAX_CLICKS_PER_SCAN;i++){
            var b=btns[i];if(!visible(b))continue;
            var k=classify(b);if(k!=='all'&&k!=='once')continue;
            if(b.__museAutoClickedAt&&now-b.__museAutoClickedAt<3000)continue;
            var card=findCard(b);if(!card)continue;
            var text=(card.innerText||'')+' '+(card.getAttribute('aria-label')||'');
            if(UNSAFE.test(text))continue;
            if(CONSENT.test(text))continue;
            var dlg=b.closest?b.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]'):null;
            var dtext=dlg?dlg.innerText||'':'';
            // "Always allow"-style = consent permanen, tidak perlu kata
            // approval tambahan; tombol sekali-klik tetap butuh bukti.
            if(k!=='all'&&!APPROVAL.test(text)&&!APPROVAL.test(dtext)&&!EXACT.test(labelOf(b)))continue;
            b.__museAutoClickedAt=now;click(b);n++;
          }
          return n;
        }catch(e){return 0}})()
    """.trimIndent()
}
