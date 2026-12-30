package com.musedeck.app

import java.net.URLDecoder

/**
 * Android download filenames: a meaningful page/header name is
 * kept, generic names (`download`, `download.bin`, hashes) become a
 * dated name, and the extension is fixed from magic bytes. Mirrors
 * the desktop logic (src-tauri/src/download.rs) so Muse photos and
 * videos never land as `download.bin`.
 */

data class SniffedKind(val ext: String, val mime: String, val category: String)

fun sniffDownload(head: ByteArray): SniffedKind? {
    fun starts(vararg magic: Int): Boolean =
        head.size >= magic.size && magic.indices.all { head[it] == magic[it].toByte() }
    fun ascii(offset: Int, text: String): Boolean {
        val bytes = text.toByteArray(Charsets.US_ASCII)
        return head.size >= offset + bytes.size &&
            bytes.indices.all { head[offset + it] == bytes[it] }
    }
    return when {
        starts(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) ->
            SniffedKind("png", "image/png", "image")
        starts(0xFF, 0xD8, 0xFF) -> SniffedKind("jpg", "image/jpeg", "image")
        ascii(0, "GIF87a") || ascii(0, "GIF89a") ->
            SniffedKind("gif", "image/gif", "image")
        ascii(0, "RIFF") && ascii(8, "WEBP") ->
            SniffedKind("webp", "image/webp", "image")
        ascii(0, "RIFF") && ascii(8, "WAVE") ->
            SniffedKind("wav", "audio/wav", "audio")
        ascii(0, "RIFF") && ascii(8, "AVI ") ->
            SniffedKind("avi", "video/x-msvideo", "video")
        ascii(4, "ftyp") -> {
            val brand = if (head.size >= 12) {
                String(head, 8, 4, Charsets.US_ASCII)
            } else ""
            when (brand) {
                "avif", "avis" -> SniffedKind("avif", "image/avif", "image")
                "heic", "heix", "hevc", "mif1", "msf1" ->
                    SniffedKind("heic", "image/heic", "image")
                "qt  " -> SniffedKind("mov", "video/quicktime", "video")
                "M4A ", "M4B ", "M4P " -> SniffedKind("m4a", "audio/mp4", "audio")
                "3gp4", "3gp5", "3gpp" -> SniffedKind("3gp", "video/3gpp", "video")
                else -> SniffedKind("mp4", "video/mp4", "video")
            }
        }
        starts(0x1A, 0x45, 0xDF, 0xA3) -> {
            val isWebm = String(head, Charsets.ISO_8859_1).contains("webm")
            if (isWebm) SniffedKind("webm", "video/webm", "video")
            else SniffedKind("mkv", "video/x-matroska", "video")
        }
        ascii(0, "ID3") || starts(0xFF, 0xFB) || starts(0xFF, 0xF3) ||
            starts(0xFF, 0xF2) -> SniffedKind("mp3", "audio/mpeg", "audio")
        ascii(0, "OggS") -> SniffedKind("ogg", "audio/ogg", "audio")
        ascii(0, "fLaC") -> SniffedKind("flac", "audio/flac", "audio")
        ascii(0, "%PDF-") -> SniffedKind("pdf", "application/pdf", "document")
        starts(0x50, 0x4B, 0x03, 0x04) ||
            starts(0x50, 0x4B, 0x05, 0x06) ||
            starts(0x50, 0x4B, 0x07, 0x08) ->
            SniffedKind("zip", "application/zip", "archive")
        starts(0x1F, 0x8B) -> SniffedKind("gz", "application/gzip", "archive")
        ascii(0, "Rar!") -> SniffedKind("rar", "application/vnd.rar", "archive")
        starts(0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C) ->
            SniffedKind("7z", "application/x-7z-compressed", "archive")
        starts(0x49, 0x49, 0x2A, 0x00) || starts(0x4D, 0x4D, 0x00, 0x2A) ->
            SniffedKind("tif", "image/tiff", "image")
        starts(0x42, 0x4D) && head.size >= 26 &&
            head[6].toInt() == 0 && head[7].toInt() == 0 &&
            head[8].toInt() == 0 && head[9].toInt() == 0 ->
            SniffedKind("bmp", "image/bmp", "image")
        else -> sniffTextKind(head)
    }
}

