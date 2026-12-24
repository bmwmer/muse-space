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
     * Daftar id akun yang auto-approve-nya dimatikan per profil
     * (disimpan sebagai teks dipisah koma/baris/titik koma).
     */
    fun parseOffAccounts(raw: String?): Set<String> =
        raw.orEmpty().split(',', '\n', ';')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toSet()

    /**
     * Boleh auto-approve untuk akun ini? Master di Setelan harus nyala
     * dan profil akun tidak ada di daftar mati.
     */
    fun allowedFor(
        master: Boolean,
        offAccounts: Set<String>,
        accountId: String
    ): Boolean = master && accountId !in offAccounts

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
          var PANEL='[data-testid="hatch-status-panel-sliding-surface"]';
          var CARD='[data-testid="hatch-inline-approval-card"], [data-hatch-approval-surface]';
          var DLG='[role="dialog"], [role="alertdialog"], [aria-modal="true"]';
          var ALLOW_ALL=/^(allow all|always allow|allow always|allow everything|allow for all|allow for this chat|allow all (sites|actions|requests)|yes,? allow all|izinkan semua|setujui semua)\b/;
          var ALLOW=/^(allow|allow once|allow this time|allow access|yes,? allow|approve|approve once|accept|setujui|izinkan|terima)\b/;
          var DENY=/^(deny|don'?t allow|do not allow|block|reject|decline|not now|no thanks|cancel|tolak|batalkan|jangan izinkan)\b/;
          var APPROVAL=/(approv|permission|persetujuan|perizinan|proceed|confirm|run anyway|command|tool call|needs? review|tinjauan)/i;
          var UNSAFE=/(microphone|camera|location|geolocation|notification|clipboard|mikrofon|kamera|lokasi|notifikasi|papan klip)/i;
          var CONSENT=/(cookie|consent|privacy policy|gdpr|kuki|persetujuan privasi)/i;
          var now=Date.now();
          var clicked=0;
          var opened=0;
          var lastKind='';
          var lastLabel='';
          var panels=document.querySelectorAll(PANEL);
          function norm(s){return String(s||'').replace(/[\u2018\u2019]/g,"'").replace(/\s+/g,' ').trim().toLowerCase();}
          // Label seperti muse-multi: aria-label/title, teks sr-only, judul
          // SVG, data-testid, baru innerText.
          function labelOf(el){
            var label=(el.getAttribute&&(el.getAttribute('aria-label')||el.title))||'';
            if(!label&&el.querySelector){var sr=el.querySelector('.sr-only, [class*="sr-only"]');if(sr)label=sr.textContent||'';}
            if(!label&&el.querySelector){var st=el.querySelector('svg title');if(st)label=st.textContent||'';}
            if(!label&&el.getAttribute){var tid=el.getAttribute('data-testid');if(tid)label=String(tid).replace(/[-_]+/g,' ');}
            if(!label)label=el.innerText||el.textContent||el.value||'';
            return norm(label);
          }
          // Tolak hanya diklasifikasi, tidak pernah menjadi target klik.
          function classify(l){if(DENY.test(l))return 'deny';if(ALLOW_ALL.test(l))return 'all';if(ALLOW.test(l))return 'once';return null;}
          function visible(el,allowZero){
            if(!el.isConnected)return false;
            if(el.disabled||(el.getAttribute&&el.getAttribute('aria-disabled')==='true'))return false;
            if(!allowZero){var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;}
            var cs=getComputedStyle(el);
            return cs.visibility!=='hidden'&&cs.display!=='none'&&cs.pointerEvents!=='none'&&Number(cs.opacity)>0.05;
          }
          function allButtons(root,out){
            var list=root.querySelectorAll(BTN);
            for(var i=0;i<list.length;i++)out.push(list[i]);
            var nodes=root.querySelectorAll('*');
            for(var n=0;n<nodes.length&&n<4000&&out.length<400;n++){
              if(nodes[n].shadowRoot)allButtons(nodes[n].shadowRoot,out);
            }
            return out;
          }
          function hasDeny(card){
            var bs=allButtons(card,[]);
            if(bs.length>14)return false;
            for(var i=0;i<bs.length;i++){
              if(classify(labelOf(bs[i]))==='deny')return true;
            }
            return false;
          }
          function contextOf(b){
            return {
              card:b.closest?b.closest(CARD):null,
              dlg:b.closest?b.closest(DLG):null,
              panel:b.closest?b.closest(PANEL):null
            };
          }
          function click(el){
            var o={bubbles:true,cancelable:true,composed:true,view:window};
            try{
              el.dispatchEvent(new PointerEvent('pointerdown',o));
              el.dispatchEvent(new MouseEvent('mousedown',o));
              el.dispatchEvent(new PointerEvent('pointerup',o));
              el.dispatchEvent(new MouseEvent('mouseup',o));
            }catch(e){}
            el.click();
          }
          function tryClick(b,allowZero,want){
            if(clicked>=10)return;
            var l=labelOf(b);
            var k=classify(l);
            // Hanya allow/approve yang boleh diklik; tolak & netral lewati.
            if(k!=='all'&&k!=='once')return;
            // Satu sapuan hanya satu jenis: 'all' dulu, 'once' sebagai cadangan.
            if(k!==want)return;
            if(!visible(b,allowZero))return;
            if(b.__museAutoClickedAt&&now-b.__museAutoClickedAt<3000)return;
            var ctx=contextOf(b);
            // Bukti konteks: kartu inline approval, dialog, panel status Muse,
            // atau 5 leluhur (termasuk aria-label) yang menyebut approval.
            var anc=null;
            var node=b.parentElement;
            for(var d=0;node&&d<5;d++,node=node.parentElement){
              var t=(node.innerText||node.textContent||'')+' '+((node.getAttribute&&node.getAttribute('aria-label'))||'');
              if(t.length<1400&&APPROVAL.test(t))anc=node;
            }
            var card=ctx.card||anc||ctx.dlg||ctx.panel;
            if(!card)return;
            var text=(card.innerText||card.textContent||'')+' '+((card.getAttribute&&card.getAttribute('aria-label'))||'');
            if(UNSAFE.test(text)||UNSAFE.test(l))return;
            if(CONSENT.test(text))return;
            // 'all' (always allow) boleh tanpa kata approval; 'once' butuh
            // bukti: kartu inline approval Muse, pasangan tombol tolak, atau
            // dialog/panel yang menyebut approval.
            var dlgText=ctx.dlg?(ctx.dlg.innerText||ctx.dlg.textContent||''):'';
            var panelText=ctx.panel?(ctx.panel.innerText||ctx.panel.textContent||''):'';
            var proven=!!ctx.card||hasDeny(card)||(dlgText&&APPROVAL.test(dlgText))||(panelText&&APPROVAL.test(panelText));
            if(k!=='all'&&!proven)return;
            b.__museAutoClickedAt=now;
            click(b);
            clicked++;
            lastKind=k;
            lastLabel=l.slice(0,80);
          }
          function sweep(want){
            // 1) Panel status geser Muse: tombol boleh berukuran nol
            //    sebelum animasi selesai.
            for(var p=0;p<panels.length&&clicked<${MAX_CLICKS_PER_SCAN};p++){
              var pb=allButtons(panels[p],[]);
              for(var i=0;i<pb.length&&clicked<${MAX_CLICKS_PER_SCAN};i++)tryClick(pb[i],true,want);
            }
            // 2) Seluruh halaman termasuk shadow DOM, kartu inline, dialog.
            var btns=allButtons(document,[]);
            for(var i=0;i<btns.length&&i<400&&clicked<${MAX_CLICKS_PER_SCAN};i++)tryClick(btns[i],false,want);
          }
          // "Always allow" dulu; "Allow once" hanya bila tidak ada yang permanen.
          sweep('all');
          if(clicked===0)sweep('once');
          // 2b) Kartu approval ada tapi terlipat: tombol Allow/Deny
          //     belum tampil sampai kartunya dibuka. Buka lipatannya
          //     (kontrol aria-expanded=false, tombol Review/Details,
          //     atau kartunya sendiri); ini bukan klik approval jadi
          //     tidak dihitung. Scan berikutnya menekan Always allow.
          if(clicked===0){
            var cards=document.querySelectorAll(CARD);
            for(var ci=0;ci<cards.length;ci++){
              var card=cards[ci];
              if(!visible(card,true))continue;
              var cbs=allButtons(card,[]);
              var hasVisible=false;
              for(var cb=0;cb<cbs.length;cb++){
                var ck=classify(labelOf(cbs[cb]));
                if((ck==='all'||ck==='once')&&visible(cbs[cb],false)){hasVisible=true;break;}
              }
              if(hasVisible)continue;
              if(card.__museAutoOpenedAt&&now-card.__museAutoOpenedAt<4000)continue;
              card.__museAutoOpenedAt=now;
              var opener=card.querySelector('[aria-expanded="false"]');
              if(!opener){
                for(var ck2=0;ck2<cbs.length;ck2++){
                  var l2=labelOf(cbs[ck2]);
                  if(/review|detail|show|expand|open|view|lihat|buka|tinjau/.test(l2)){opener=cbs[ck2];break;}
                }
              }
              if(!opener)opener=card;
              click(opener);
              opened=1;
              break;
            }
            // 2c) Varian lain: elemen berlabel approval yang terlipat
            //     (aria-expanded=false) walau bukan CARD.
            if(opened===0){
              var trigs=document.querySelectorAll('[aria-label*="pproval" i][aria-expanded="false"],[aria-label*="ersetujuan" i][aria-expanded="false"],[data-testid*="approval" i][aria-expanded="false"]');
              for(var ti=0;ti<trigs.length;ti++){
                var tg=trigs[ti];
                if(!visible(tg,false))continue;
                if(tg.__museAutoOpenedAt&&now-tg.__museAutoOpenedAt<4000)continue;
                tg.__museAutoOpenedAt=now;
                click(tg);
                opened=1;
                break;
              }
            }
            // 2d) Bar terlipat di atas komposer ("A task needs review  [
            //     Review]"): klik kontrol Review-nya (bukan allow/deny).
            //     Kartu/tombol persetujuan terbuka lalu scan berikutnya
            //     menekan Always allow.
            if(opened===0){
              var revs=allButtons(document,[]);
              var extra=document.querySelectorAll('a,[class*="cursor-pointer"]');
              for(var ex=0;ex<extra.length&&ex<120;ex++)revs.push(extra[ex]);
              for(var rv=0;rv<revs.length;rv++){
                var rb=revs[rv];
                var rl=labelOf(rb);
                if(rl.length>90||!/review|tinjau|lihat/.test(rl))continue;
                if(!visible(rb,false))continue;
                if(rb.__museAutoOpenedAt&&now-rb.__museAutoOpenedAt<4000)continue;
                var anc2=rb.parentElement,ctx2=(rb.innerText||rb.textContent||'');
                for(var d2=0;anc2&&d2<6;d2++,anc2=anc2.parentElement){
                  var t2=(anc2.innerText||anc2.textContent||'');
                  if(t2.length<400)ctx2=t2;
                }
                if(!/needs? (review|approval)|approval (needed|required|pending)|pending review|perlu (ditinjau|persetujuan)|menunggu persetujuan/i.test(ctx2))continue;
                rb.__museAutoOpenedAt=now;
                click(rb);
                opened=1;
                break;
              }
            }
          }
          // 3) Belum ada tombol terlihat & panel approval terlipat: buka
          //    satu baris (Detail / Show more); scan berikutnya (ticker
          //    5 detik) yang mengeklik, supaya hitungan klik tetap jujur.
          if(clicked===0){
            for(var p=0;p<panels.length&&clicked===0;p++){
              var rows=allButtons(panels[p],[]);
              for(var r=0;r<rows.length;r++){
                var row=rows[r];
                if(row.getAttribute&&row.getAttribute('aria-expanded')!=='false')continue;
                if(!/detail|show more|expand|lihat/i.test(labelOf(row)))continue;
                row.click();
                opened=1;
                break;
              }
            }
          }
          return JSON.stringify({n:clicked,k:lastKind,b:lastLabel,o:opened,h:location.hostname});
        }catch(e){return 0}})()
    """.trimIndent()
}
