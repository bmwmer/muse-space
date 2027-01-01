package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Weekly-token + bonus line on the Android account row
 * (desktop twin: radar.rs parseUsage + main.ts usageLine).
 * Merge semantics: a present value replaces, "n" (absent,
 * proven by a complete Usage scan) clears, "x" (unknown,
 * partial scan) merges -- it must never erase the other
 * half. Stored values are strict JSON numbers in range;
 * anything else is dropped, never guessed.
 */
class UsageAccountTest {

    // ---- probe token -> merge ---------------------------

    @Test
    fun `present replaces, absent clears, unknown merges`() {
        assertEquals(3, mergeUsageHalf(9, "3", 100))
        assertEquals(1000, mergeUsageHalf(250, "1000", 1_000_000))
        assertNull(mergeUsageHalf(9, "n", 100))
        assertNull(mergeUsageHalf(250, "n", 1_000_000))
        // Partial scan: the stored half survives untouched.
        assertEquals(9, mergeUsageHalf(9, "x", 100))
        assertEquals(250, mergeUsageHalf(250, "x", 1_000_000))
        assertNull(mergeUsageHalf(null, "x", 100))
        assertNull(mergeUsageHalf(null, "n", 100))
    }

    @Test
    fun `invalid probe token never changes stored value`() {
        for (bad in listOf(
            "", " ", "-1", "101", "3.5", "3%", "nn", "xx",
            " 3", "3 ", "+3", "99999999999999999999"
        )) {
            assertEquals("token '$bad'", 9,
                mergeUsageHalf(9, bad, 100))
        }
        // Bonus cap is the desktop parser cap (1e6 millions).
        assertEquals(250,
            mergeUsageHalf(250, "1000001", 1_000_000))
        assertEquals(0, mergeUsageHalf(250, "0", 1_000_000))
        assertEquals(100, mergeUsageHalf(9, "100", 100))
    }

    // ---- row line ---------------------------------------

    @Test
    fun `row line both halves id and en`() {
        assertEquals(
            "Mingguan sisa 97% · Bonus +1B",
            usageRowLine(3, 1000, indonesian = true)
        )
        assertEquals(
            "Weekly 97% left · Bonus +1B",
            usageRowLine(3, 1000, indonesian = false)
        )
        assertEquals(
            "Mingguan sisa 100% · Bonus +250M",
            usageRowLine(0, 250, indonesian = true)
        )
    }

    @Test
    fun `row line single half and unknown hint`() {
        assertEquals("Mingguan sisa 97%",
            usageRowLine(3, null, indonesian = true))
        assertEquals("Weekly 97% left",
            usageRowLine(3, null, indonesian = false))
        assertEquals("Bonus +250M",
            usageRowLine(null, 250, indonesian = true))
        assertEquals("Buka Usage",
            usageRowLine(null, null, indonesian = true))
        assertEquals("Open Usage",
            usageRowLine(null, null, indonesian = false))
    }

    @Test
    fun `bonus amount floors, never overclaims`() {
        // 1999M is +1.9B, never +2B; 999M stays millions.
        assertEquals("Bonus +1.9B",
            usageRowLine(null, 1999, indonesian = true))
        assertEquals("Bonus +31.5B",
            usageRowLine(null, 31500, indonesian = true))
        assertEquals("Bonus +999M",
            usageRowLine(null, 999, indonesian = true))
        assertEquals("Bonus +0M",
            usageRowLine(null, 0, indonesian = true))
    }

    // ---- strict stored types ----------------------------

    @Test
    fun `stored usage accepts only integral numbers in range`() {
        assertEquals(3, storedUsageInt(3, 100))
        assertEquals(3, storedUsageInt(3L, 100))
        assertEquals(3, storedUsageInt(3.0, 100))
        assertEquals(0, storedUsageInt(0, 100))
        assertEquals(100, storedUsageInt(100, 100))
        assertEquals(1_000_000,
            storedUsageInt(1_000_000, 1_000_000))
        // Corrupt / foreign shapes drop to unknown.
        assertNull(storedUsageInt("3", 100))
        assertNull(storedUsageInt(true, 100))
        assertNull(storedUsageInt(3.5, 100))
        assertNull(storedUsageInt(-1, 100))
        assertNull(storedUsageInt(101, 100))
        assertNull(storedUsageInt(1_000_001, 1_000_000))
        assertNull(storedUsageInt(null, 100))
        assertNull(storedUsageInt(Double.NaN, 100))
        assertNull(storedUsageInt(Double.POSITIVE_INFINITY, 100))
    }
}