private fun sniffTextKind(head: ByteArray): SniffedKind? {
    val text = String(head, Charsets.UTF_8).trimStart()
    val lower = text.lowercase()
    if (lower.startsWith("<!doctype html") || lower.startsWith("<html")) {
        return SniffedKind("html", "text/html", "document")
    }
    if ((text.startsWith("{") || text.startsWith("[")) &&
        (text.contains("\":") || text.contains("}") ||
            text.contains("]"))
    ) {
        return SniffedKind("json", "application/json", "document")
    }
    return null
}

private val MIME_EXT = mapOf(
    "image/png" to "png", "image/jpeg" to "jpg", "image/gif" to "gif",
    "image/webp" to "webp", "image/avif" to "avif", "image/heic" to "heic",
    "image/bmp" to "bmp", "image/tiff" to "tif", "image/svg+xml" to "svg",
    "video/mp4" to "mp4", "video/webm" to "webm",
    "video/quicktime" to "mov", "video/x-matroska" to "mkv",
    "video/3gpp" to "3gp", "audio/mpeg" to "mp3", "audio/ogg" to "ogg",
    "audio/wav" to "wav", "audio/x-wav" to "wav", "audio/flac" to "flac",
    "audio/mp4" to "m4a", "application/pdf" to "pdf",
    "application/zip" to "zip", "text/plain" to "txt",
    "text/html" to "html", "text/csv" to "csv",
    "application/json" to "json", "text/markdown" to "md",
    // Ekstensi alias yang dipertahankan dari nama bermakna harus
    // punya MIME-nya sendiri, kalau tidak penyimpanan (MediaStore/
    // SAF) bisa menempelkan ekstensi kedua: report.docx.zip.
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation" to "pptx",
    "application/vnd.oasis.opendocument.text" to "odt",
    "application/vnd.oasis.opendocument.spreadsheet" to "ods",
    "application/vnd.oasis.opendocument.presentation" to "odp",
    "application/epub+zip" to "epub",
    "application/vnd.android.package-archive" to "apk",
    "application/java-archive" to "jar",
    "video/x-m4v" to "m4v", "image/heif" to "heif",
    "audio/opus" to "opus", "audio/x-m4a" to "m4a"
)

fun mimeToExt(mime: String?): String? =
    mime?.substringBefore(';')?.trim()?.lowercase()?.let { MIME_EXT[it] }

fun extToMime(ext: String): String? =
    MIME_EXT.entries.firstOrNull { it.value == ext.lowercase() }?.key

private val GENERIC_STEMS = setOf(
    "download", "downloads", "file", "files", "unknown", "untitled",
    "blob", "data", "attachment", "index", "default", "output",
    "result", "media", "image", "video", "photo", "picture", "document"
)

/** Split `name.ext`; a leading dot is not an extension. */
fun splitDownloadName(name: String): Pair<String, String?> {
    val dot = name.lastIndexOf('.')
    if (dot <= 0 || dot == name.length - 1) return name to null
    val ext = name.substring(dot + 1)
    if (ext.length > 10 || ext.any { !it.isLetterOrDigit() }) return name to null
    return name.substring(0, dot) to ext.lowercase()
}

private fun isGenericStem(stem: String): Boolean {
    // Desktop parity: `download`, `download__1`, `download (2)`,
    // `file-3` are dedupe junk, but digits glued to the word
    // (`file2026`, `image1`) are part of a real name.
    val lower = stem.lowercase()
    val base = lower.trimEnd { c -> c.isDigit() || c in "_- ()" }
    val suffix = lower.substring(base.length)
    val trimmed = if (suffix.isEmpty() ||
        suffix.first() in "_- ("
    ) base else lower
    return trimmed in GENERIC_STEMS
}

/** Readable word structure (camelCase runs, separator-joined
 *  words, or vowel-balanced letter runs around a trailing or
 *  embedded counter) is descriptive, not an opaque token,
 *  however long. Mirrors desktop `looks_descriptive`. */
