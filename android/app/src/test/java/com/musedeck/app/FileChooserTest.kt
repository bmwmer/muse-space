package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FileChooserTest {

    @Test
    fun `single type stays the intent type`() {
        val spec = FileChooser.spec(arrayOf("image/*"), false)
        assertEquals("image/*", spec.type)
        assertEquals(emptyList<String>(), spec.mimeTypes)
        assertEquals(false, spec.multiple)
    }

    @Test
    fun `multiple and many types`() {
        val spec = FileChooser.spec(
            arrayOf("image/png", "application/pdf"), true
        )
        assertEquals("*/*", spec.type)
        assertEquals(
            listOf("image/png", "application/pdf"), spec.mimeTypes
        )
        assertEquals(true, spec.multiple)
    }

    @Test
    fun `empty accept is any file`() {
        assertEquals("*/*", FileChooser.spec(null, false).type)
        assertEquals("*/*", FileChooser.spec(emptyArray(), false).type)
    }

    @Test
    fun `extensions map, unknown extension stays wide`() {
        assertEquals(
            listOf("image/png", "image/heic"),
            FileChooser.mimeTypes(arrayOf(".png", ".heic"))
        )
        assertNull(FileChooser.mimeTypes(arrayOf(".xyzunknown")))
    }

    @Test
    fun `junk accept entries dropped`() {
        assertEquals(
            listOf("image/*"),
            FileChooser.mimeTypes(
                arrayOf("image/*", "nonsense", "", "*/png")
            )
        )
    }
}
