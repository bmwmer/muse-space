package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutoApproveTest {

    /** Mode lama: percaya/smart + gerbang uang/destruktif. */
    private fun config(enabled: Boolean = true) = AutoApproveConfig(
        enabled = enabled,
        approveAll = false,
        warned = true,
        trustedSites = listOf("example.com"),
        trustedCategories = listOf("download"),
        trustedChats = listOf("/chat/abc")
    )

    private fun card(summary: String, rank: Int = 0): ApprovalCard {
        val site = summary.split(Regex("\\s+"))
            .map { it.trim { c -> !c.isLetterOrDigit() && c != '.' && c != '-' } }
            .firstNotNullOfOrNull { sanitizeTrustSite(it) } ?: ""
        return ApprovalCard("abc123", site, summary, rank = rank).sanitized()!!
    }

    @Test
    fun defaultIsOnApproveAll() {
        val config = AutoApproveConfig()
        assertTrue(config.enabled)
        assertTrue(config.approveAll)
        assertFalse(config.smart)
        assertFalse(config.warned)
        assertTrue(config.trustedSites.isEmpty())
        assertTrue(config.trustedCategories.isEmpty())
        assertTrue(config.trustedChats.isEmpty())
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
            autoApproveDecide(
                config, true,
                card("Allow Muse to open example.com? Allow Deny"),
                "/chat/abc"
            )
        )
        assertEquals("all", AutoApproveMatchedBy.ALL.wire)
    }

    @Test
    fun approveAllClicksEveryCardKind() {
        val all = AutoApproveConfig()
        val summaries = listOf(
            // checkout / money
            "Allow Muse to complete checkout on example.com? Pay Deny",
            "Allow Muse to buy this item for \$12? Buy Don't buy",
            "Izinkan Muse membayar tagihan Rp 150.000? Bayar Tolak",
            "Allow Muse to subscribe and place the order? Order Deny",
            // destructive
            "Allow Muse to delete all files permanently? Delete Deny",
            "Izinkan Muse hapus akun ini? Hapus Tolak",
            // send / post / upload / connector write
            "Send email via Gmail? Send Don't send",
            "Allow Muse to post this update? Post Deny",
            "Allow Muse to upload the photo? Upload Deny",
            "Create a GitHub issue via connector? Create Deny",
            "Jalankan perintah ini? Jalankan Tolak",
            // unknown category, untrusted site/chat
            "Allow Muse to do something entirely new? Allow Deny",
            "Allow Muse to open unknown.example.org? Allow Deny"
        )
        for (summary in summaries) {
            assertEquals(
                summary,
                AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
                autoApproveDecide(all, true, card(summary), "/chat/x")
            )
        }
        // Always allow only (rank 3), action ranks, and the
        // rank-4 navigation label below Always allow too.
        for (rank in 0..4) {
            assertEquals(
                "rank $rank",
                AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
                autoApproveDecide(
                    all, true,
                    card(
                        "Always allow Muse to pay example.com? " +
                            "Always allow Deny",
                        rank = rank
                    ),
                    "/chat/x"
                )
            )
        }
    }

    @Test
    fun approveAllOffOrGatesClosedIgnores() {
        val card = card("Allow Muse to pay example.com? Pay Deny")
        assertEquals(
            AutoApproveDecision.Ignore,
            autoApproveDecide(
                AutoApproveConfig(enabled = false), true, card, "/c"
            )
        )
        assertEquals(
            AutoApproveDecision.Ignore,
            autoApproveDecide(
                AutoApproveConfig(), gatesOpen = false, card, "/c"
            )
        )
        // Opt-out then back on: ALL again, no trust needed.
        val optedOut = AutoApproveConfig().copy(
            enabled = false, smart = false
        )
        assertTrue(optedOut.approveAll)
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
            autoApproveDecide(
                optedOut.copy(enabled = true), true, card, "/c"
            )
        )
    }

    @Test
    fun storedConfigDefaultsAndExplicitValues() {
        fun stored(
            enabled: Boolean?, approveAll: Boolean?,
            smart: Boolean? = null, warned: Boolean? = null,
            migrated: Boolean? = null
        ) = autoApproveConfigFromStored(
            enabled, approveAll, smart, warned,
            emptyList(), emptyList(), emptyList(),
            allDefaultMigrated = migrated
        )
        // Old account JSON, fields missing: default on + ALL.
        val missing = stored(null, null)
        assertTrue(missing.enabled)
        assertTrue(missing.approveAll)
        assertFalse(missing.smart)
        assertFalse(missing.warned)
        assertTrue(missing.allDefaultMigrated)
        // One-time migration: a stored off from before the
        // marker (off was that build's default, never an
        // opt-out) turns ON in ALL mode and gains the marker.
        val migrated = stored(false, null, smart = true)
        assertTrue(migrated.enabled)
        assertTrue(migrated.approveAll)
        assertFalse(migrated.smart)
        assertTrue(migrated.allDefaultMigrated)
        // An opt-out made after the migration (marker stored)
        // stays off across loads, forever.
        val optedOut = stored(false, true, migrated = true)
        assertFalse(optedOut.enabled)
        assertTrue(optedOut.approveAll)
        assertTrue(optedOut.allDefaultMigrated)
        // Existing enabled=true expands to ALL.
        val expanded = stored(true, null)
        assertTrue(expanded.enabled)
        assertTrue(expanded.approveAll)
        // Explicit legacy values are preserved; a pre-migration
        // legacy account only gains the marker, never widens.
        val legacy = stored(true, false, smart = true, warned = true)
        assertTrue(legacy.enabled)
        assertFalse(legacy.approveAll)
        assertTrue(legacy.smart)
        assertTrue(legacy.warned)
        assertTrue(legacy.allDefaultMigrated)
    }

    @Test
    fun backupImportForceOffKeepsApproveAll() {
        val imported = AutoApproveConfig(
            enabled = true, smart = true, warned = true,
            trustedSites = listOf("example.com")
        ).sanitized(forceOff = true)
        assertFalse(imported.enabled)
        assertFalse(imported.smart)
        assertFalse(imported.warned)
        assertTrue(imported.approveAll)
        // Imported off carries the migration marker: the next
        // plain load must not migrate it ON.
        assertTrue(imported.allDefaultMigrated)
        assertFalse(imported.sanitized().enabled)
        assertEquals(listOf("example.com"), imported.trustedSites)
        assertEquals(
            AutoApproveDecision.Ignore,
            autoApproveDecide(
                imported, true,
                card("Allow Muse to pay example.com? Pay Deny"),
                "/chat/abc"
            )
        )
        // Re-enabling after import is approve ALL again.
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
            autoApproveDecide(
                imported.copy(enabled = true), true,
                card("Allow Muse to pay example.com? Pay Deny"),
                "/chat/abc"
            )
        )
    }

    @Test
    fun trustedSiteCategoryAndChatClick() {
        val config = config()
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.SITE),
            autoApproveDecide(
                config, true,
                card("Allow Muse to open example.com? Allow Deny"),
                "/chat/other"
            )
        )
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.CATEGORY),
            autoApproveDecide(
                config, true,
                card("Allow Muse to download the report? Allow Deny"),
                "/chat/other"
            )
        )
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.CHAT),
            autoApproveDecide(
                config, true,
                card("Allow Muse to do something new? Allow Deny"),
                "/chat/abc"
            )
        )
    }

    @Test
    fun smartAutoApprovesLowRiskOnly() {
        val smart = AutoApproveConfig(
            enabled = true, approveAll = false,
            smart = true, warned = true
        )
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.SMART),
            autoApproveDecide(smart, true,
                card("Allow Muse to open example.org? Allow Deny"), "/chat/x")
        )
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.SMART),
            autoApproveDecide(smart, true,
                card("List issues on GitHub? Allow Deny"), "/chat/x")
        )
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(smart, true,
                card("Send email via Gmail? Send Don't send"), "/chat/x")
        )
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(smart, true,
                card("Allow Muse to post this update? Allow Deny"), "/chat/x")
        )
        for (text in listOf(
            "Check Gmail, then sending email to the team? Allow Deny",
            "View GitHub issue and merge it? Allow Deny",
            "Open Gmail and create a filter? Allow Deny",
            "Download the report and run the installer? Allow Deny"
        )) {
            assertEquals(
                text,
                AutoApproveDecision.Pending(checkout = false),
                autoApproveDecide(smart, true, card(text), "/chat/x")
            )
        }
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(smart, true,
                card("Allow Muse to delete all files? Allow Deny"), "/chat/x")
        )
    }

    @Test
    fun unknownCardIsPendingAndTrustIsPerAccount() {
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(
                config(), true,
                card("Allow Muse to open unknown.example.org? Allow Deny"),
                "/chat/other"
            )
        )
        val other = AutoApproveConfig(
            enabled = true, approveAll = false, warned = true
        )
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(
                other, true,
                card("Allow Muse to open example.com? Allow Deny"),
                "/chat/abc"
            )
        )
    }

    @Test
    fun legacyGateIsRank3ExactlyNavRank4StillClicks() {
        // Rank 3 = Always allow (hibah tetap) menunggu di inbox
        // mode lama; rank 4 = label navigasi di bawah Always
        // allow, bukan hibah tetap, jadi kartu terpercaya klik.
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(
                config(), true,
                card(
                    "Allow Muse to open example.com? Always allow Deny",
                    rank = 3
                ),
                "/chat/other"
            )
        )
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.SITE),
            autoApproveDecide(
                config(), true,
                card(
                    "Allow Muse to open example.com? Open Deny",
                    rank = 4
                ),
                "/chat/other"
            )
        )
    }

    @Test
    fun closedGatesNeverClick() {
        assertEquals(
            AutoApproveDecision.Ignore,
            autoApproveDecide(
                config(), gatesOpen = false,
                card("Allow Muse to open example.com? Allow Deny"),
                "/chat/abc"
            )
        )
    }

    @Test
    fun legacyCheckoutNeverClicksEvenWhenTrusted() {
        val summaries = listOf(
            "Allow Muse to complete checkout on example.com? Allow Deny",
            "Allow Muse to buy this item on example.com? Allow Deny",
            "Allow Muse to pay for the order on example.com? Allow Deny",
            "Allow Muse to download the invoice from example.com? Allow Deny",
            "Izinkan Muse membeli barang di example.com? Izinkan Tolak",
            "Izinkan Muse membayar tagihan di example.com? Izinkan Tolak",
            "Allow Muse to open example.com, total Rp 150.000? Allow Deny",
            "Allow Muse to open example.com for \$12? Allow Deny",
            "Izinkan Muse membuka example.com seharga 50 ribu? Izinkan Tolak",
            "Allow Muse to subscribe on example.com? Allow Deny",
            "Allow Muse to place the order in the cart? Allow Deny",
            "Izinkan Muse checkout di example.com? Izinkan Tolak"
        )
        for (summary in summaries) {
            assertEquals(
                summary,
                AutoApproveDecision.Pending(checkout = true),
                autoApproveDecide(config(), true, card(summary), "/chat/abc")
            )
        }
    }

    @Test
    fun checkoutFalseFriendsStayClickable() {
        assertFalse(
            isCheckoutText(
                "Allow Muse to open example.com in order to read it"
            )
        )
        assertFalse(
            isCheckoutText("Allow Muse to pay attention to example.com")
        )
        assertFalse(
            isCheckoutText(
                "Allow Muse to open buyer-guide.example.com"
            )
        )
        assertFalse(isCheckoutText("Izinkan Muse membuka example.com"))
    }

    @Test
    fun categoriesAreDerivedFromCardText() {
        val cases = mapOf(
            "Allow Muse to open example.com?" to "open-site",
            "Izinkan Muse membuka situs berita?" to "open-site",
            "Allow Muse to send an email to the team?" to "send-email",
            "Izinkan Muse mengirim surel?" to "send-email",
            "Allow Muse to send a message on WhatsApp?" to "send-message",
            "Izinkan Muse kirim pesan ke grup?" to "send-message",
            "Allow Muse to post this update?" to "post",
            "Izinkan Muse posting pengumuman?" to "post",
            "Allow Muse to download the file?" to "download",
            "Izinkan Muse mengunduh berkas?" to "download",
            "Allow Muse to upload the photo?" to "upload",
            "Izinkan Muse unggah foto?" to "upload",
            "Allow Muse to use this connector?" to "connector",
            "List issues on GitHub? Allow Deny" to "connector-read",
            "Read email in Gmail? Allow Deny" to "connector-read",
            "Check your calendar? Allow Deny" to "connector-read",
            "Cek kalender kamu? Izinkan Tolak" to "connector-read",
            "Send email via Gmail? Send Don't send" to "send-email",
            "Izinkan Muse memakai konektor ini?" to "connector",
            "Allow Muse to access your device?" to "device",
            "Izinkan Muse mengakses perangkat?" to "device"
        )
        for ((text, want) in cases) {
            assertEquals(text, want, autoApproveCategoryFor(text, false))
        }
        assertNull(
            autoApproveCategoryFor(
                "Allow Muse to do something entirely new?", false
            )
        )
        assertEquals(
            "open-site",
            autoApproveCategoryFor("Allow Muse to use example.com?", true)
        )
        for (category in AUTO_APPROVE_CATEGORIES) {
            assertEquals(
                category, sanitizeTrustValue("category", category)
            )
        }
        assertNull(sanitizeTrustValue("category", "everything"))
    }

    @Test
    fun siteAndChatValidation() {
        assertEquals("example.com", sanitizeTrustSite("Example.COM."))
        for (bad in listOf(
            "", "example", "https://example.com", "example.com/path",
            "example.com:8080", "muse.ai", "www.muse.ai",
            "report.pdf", "-bad.example.com", "bad..example.com",
            "exam ple.com"
        )) {
            assertNull(bad, sanitizeTrustSite(bad))
        }
        assertEquals("/chat/abc-123", sanitizeTrustChat("/chat/abc-123"))
        for (bad in listOf("", "/", "chat/abc", "/chat/a b", "/chat/abc?x=1")) {
            assertNull(bad, sanitizeTrustChat(bad))
        }
    }

    @Test
    fun forgedSiteClaimIsDropped() {
        val forged = ApprovalCard(
            "abc123", "example.com",
            "Allow Muse to do something else? Allow Deny"
        ).sanitized()!!
        assertEquals("", forged.site)
        assertEquals(
            AutoApproveDecision.Pending(checkout = false),
            autoApproveDecide(config(), true, forged, "/chat/other")
        )
        // ALL does not need the site claim at all; the click
        // script still binds to the real card fingerprint.
        assertEquals(
            AutoApproveDecision.Click(AutoApproveMatchedBy.ALL),
            autoApproveDecide(
                AutoApproveConfig(), true, forged, "/chat/other"
            )
        )
    }

    @Test
    fun sanitizedConfigCapsAndForceOff() {
        val raw = AutoApproveConfig(
            enabled = true,
            warned = true,
            trustedSites = listOf(
                "example.com", "EXAMPLE.com", "muse.ai", "not a site"
            ),
            trustedCategories = listOf("download", "everything"),
            trustedChats = listOf("/chat/abc", "/")
        )
        val cleaned = raw.sanitized()
        assertTrue(cleaned.enabled)
        assertEquals(listOf("example.com"), cleaned.trustedSites)
        assertEquals(listOf("download"), cleaned.trustedCategories)
        assertEquals(listOf("/chat/abc"), cleaned.trustedChats)
        val imported = raw.sanitized(forceOff = true)
        assertFalse(imported.enabled)
        assertFalse(imported.warned)
        assertTrue(imported.approveAll)
        assertEquals(1, imported.trustedSites.size)
    }

    @Test
    fun logIsCappedAndSanitized() {
        val log = mutableListOf<AutoApproveLogEntry>()
        for (i in 0 until AUTO_APPROVE_LOG_CAP + 5) {
            pushAutoApproveLog(
                log,
                AutoApproveLogEntry(
                    i.toLong(), "a1", "example.com", "open-site",
                    "/chat/abc", "Allow Muse to open example.com?",
                    "site"
                )
            )
        }
        assertEquals(AUTO_APPROVE_LOG_CAP, log.size)
        assertEquals(5L, log.first().tsMs)
        val cleaned = sanitizeAutoApproveLog(
            listOf(
                AutoApproveLogEntry(
                    1L, "a1", "muse.ai", "everything", "/",
                    "x".repeat(700), "forged"
                )
            )
        )
        assertEquals("", cleaned[0].site)
        assertNull(cleaned[0].category)
        assertEquals("", cleaned[0].chat)
        assertEquals(AUTO_APPROVE_LOG_SUMMARY_CAP, cleaned[0].summary.length)
        assertEquals("", cleaned[0].matchedBy)
        val allEntry = AutoApproveLogEntry(
            2L, "a1", "example.com", null, "/chat/abc",
            "Pay example.com?", "all"
        ).sanitized()!!
        assertEquals("all", allEntry.matchedBy)
    }

    @Test
    fun scriptsCarryTheGuards() {
        val init = autoApproveInitScript(enabledSeed = false)
        assertTrue(init.contains("MuseDeckApprove.report"))
        assertTrue(init.contains("role=\"log\""))
        assertTrue(init.contains("var seed = false"))
        assertFalse(init.contains("127.0.0.1"))
        val update = autoApproveUpdateScript(enabled = true)
        assertTrue(update.contains("__museDeckAutoApprove', '1'"))
        // Turning on never clears the clicked set; turning off
        // forgets it (native forget twin), and a scan that finds
        // the feature off forgets clicked/throttle too, so a
        // repeat card after sleep/toggle re-reports. Gone keeps
        // clicked state until its expiry (a recreated identical
        // card inside the window is a re-render, not a new
        // approval) and only forgets the report throttle.
        assertFalse(update.contains("__museDeckAutoApproveClicked = {}"))
        val updateOff = autoApproveUpdateScript(enabled = false)
        assertTrue(updateOff.contains("__museDeckAutoApprove', '0'"))
        assertTrue(updateOff.contains("__museDeckAutoApproveClicked = {}"))
        assertTrue(
            init.contains("window.__museDeckAutoApproveClicked = {};")
        )
        assertFalse(
            init.contains(
                "delete window.__museDeckAutoApproveClicked[fp]"
            )
        )
        assertTrue(init.contains("delete lastSentAt[fp]"))
        assertTrue(init.contains("clickedFresh"))
        // Always-allow synonyms are standing grants, and long
        // numbers are fingerprint meaning (never masked). The
        // bridge cap fits a full 4000-char escaped summary.
        for (synonym in listOf(
            "allow always", "approve always",
            "izinkan selalu", "allow for all chats"
        )) {
            assertTrue("missing synonym $synonym", init.contains(synonym))
        }
        assertFalse(init.contains("[0-9]{6,}"))
        assertTrue(AUTO_APPROVE_REPORT_JSON_CAP >= 65536)
        assertTrue(
            AUTO_APPROVE_REPORT_JSON_CAP >
                AUTO_APPROVE_SUMMARY_CAP * 6
        )
        val click = autoApproveClickScript(
            "abc123", "Allow Muse to open example.com?"
        )
        assertTrue(click.contains("var approveAll = false"))
        assertTrue(click.contains("!approveAll && isCheckout(card.text)"))
        assertTrue(
            click.contains("!approveAll && isDestructive(card.text)")
        )
        assertTrue(click.contains("!approveAll && card.rank === 3"))
        assertTrue(
            click.contains(
                "!approveAll && readOnlyGuard && WRITE.test"
            )
        )
        val clickAll = autoApproveClickScript(
            "abc123", "Pay example.com?",
            readOnlyGuard = true, approveAll = true
        )
        assertTrue(clickAll.contains("var approveAll = true"))
        // Fingerprint/probe/enabled/one-click guards stay in ALL.
        assertTrue(clickAll.contains("card.fingerprint !== target"))
        assertTrue(clickAll.contains("card.text.indexOf(probe) < 0"))
        assertTrue(
            clickAll.contains(
                "localStorage.getItem('__museDeckAutoApprove') !== '1'"
            )
        )
        assertTrue(
            clickAll.contains(
                "if (clickedFresh(window.__museDeckAutoApproveClicked, target, Date.now())) return;"
            )
        )
        assertTrue(init.contains("hatch-inline-approval-card"))
        assertTrue(init.contains("ACTION_ALLOW"))
        assertTrue(
            click.contains("markClicked(window.__museDeckAutoApproveClicked, target")
        )
        // Fork: standing Always allow grants hidden in Muse's
        // split-button options menu are opened and clicked.
        assertTrue(click.contains("aria-haspopup=\"menu\""))
        assertTrue(click.contains("role=\"menuitem\""))
        assertTrue(click.contains("pointerdown"))
        assertTrue(click.contains("alwaysItemIn"))
        assertTrue(click.contains("fallbackAllow"))
        assertTrue(clickAll.contains("tryAlwaysMenu"))
        for (keyword in AUTO_APPROVE_CHECKOUT_KEYWORDS) {
            assertTrue("page script missing $keyword", init.contains(keyword))
        }
        // Expanded action verbs EN+ID (autopost/delete/pay/...).
        for (verb in listOf(
            "delete", "remove", "pay", "buy", "checkout",
            "confirm", "proceed", "yes", "run", "execute",
            "upload", "transfer", "subscribe", "order", "book",
            "schedule", "hapus", "bayar", "beli", "konfirmasi",
            "lanjut", "ya", "jalankan", "unggah",
            "berlangganan", "pesan"
        )) {
            assertTrue(
                "ACTION_ALLOW missing $verb",
                init.contains("|$verb|") || init.contains("|$verb)")
            )
        }
        // Marked combined card relaxed; unmarked stays strict.
        assertTrue(init.contains("rootDenies < 1) continue;"))
        assertFalse(init.contains("rootAllows"))
        assertTrue(init.contains("if (!container || denyCount !== 1)"))
    }
}