private fun looksDescriptive(stem: String): Boolean {
    fun vowelBalanced(word: String): Boolean {
        val letters = word.count { it.isLetter() }
        if (letters < 3) return false
        val vowels = word.count { it.lowercaseChar() in "aeiou" }
        return vowels * 5 >= letters && vowels * 5 <= letters * 3
    }
    val segments = stem.split('-', '_').filter { it.isNotEmpty() }
    if (segments.size >= 3 &&
        segments.count { vowelBalanced(it) } >= 2
    ) return true
    val words = mutableListOf<String>()
    val current = StringBuilder()
    var previousLower = false
    for (c in stem) {
        if (c.isUpperCase() && previousLower &&
            current.isNotEmpty()
        ) {
            words.add(current.toString())
            current.clear()
        }
        previousLower = c.isLowerCase()
        if (c.isLetterOrDigit()) current.append(c)
    }
    if (current.isNotEmpty()) words.add(current.toString())
    if (words.size >= 3 &&
        words.count { vowelBalanced(it) } >= 2
    ) return true
    // Readable letter runs around a counter
    // (`quarterlyreport2026final` = `quarterlyreport` +
    // `final`): every run vowel-balanced, letters totalling a
    // real name. Random tokens interleave one/two-letter runs
    // with single digits and fail the vowel balance.
    val letterRuns = stem.split(Regex("[^\\p{L}]+"))
        .filter { it.isNotEmpty() }
    return letterRuns.isNotEmpty() &&
        letterRuns.sumOf { it.length } >= 12 &&
        letterRuns.all { vowelBalanced(it) }
}

private fun isOpaqueToken(stem: String): Boolean {
    if (stem.isEmpty()) return true
    if (stem.all { it.isDigit() }) return true
    val hexish = stem.all { it in '0'..'9' || it in 'a'..'f' ||
        it in 'A'..'F' || it == '-' }
    if (hexish && stem.length >= 16) return true
    return stem.length >= 24 && !stem.contains(' ') &&
        stem.all { it.isLetterOrDigit() || it == '-' || it == '_' } &&
        stem.any { it.isDigit() } && stem.any { it.isLetter() } &&
        !looksDescriptive(stem)
}

/** The suggested name when it means something, else null. */
fun meaningfulDownloadName(raw: String?): String? {
    if (raw.isNullOrBlank()) return null
    val name = safeDownloadFileName(raw)
    val (stem, _) = splitDownloadName(name)
    if (stem.isEmpty() || isGenericStem(stem) || isOpaqueToken(stem)) {
        return null
    }
    return name
}

/**
 * Which suggested name wins: a meaningful `download` attribute
 * (the name the page chose for the user) is never overridden by
 * a generic Content-Disposition name (`download.bin`); a
 * meaningful header name still beats a generic attribute.
 */
fun preferredDownloadName(
    attributeName: String?,
    headerName: String?
): String? =
    meaningfulDownloadName(attributeName)
        ?: meaningfulDownloadName(headerName)
        ?: attributeName?.takeIf { it.isNotBlank() }
        ?: headerName?.takeIf { it.isNotBlank() }

/** Filename from Content-Disposition (RFC 5987 wins). */
fun contentDispositionFileName(header: String?): String? {
    if (header.isNullOrBlank()) return null
    val star = Regex(
        """filename\*\s*=\s*(?:UTF-8|utf-8)'[^']*'([^;]+)"""
    ).find(header)?.groupValues?.get(1)?.trim()?.trim('"')
    if (!star.isNullOrEmpty()) {
        return try {
            URLDecoder.decode(star.replace("+", "%2B"), "UTF-8")
        } catch (e: Exception) {
            star
        }
    }
    val plain = Regex(
        """filename\s*=\s*(?:"([^"]+)"|([^;]+))"""
    ).find(header) ?: return null
    return (plain.groupValues[1].ifEmpty { plain.groupValues[2] })
        .trim().trim('"').ifEmpty { null }
}

private val EXT_ALIASES = mapOf(
    "jpg" to setOf("jpg", "jpeg", "jfif"),
    "heic" to setOf("heic", "heif"),
    "mov" to setOf("mov", "qt"),
    "m4a" to setOf("m4a", "m4b"),
    "mp4" to setOf("mp4", "m4v"),
    "zip" to setOf(
        "zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub",
        "jar", "apk"
    ),
    "gz" to setOf("gz", "gzip", "tgz"),
    "tif" to setOf("tif", "tiff"),
    "wav" to setOf("wav", "wave"),
    "ogg" to setOf("ogg", "oga", "ogv", "opus")
)

/**
 * Final name once the contents are known: a meaningful stem is
 * kept, the extension follows the magic bytes (then the MIME type),
 * and a generic stem becomes `muse-<kind>-<timestamp>`. Recognised
 * media never ends up as `download.bin`.
 */
