package com.musedeck.app

import android.content.Intent

/**
 * Intent builder for the WebView page file chooser.
 *
 * `FileChooserParams.createIntent()` is ACTION_GET_CONTENT; on
 * Android 13+ an image/video GET_CONTENT is intercepted by the
 * system Photo Picker, whose proxy URIs report an unstable
 * last-modified time. Chromium records the mtime at pick time
 * and then refuses the same File at upload time
 * (ERR_UPLOAD_FILE_CHANGED): the user picked a photo and it
 * never sends. ACTION_OPEN_DOCUMENT (DocumentsUI) returns
 * stable URIs, so build that intent ourselves, honouring the
 * page's accept list and multiple mode. Trade-off: DocumentsUI
 * instead of the Photo Picker grid.
 *
 * The spec logic is pure (no Android types) so JVM unit tests
 * can pin it; only [intent] touches the framework.
 */
object FileChooser {

    data class Spec(
        val type: String,
        val mimeTypes: List<String>,
        val multiple: Boolean
    )

    // Extension -> MIME for common attach types. Unknown
    // extensions keep the picker wide (*/*) rather than
    // silently making the file unpickable.
    private val extensionMime = mapOf(
        "png" to "image/png", "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg", "gif" to "image/gif",
        "webp" to "image/webp", "heic" to "image/heic",
        "heif" to "image/heif", "avif" to "image/avif",
        "bmp" to "image/bmp", "svg" to "image/svg+xml",
        "mp4" to "video/mp4", "mov" to "video/quicktime",
        "webm" to "video/webm", "mp3" to "audio/mpeg",
        "wav" to "audio/wav", "ogg" to "audio/ogg",
        "pdf" to "application/pdf", "txt" to "text/plain",
        "md" to "text/markdown", "csv" to "text/csv",
        "json" to "application/json", "zip" to "application/zip",
        "doc" to "application/msword",
        "docx" to "application/vnd.openxmlformats-officedocument" +
            ".wordprocessingml.document",
        "xls" to "application/vnd.ms-excel",
        "xlsx" to "application/vnd.openxmlformats-officedocument" +
            ".spreadsheetml.sheet",
        "ppt" to "application/vnd.ms-powerpoint",
        "pptx" to "application/vnd.openxmlformats-officedocument" +
            ".presentationml.presentation"
    )

    private val mimeShape = Regex(
        "^[a-z0-9!#$&^_.+-]+/([a-z0-9!#$&^_.+-]+|\\*)$"
    )

    /** Sanitised MIME list; null means "any file" (wide). */
    fun mimeTypes(accept: Array<String>?): List<String>? {
        val out = LinkedHashSet<String>()
        for (raw in accept ?: emptyArray()) {
            for (part in raw.split(',')) {
                val item = part.trim().lowercase()
                when {
                    item.isEmpty() -> Unit
                    item == "*/*" || item == "*" -> return null
                    item.startsWith(".") -> {
                        val mime = extensionMime[item.removePrefix(".")]
                            ?: return null
                        out.add(mime)
                    }
                    mimeShape.matches(item) -> out.add(item)
                    else -> Unit
                }
            }
        }
        return out.toList()
    }

    fun spec(
        accept: Array<String>?,
        multiple: Boolean,
        host: String? = null
    ): Spec {
        // Bulk media attach: Muse's composer input is
        // single-mode; the page script arms multiple, and
        // this is the native belt — a media accept list
        // always allows picking many at once. A specific
        // document type stays single-purpose.
        // Host-gated like the page snippet: only muse.ai
        // gets the belt; a single-purpose upload elsewhere
        // (ID check, avatar) stays single.
        val onMuse = host == "muse.ai" ||
            host?.endsWith(".muse.ai") == true
        val parts = (accept ?: emptyArray())
            .flatMap { it.split(',') }
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
        val media = onMuse && (parts.isEmpty() || parts.any {
            it == "*/*" || it == "image/*" ||
                it == "video/*" || it == "audio/*" ||
                it in setOf(
                    ".png", ".jpg", ".jpeg", ".gif", ".webp",
                    ".heic", ".mp4", ".mov", ".webm",
                    ".mp3", ".wav"
                )
        })
        @Suppress("NAME_SHADOWING")
        val multiple = multiple || media
        val mimes = mimeTypes(accept)
        return when {
            mimes.isNullOrEmpty() -> Spec("*/*", emptyList(), multiple)
            mimes.size == 1 -> Spec(mimes[0], emptyList(), multiple)
            else -> Spec("*/*", mimes, multiple)
        }
    }

    fun intent(
        accept: Array<String>?,
        multiple: Boolean,
        host: String? = null
    ): Intent {
        val spec = spec(accept, multiple, host)
        return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            type = spec.type
            if (spec.mimeTypes.isNotEmpty()) {
                putExtra(
                    Intent.EXTRA_MIME_TYPES,
                    spec.mimeTypes.toTypedArray()
                )
            }
            if (spec.multiple) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }
    }
}
