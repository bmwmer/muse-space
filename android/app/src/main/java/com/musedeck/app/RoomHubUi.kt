package com.musedeck.app

/**
 * Pure logic for the room hub UI (roomy bubbles, mention
 * autocomplete, create-room account checklist, auto-invite).
 * Kept Android-free so it is unit-testable on the JVM; the
 * views live in MainActivity's RoomPage.
 */

/**
 * Per-agent accent palette. Dark enough for white initials and
 * for the small sender label on both light and dark bubbles.
 * Original palette for this app; index is a stable hash of the
 * member name so an agent keeps its colour across rooms.
 */
val AGENT_ACCENT_HEX = listOf(
    "#0071e3", "#248a3d", "#c93400", "#8944ab",
    "#d70015", "#0277bd", "#b25000", "#00838f",
    "#7d2ae8", "#1d7a4f", "#a85b00", "#0a64d8"
)

fun agentAccentIndex(name: String): Int =
    avatarColorIndex(name, AGENT_ACCENT_HEX.size)

fun agentAccentHex(name: String): String =
    AGENT_ACCENT_HEX[agentAccentIndex(name)]

/** One in-progress @mention being typed in the composer. */
data class MentionQuery(val start: Int, val query: String)

/**
 * The @mention token ending at [cursor], or null. The @ must
 * start the text or follow whitespace, so an email-like
 * "a@b" or a finished "@name " never pops the picker, and the
 * query is member-name characters only (no spaces).
 */
fun mentionQueryAt(text: String, cursor: Int): MentionQuery? {
    val end = cursor.coerceIn(0, text.length)
    var i = end - 1
    while (i >= 0 && isMentionChar(text[i])) i--
    if (i < 0 || text[i] != '@') return null
    if (i > 0 && !text[i - 1].isWhitespace()) return null
    return MentionQuery(i, text.substring(i + 1, end))
}

private fun isMentionChar(ch: Char): Boolean =
    ch.isLetterOrDigit() || ch == '_' || ch == '.' || ch == '-'

/**
 * Candidates for [query]: prefix matches first, then contains,
 * case-insensitive, capped. [names] should already exclude the
 * user themself and revoked members; "all" is just a name the
 * caller may include for the room channel.
 */
fun mentionCandidates(
    names: List<String>,
    query: String,
    cap: Int = 6
): List<String> {
    val q = query.lowercase()
    val seen = mutableSetOf<String>()
    val prefix = mutableListOf<String>()
    val contains = mutableListOf<String>()
    for (name in names) {
        if (name.isEmpty() || !seen.add(name.lowercase())) continue
        val lower = name.lowercase()
        when {
            q.isEmpty() || lower.startsWith(q) -> prefix.add(name)
            lower.contains(q) -> contains.add(name)
        }
    }
    return (prefix + contains).take(cap.coerceAtLeast(0))
}

/**
 * Replace the @token at [mention] with "@name " and return the
 * new text plus the cursor position right after the space.
 * Text after the token (the rest of the draft) is preserved.
 */
fun applyMention(
    text: String,
    mention: MentionQuery,
    name: String
): Pair<String, Int> {
    val start = mention.start.coerceIn(0, text.length)
    var tokenEnd = (start + 1 + mention.query.length)
        .coerceIn(start, text.length)
    // Cursor may sit inside the token ("@Al|pha"): completing
    // replaces the WHOLE token, never leaves the tail behind.
    // Trailing '.'/'-' is sentence punctuation, not name.
    while (tokenEnd < text.length && isMentionChar(text[tokenEnd])) {
        tokenEnd++
    }
    while (tokenEnd > start + 1 + mention.query.length &&
        (text[tokenEnd - 1] == '.' || text[tokenEnd - 1] == '-')
    ) {
        tokenEnd--
    }
    val rest = text.substring(tokenEnd)
    // No double space when the draft already has one there.
    val inserted = if (rest.firstOrNull()?.isWhitespace() == true) {
        "@$name"
    } else {
        "@$name "
    }
    val out = text.substring(0, start) + inserted + rest
    return out to (start + inserted.length)
}

/**
 * Member names for the checked accounts, in checklist order:
 * normalised like every member name, unique case-insensitively
 * against the owner and each other ("Sari", "Sari-2", ...).
 * An account whose name normalises to nothing gets "" so the
 * caller can report that one honestly instead of guessing.
 */
fun uniqueMemberNames(
    accountNames: List<String>,
    ownerName: String
): List<String> {
    val used = mutableSetOf(ownerName.lowercase())
    return accountNames.map { raw ->
        val base = normalizeMemberName(raw)
        if (base.isEmpty()) return@map ""
        var candidate = base
        var n = 2
        while (candidate.lowercase() in used) {
            val suffix = "-$n"
            candidate = base.take(64 - suffix.length)
                .trim('-', '_', '.') + suffix
            n++
        }
        used.add(candidate.lowercase())
        candidate
    }
}