fun finalDownloadName(
    suggested: String?,
    mime: String?,
    head: ByteArray,
    timestamp: String
): String {
    val sniffed = sniffDownload(head)
    // Text sniffing is a guess: notes.txt starting "[TODO]" is
    // not JSON, HTML in .txt must not become scriptable .html.
    val meaningful0 = meaningfulDownloadName(suggested)
    val kind = if (sniffed != null &&
        sniffed.ext in setOf("json", "html", "svg") &&
        meaningful0 != null &&
        splitDownloadName(meaningful0).second
            ?.let { it != "bin" } == true
    ) null else sniffed
    val meaningful = meaningful0
    val extFromMime = mimeToExt(mime)
    if (kind == null && meaningful != null) {
        val (stem, ext) = splitDownloadName(meaningful)
        return if (ext == null && extFromMime != null) {
            "$stem.$extFromMime"
        } else meaningful
    }
    if (kind == null) {
        val ext = extFromMime ?: "bin"
        val category = when {
            mime?.startsWith("image/") == true -> "image"
            mime?.startsWith("video/") == true -> "video"
            mime?.startsWith("audio/") == true -> "audio"
            else -> "download"
        }
        return "muse-$category-$timestamp.$ext"
    }
    val aliases = EXT_ALIASES[kind.ext] ?: setOf(kind.ext)
    if (meaningful != null) {
        val (stem, ext) = splitDownloadName(meaningful)
        val keepExt = if (ext != null && ext in aliases) ext else kind.ext
        return "$stem.$keepExt"
    }
    return "muse-${kind.category}-$timestamp.${kind.ext}"
}

/** `name.ext`, then `name (1).ext`, … Never overwrites. */
fun uniqueDownloadName(name: String, exists: (String) -> Boolean): String {
    if (!exists(name)) return name
    val (stem, ext) = splitDownloadName(name)
    val suffix = ext?.let { ".$it" } ?: ""
    var counter = 1
    while (true) {
        val candidate = "$stem ($counter)$suffix"
        if (!exists(candidate)) return candidate
        counter++
    }
}

/**
 * Download blob dari halaman hanya utuh bila byte dan jumlah chunk
 * yang diterima persis sama dengan yang dikirim halaman. Chunk yang
 * hilang/tertukar tidak boleh mendarat sebagai file "sukses" yang
 * diam-diam terpotong.
 */
fun blobDownloadComplete(
    totalBytes: Long,
    expectedBytes: Long,
    chunks: Int,
    expectedChunks: Int
): Boolean =
    expectedBytes >= 0 && expectedChunks >= 0 &&
        totalBytes == expectedBytes && chunks == expectedChunks

/**
 * Redirect unduhan https -> http adalah penurunan keamanan: cookie
 * sesi dan isi file akan jalan telanjang. Redirect http -> https
 * dan sesama skema boleh.
 */
fun isRedirectDowngrade(fromUrl: String, toUrl: String): Boolean {
    val from = fromUrl.substringBefore(':').lowercase()
    val to = toUrl.substringBefore(':').lowercase()
    return from == "https" && to != "https"
}

/**
 * Human label for a download before its final name is known:
 * the meaningful suggested name, else a kind label derived from
 * the MIME type. Never blank, so toasts/dialogs/notifications
 * can always name the file the user asked for.
 */
fun downloadDisplayLabel(suggested: String?, mime: String?): String =
    meaningfulDownloadName(suggested) ?: run {
        val kind = when {
            mime?.startsWith("image/") == true -> "image"
            mime?.startsWith("video/") == true -> "video"
            mime?.startsWith("audio/") == true -> "audio"
            mime == "application/pdf" -> "document"
            else -> "download"
        }
        "muse-$kind.${mimeToExt(mime) ?: "bin"}"
    }

/**
 * One outcome sentence for toast, dialog, and notification:
 * success and failure both name the file AND the location, so
 * "saved" is findable and "failed" is never a mystery file.
 * [location] is the actual folder on success and the intended
 * folder on failure.
 */
fun downloadOutcomeMessage(
    success: Boolean,
    fileName: String,
    location: String,
    reason: String?,
    indonesian: Boolean
): String = when {
    success && indonesian ->
        "✓ Tersimpan: $fileName di $location. Lihat di Setelan > Unduhan & folder."
    success ->
        "✓ Saved: $fileName in $location. See it in Settings > Downloads & folder."
    indonesian ->
        "✗ $fileName gagal diunduh dan tidak tersimpan di " +
            "$location" +
            (if (!reason.isNullOrBlank()) " ($reason)" else "") +
            ". Periksa koneksi/VPN, lalu coba lagi."
    else ->
        "✗ $fileName failed to download and was not saved in " +
            "$location" +
            (if (!reason.isNullOrBlank()) " ($reason)" else "") +
            ". Check the connection/VPN, then try again."
}
