package com.musedeck.app

import kotlinx.coroutines.delay
import org.json.JSONObject

/**
 * Akses ke satu halaman Muse milik akun. Di produksi diisi adapter
 * MainActivity (WebView akun yang dibangunkan); di unit test diisi fake.
 */
interface SpacePageHost {
    /** Pastikan WebView akun ada dan halamannya siap dipakai. */
    suspend fun prepare(accountId: String): Boolean

    /** Jalankan JS di halaman akun; null bila tidak ada jawaban. */
    suspend fun eval(accountId: String, script: String): String?
}

/**
 * Dispatch satu giliran ke satu akun Muse: tunggu composer, kirim prompt,
 * tunggu balasan asisten stabil. Port ringkas dari SpaceWebViewBridge
 * muse-multi; semua batas waktu bisa diperkecil untuk unit test.
 */
class SpaceDispatcher(
    private val host: SpacePageHost,
    private val pollMs: Long = 350L,
    private val stabilityMs: Long = 10_000L,
    private val maxWaitMs: Long = 600_000L,
    private val composerTries: Int = 52,
    private val retryDelayMs: Long = 1_000L
) {
    sealed class Outcome {
        data class Reply(val text: String) : Outcome()
        data class Failure(val message: String) : Outcome()
    }

    suspend fun dispatch(
        member: SpaceMember,
        prompt: String,
        onProgress: (String) -> Unit = {}
    ): Outcome {
        if (!host.prepare(member.accountId)) {
            return Outcome.Failure("Gagal menyiapkan WebView untuk ${member.label}")
        }
        onProgress("Membangunkan ${member.label}...")

        var loginHits = 0
        var ready = false
        for (attempt in 0 until composerTries) {
            val probe = evalJson(member.accountId, PROBE_COMPOSER_JS)
            if (probe != null) {
                if (probe.optBoolean("hasComposer", false) &&
                    probe.optBoolean("onMuse", false)
                ) {
                    ready = true
                    break
                }
                if (probe.optBoolean("looksLogin", false)) {
                    loginHits++
                    if (loginHits >= 10) break
                }
            }
            delay(if (attempt < 2) retryDelayMs / 4 else retryDelayMs)
        }
        if (!ready) {
            val msg = if (loginHits >= 10) {
                "${member.label} belum login di muse.ai. Buka tab Akun untuk login dulu."
            } else {
                "Halaman chat ${member.label} belum siap. Coba buka akun sekali lalu ulangi."
            }
            return Outcome.Failure(msg)
        }

        val baseline = evalJson(member.accountId, CAPTURE_BASELINE_JS)
        val baselineAssistant = baseline?.optInt("assistantCount", 0) ?: 0
        val baselineLast = baseline?.optString("lastAssistantText", "") ?: ""

        onProgress("Mengirim ke ${member.label}...")
        val submitted = host.eval(
            member.accountId,
            submitScript(prompt)
        )?.trim('"') == "ok"
        if (!submitted) {
            return Outcome.Failure("Gagal mengirim pesan ke kotak chat ${member.label}.")
        }

        onProgress("${member.label} sedang menjawab...")
        val pollJs = pollScript(baselineAssistant, baselineLast)
        val start = System.currentTimeMillis()
        var lastCandidate = ""
        var lastChanged = start
        var lastGenerating = false
        while (System.currentTimeMillis() - start < maxWaitMs) {
            delay(pollMs)
            val state = evalJson(member.accountId, pollJs) ?: continue
            lastGenerating = state.optBoolean("isGenerating", false)
            val candidate = state.optString("nodeCandidate", "").trim()
                .takeIf { it.length >= 2 && !isNoiseStatus(it, lastGenerating) }
                .orEmpty()
            if (candidate.isEmpty()) continue
            if (candidate != lastCandidate) {
                lastCandidate = candidate
                lastChanged = System.currentTimeMillis()
            } else if (!lastGenerating &&
                System.currentTimeMillis() - lastChanged >= stabilityMs
            ) {
                return Outcome.Reply(cleanReply(lastCandidate))
            }
        }
        if (lastCandidate.isNotEmpty() && !lastGenerating) {
            return Outcome.Reply(cleanReply(lastCandidate))
        }
        return Outcome.Failure("${member.label}: balasan belum terbaca. Cek halaman Muse akun ini.")
    }

    /**
     * Jalankan script di halaman Muse milik akun lewat WebView.
     *
     * Catatan keamanan: ini BUKAN eksekusi kode arbitrer di proses aplikasi
     * (tidak ada eval() Kotlin/Java). Script adalah potongan JS tetap yang
     * ditulis di file ini -- satu-satunya nilai dinamis disisipkan lewat
     * JSONObject.quote dan hanya dibaca kembali sebagai JSON oleh
     * [evalJson]. Halaman target adalah muse.ai milik pengguna sendiri.
     */
    private suspend fun evalJson(accountId: String, script: String): JSONObject? {
        val raw = host.eval(accountId, script) ?: return null
        val text = raw.trim()
        if (text.isEmpty() || text == "null") return null
        val unwrapped = if (text.startsWith("\"") && text.endsWith("\"")) {
            runCatching {
                JSONObject("{\"v\":$text}").getString("v")
            }.getOrNull() ?: return null
        } else {
            text
        }
        return runCatching { JSONObject(unwrapped) }.getOrNull()
    }

    companion object {
        private const val ASSISTANT_NODES =
            "'[data-message-item][data-message-role=\"assistant\"]," +
                "[data-message-author-role=\"assistant\"]," +
                "[data-testid*=\"assistant-message\" i]," +
                "[data-role=\"assistant\"]'"

        private val PROBE_COMPOSER_JS = """
            (function(){try{
              var box=document.querySelector('textarea,[contenteditable="true"]');
              var login=!!document.querySelector('input[type="password"]')||
                /(^|\/)(login|signin|sign-in|auth)(\/|$)/i.test(location.pathname);
              return JSON.stringify({
                hasComposer:!!box,
                looksLogin:login,
                onMuse:location.hostname.indexOf('muse.ai')>=0
              });
            }catch(e){return 'null'}})()
        """.trimIndent()

        private val CAPTURE_BASELINE_JS = """
            (function(){try{
              var nodes=document.querySelectorAll($ASSISTANT_NODES);
              var last=nodes.length?nodes[nodes.length-1]:null;
              return JSON.stringify({
                assistantCount:nodes.length,
                lastAssistantText:last?(last.innerText||''):''
              });
            }catch(e){return 'null'}})()
        """.trimIndent()

        private fun submitScript(prompt: String): String {
            val quoted = JSONObject.quote(prompt)
            return """
                (function(){try{
                  var text=$quoted;
                  var box=document.querySelector('textarea,[contenteditable="true"]');
                  if(!box)return 'no-composer';
                  box.focus();
                  if(box.tagName==='TEXTAREA'){
                    box.value=text;
                    box.dispatchEvent(new Event('input',{bubbles:true}));
                    box.dispatchEvent(new Event('change',{bubbles:true}));
                  }else{
                    document.execCommand('insertText',false,text);
                  }
                  var btn=document.querySelector(
                    'button[type="submit"],[aria-label*="send" i],[data-testid*="send" i]');
                  if(!btn)return 'no-send';
                  btn.click();
                  return 'ok';
                }catch(e){return 'err'}})()
            """.trimIndent()
        }

        private fun pollScript(baselineCount: Int, baselineLast: String): String {
            val lastQuoted = JSONObject.quote(baselineLast)
            return """
                (function(){try{
                  var nodes=document.querySelectorAll($ASSISTANT_NODES);
                  var last=nodes.length?nodes[nodes.length-1]:null;
                  var text=last?(last.innerText||''):'';
                  var generating=!!document.querySelector(
                    '[aria-label*="stop" i],button[data-testid*="stop" i]');
                  var candidateBase=$baselineCount;
                  var candidateLast=$lastQuoted;
                  var candidate=(nodes.length>candidateBase||text!==candidateLast)?text:'';
                  return JSON.stringify({
                    isGenerating:generating,
                    nodeCandidate:candidate
                  });
                }catch(e){return 'null'}})()
            """.trimIndent()
        }

        private fun isNoiseStatus(text: String, generating: Boolean): Boolean {
            val lower = text.trim().lowercase()
            if (!generating) return false
            return lower == "thinking..." || lower == "thinking" ||
                lower == "loading..." || lower == "generating..." ||
                lower == "mengetik..." || lower == "working..." ||
                lower == "running..."
        }

        fun cleanReply(raw: String): String =
            raw.replace("\r\n", "\n").trim().take(20_000)
    }
}