/**
 * Is this URL the account's main chat? Home redirects there and
 * the settled spelling is /thread/main. Auto-invite only ever
 * types into the main chat — never a side chat, settings, or
 * sign-in page that happens to hold a text box. Mirrors
 * is_main_chat_url in src-tauri/src/autoinvite.rs.
 */
fun isMainChatUrl(url: String?): Boolean {
    if (url.isNullOrEmpty()) return false
    val rest = url.removePrefix("https://")
    if (rest == url) return false
    val host = rest.substringBefore('/').substringBefore('?')
        .substringBefore('#').lowercase()
    if (host != "muse.ai" && !host.endsWith(".muse.ai")) return false
    val path = rest.substringAfter('/', "")
        .substringBefore('?').substringBefore('#')
    return path.isEmpty() || path == "thread/main" ||
        path == "thread/main/"
}

/**
 * Shared in-page composer finder (desktop autoinvite.rs twin):
 * visible + enabled boxes only, a search box is never the
 * composer, message-like placeholder/aria wins. Returns the
 * box or null; draftOf reads its current text.
 */
private const val COMPOSER_FINDER_JS =
    "var vis=function(e){var r=e.getBoundingClientRect();" +
    "return r.width>0&&r.height>0&&" +
    "getComputedStyle(e).visibility!=='hidden'&&" +
    "getComputedStyle(e).display!=='none';};" +
    "var hint=function(e){return ((e.getAttribute('placeholder')||'')+" +
    "' '+(e.getAttribute('aria-label')||'')).toLowerCase();};" +
    "var boxes=[...document.querySelectorAll(" +
    "'textarea,[contenteditable=\"true\"]')]" +
    ".filter(function(b){return vis(b)&&!b.disabled&&!b.readOnly;})" +
    ".filter(function(b){var h=hint(b);" +
    "return !(/search|cari/.test(h)&&" +
    "!/message|chat|ask|pesan|tanya|reply|balas/.test(h));});" +
    "boxes.sort(function(a,b){var sc=function(x){var h=hint(x);var s=0;" +
    "if(/message|chat|ask|pesan|tanya|reply|balas/.test(h))s+=4;" +
    "if(/search|cari/.test(h))s-=4;" +
    "if(x.getBoundingClientRect().top>innerHeight*0.4)s+=2;" +
    "if(x.tagName==='TEXTAREA')s+=1;return s;};" +
    "return sc(b)-sc(a);});" +
    "var b=boxes[0]||null;" +
    "var draftOf=function(x){return (x.value!==undefined?x.value:" +
    "(x.innerText||'')).trim();};"

/**
 * The ONE guarded composer inject, shared by broadcast and
 * auto-invite: fill the account chat box and schedule its send
 * click, but ONLY when the box is empty (or already holds
 * exactly this text, e.g. a retry). A composer holding an
 * unsent draft returns 'has-draft' untouched; no composer
 * returns 'no-composer'. 'ok' means filled + click scheduled
 * ONLY — delivery is proven by [composerSentProbeScript],
 * never by 'ok' alone. The draft is re-checked at click time:
 * text the user typed over the fill is never sent.
 */
fun composerInjectScript(text: String): String {
    val json = jsStringLiteral(text)
    return "(function(){" + COMPOSER_FINDER_JS +
        "if(!b)return 'no-composer';" +
        "var cur=draftOf(b);" +
        "if(cur&&cur!==$json.trim())return 'has-draft';" +
        "b.focus();document.execCommand('selectAll',false,null);" +
        "document.execCommand('insertText',false,$json);" +
        "setTimeout(function(){" +
        "if(draftOf(b)!==$json.trim())return;" +
        "var bs=[...document.querySelectorAll('button')]" +
        ".filter(function(x){return !x.disabled&&vis(x)&&" +
        "/send|kirim/i.test((x.getAttribute('aria-label')||'')+" +
        "' '+(x.getAttribute('title')||''))&&" +
        "!/feedback|report|laporan/i.test(" +
        "(x.getAttribute('aria-label')||'')+' '+" +
        "(x.getAttribute('title')||''));});" +
        "var top=b.getBoundingClientRect().top;" +
        "bs.sort(function(a,c){return Math.abs(" +
        "a.getBoundingClientRect().top-top)-Math.abs(" +
        "c.getBoundingClientRect().top-top);});" +
        "if(bs[0])bs[0].click();},350);return 'ok';})()"
}

/**
 * Post-click verification for auto-invite: 'sent' only when the
 * composer no longer holds the text (or it is visible as a sent
 * message with no composer), 'not-sent' while it still sits in
 * the box, 'not-verified' when neither can be proven. The
 * caller must not retry on 'not-verified' — it may have sent.
 */
fun composerSentProbeScript(text: String): String {
    val json = jsStringLiteral(text)
    return "(function(){" + COMPOSER_FINDER_JS +
        "if(b&&draftOf(b)===$json.trim())return 'not-sent';" +
        "if(b)return 'sent';" +
        "return document.body&&" +
        "document.body.innerText.includes($json.trim())" +
        "?'sent':'not-verified';})()"
}
