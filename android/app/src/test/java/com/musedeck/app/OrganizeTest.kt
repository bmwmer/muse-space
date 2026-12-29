package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrganizeTest {
    private fun account(
        id: String,
        name: String,
        folderId: String? = null,
        sleeping: Boolean = false,
        status: AgentStatus = AgentStatus.IDLE
    ) = HubAccount(
        id = id, name = name, email = "", pinned = false,
        sleeping = sleeping, lastActiveMs = 0L,
        sessionStatus = SessionStatus.MUSE_LOADED,
        agentStatus = status, manualIndex = id.hashCode(),
        folderId = folderId
    )

    @Test
    fun museChatUrlRuleIsStrict() {
        assertTrue(isValidMuseChatUrl("https://muse.ai/chat/abc"))
        assertTrue(isValidMuseChatUrl(" https://muse.ai/ "))
        for (bad in listOf(
            "http://muse.ai/chat/abc",
            "https://www.muse.ai/chat/abc",
            "https://api.muse.ai/chat/abc",
            "https://muse.ai.evil.example/chat",
            "https://evil.example/?next=muse.ai",
            "https://user:pass@muse.ai/chat",
            "https://muse.ai:8443/chat",
            "javascript:alert(1)",
            "muse.ai/chat/abc",
            ""
        )) {
            assertFalse("accepted $bad", isValidMuseChatUrl(bad))
        }
    }

    @Test
    fun sanitizeRepairsReferencesAndDropsDamage() {
        val folders = listOf(
            AccountFolder("f1", "  Work  "),
            AccountFolder("f1", "Dupe"),
            AccountFolder("../evil", "Traversal"),
            AccountFolder("f2", "   ")
        )
        val projects = listOf(
            Project(
                "p1", "Launch", collapsed = true,
                chats = mutableListOf(
                    SavedChat("c1", "A", "https://muse.ai/chat/1", "a1"),
                    SavedChat("c2", "B", "https://evil.example/", "a1"),
                    SavedChat("c3", "C", "https://muse.ai/chat/3", "gone"),
                    SavedChat("c1", "D", "https://muse.ai/chat/4", "a1")
                )
            )
        )
        val (cleanFolders, cleanProjects) =
            sanitizeOrganize(folders, projects, setOf("a1"))
        assertEquals(1, cleanFolders.size)
        assertEquals("Work", cleanFolders[0].name)
        val chats = cleanProjects[0].chats
        assertEquals(listOf("c1", "c3"), chats.map { it.id })
        assertEquals("a1", chats[0].accountId)
        assertEquals("", chats[1].accountId)
    }

    @Test
    fun folderAggregatePicksMostUrgent() {
        assertEquals(
            AgentStatus.WAITING_APPROVAL,
            folderAggregateStatus(
                listOf(
                    AgentStatus.DONE, AgentStatus.WORKING,
                    AgentStatus.WAITING_APPROVAL
                )
            )
        )
        // Quiet a long while is not urgent: working wins.
        assertEquals(
            AgentStatus.WORKING,
            folderAggregateStatus(
                listOf(AgentStatus.WORKING, AgentStatus.STUCK_SUSPECTED)
            )
        )
        assertNull(
            folderAggregateStatus(
                listOf(AgentStatus.IDLE, AgentStatus.SLEEPING)
            )
        )
    }

    @Test
    fun accountRowsHaveFoldersButNoProjects() {
        val folder = AccountFolder("f1", "Work", collapsed = true)
        val accounts = listOf(
            account("a1", "Alpha", folderId = "f1"),
            account("a2", "Beta")
        )
        // Collapsed folder hides its account; ungrouped shows.
        val rows = buildAccountRows(
            accounts, listOf(folder), "",
            HubFilter.ALL, HubSort.NAME_ASC
        )
        assertTrue(rows.any { it is OrgRow.FolderRow })
        assertFalse(
            rows.any {
                it is OrgRow.AccountRow && it.account.id == "a1"
            }
        )
        assertTrue(
            rows.any {
                it is OrgRow.AccountRow && it.account.id == "a2"
            }
        )
        // Projects/chats never render in the account list.
        assertFalse(rows.any { it is OrgRow.ProjectRow })
        assertFalse(rows.any { it is OrgRow.ChatRow })
        // Search by folder name reveals the collapsed account.
        val byFolder = buildAccountRows(
            accounts, listOf(folder), "work",
            HubFilter.ALL, HubSort.NAME_ASC
        )
        assertTrue(
            byFolder.any {
                it is OrgRow.AccountRow && it.account.id == "a1"
            }
        )
        // Filter chips still filter accounts inside folders; a
        // folder with nothing visible under the filter hides too
        // (same rule as before projects got their own page).
        val sleeping = buildAccountRows(
            accounts, listOf(folder.copy(collapsed = false)),
            "", HubFilter.SLEEPING, HubSort.NAME_ASC
        )
        assertFalse(sleeping.any { it is OrgRow.AccountRow })
        assertFalse(sleeping.any { it is OrgRow.FolderRow })
        val oneSleeping = buildAccountRows(
            listOf(
                account(
                    "a1", "Alpha", folderId = "f1",
                    sleeping = true
                ),
                account("a2", "Beta")
            ),
            listOf(folder.copy(collapsed = false)),
            "", HubFilter.SLEEPING, HubSort.NAME_ASC
        )
        assertTrue(oneSleeping.any { it is OrgRow.FolderRow })
        assertTrue(
            oneSleeping.any {
                it is OrgRow.AccountRow && it.account.id == "a1"
            }
        )
    }

    @Test
    fun projectRowsSearchCollapseAndActions() {
        val project = Project(
            "p1", "Launch",
            chats = mutableListOf(
                SavedChat("c1", "Plan", "https://muse.ai/chat/1", "a1")
            )
        )
        val accounts = listOf(account("a1", "Alpha"))
        val rows = buildProjectRows(
            listOf(project), accounts, ""
        )
        assertTrue(rows.any { it is OrgRow.ProjectRow })
        assertTrue(rows.any { it is OrgRow.ProjectActionsRow })
        assertTrue(rows.any { it is OrgRow.ChatRow })
        assertFalse(rows.any { it is OrgRow.AccountRow })
        // Search by chat title finds the chat; by account too.
        assertTrue(
            buildProjectRows(listOf(project), accounts, "plan")
                .any { it is OrgRow.ChatRow }
        )
        assertTrue(
            buildProjectRows(listOf(project), accounts, "alpha")
                .any { it is OrgRow.ChatRow }
        )
        // No match = empty rows (page shows no-match + clear).
        assertTrue(
            buildProjectRows(listOf(project), accounts, "zzz")
                .isEmpty()
        )
        // Collapsed project hides actions + chats until searched.
        val collapsed = project.copy(collapsed = true)
        val collapsedRows = buildProjectRows(
            listOf(collapsed), accounts, ""
        )
        assertFalse(
            collapsedRows.any { it is OrgRow.ChatRow }
        )
        assertFalse(
            collapsedRows.any {
                it is OrgRow.ProjectActionsRow
            }
        )
        assertTrue(
            buildProjectRows(listOf(collapsed), accounts, "plan")
                .any { it is OrgRow.ChatRow }
        )
        // No projects at all = the PROJECTS empty row.
        val empty = buildProjectRows(emptyList(), accounts, "")
        assertEquals(1, empty.size)
        assertTrue(
            (empty[0] as OrgRow.EmptyRow).kind ==
                OrgEmptyKind.PROJECTS
        )
        // Empty project = actions + PROJECT empty row.
        val bare = buildProjectRows(
            listOf(Project("p2", "Bare")), accounts, ""
        )
        assertTrue(bare.any { it is OrgRow.ProjectActionsRow })
        assertTrue(
            bare.any {
                it is OrgRow.EmptyRow &&
                    it.kind == OrgEmptyKind.PROJECT
            }
        )
    }

    @Test
    fun captureCandidateAcceptsChatShapedNewUrls() {
        // The new-chat page is /thread/new, never home (home
        // redirects to the main chat).
        assertEquals(
            "https://muse.ai/thread/new", NEW_SIDE_CHAT_URL
        )
        // Baseline as startNewSideChatTracking builds it: the
        // new-chat page, home, and where the account was
        // (here its main chat).
        val baseline = listOf(
            NEW_SIDE_CHAT_URL,
            "https://muse.ai",
            "https://muse.ai/",
            "https://muse.ai/thread/" +
                "11111111-2222-3333-4444-555555555555"
        )
        // A created side chat: /thread/<uuid>.
        assertEquals(
            "https://muse.ai/thread/" +
                "550e8400-e29b-41d4-a716-446655440000",
            captureCandidate(
                "https://muse.ai/thread/" +
                    "550e8400-e29b-41d4-a716-446655440000",
                baseline
            )
        )
        assertEquals(
            "https://muse.ai/chat/abc-123",
            captureCandidate(
                "https://muse.ai/chat/abc-123", baseline
            )
        )
        // Fragment is stripped from the saved link.
        assertEquals(
            "https://muse.ai/c/xyz",
            captureCandidate("https://muse.ai/c/xyz#frag", baseline)
        )
        // One long id-like segment counts; a short word does not.
        assertTrue(
            captureCandidate(
                "https://muse.ai/78d5af70-be3f-44b8", baseline
            ) != null
        )
        assertNull(
            captureCandidate("https://muse.ai/explore", baseline)
        )
    }

    @Test
    fun captureCandidateRejectsBaselineAndNonChatPages() {
        val baseline = listOf(
            NEW_SIDE_CHAT_URL,
            "https://muse.ai/",
            // The account's main chat (its last URL).
            "https://muse.ai/thread/" +
                "11111111-2222-3333-4444-555555555555/",
            "https://muse.ai/chat/old-main/"
        )
        for (seen in listOf(
            "https://muse.ai/",
            "https://muse.ai",
            // Baseline, modulo trailing slash/fragment: a
            // redirect back to the main chat never captures.
            "https://muse.ai/thread/" +
                "11111111-2222-3333-4444-555555555555#top",
            "https://muse.ai/chat/old-main#top",
            "https://muse.ai/chat/old-main",
            // New-chat page spellings and section pages.
            "https://muse.ai/thread/new",
            "https://muse.ai/thread/new/",
            "https://muse.ai/thread/new#composer",
            "https://muse.ai/thread",
            "https://muse.ai/thread/main",
            "https://muse.ai/chat",
            "https://muse.ai/chat/new",
            "https://muse.ai/new",
            "https://muse.ai/settings/profile",
            "https://muse.ai/login",
            "https://muse.ai/auth/callback",
            "https://muse.ai/s/share-slug",
            "https://muse.ai/__muse-deck-agent/working",
            // Foreign / look-alike hosts never capture.
            "https://evil.example/chat/abc",
            "https://muse.ai.evil.example/chat/abc",
            "http://muse.ai/chat/abc",
            "https://user:pass@muse.ai/chat/abc"
        )) {
            assertNull("captured $seen", captureCandidate(seen, baseline))
        }
    }

    @Test
    fun captureCandidateRejectsNewPageWithoutBaseline() {
        // Shape rule, not baseline luck: if the baseline ever
        // lost /thread/new, the empty composer must still not
        // be filed as a created chat.
        assertNull(
            captureCandidate(
                "https://muse.ai/thread/new", emptyList()
            )
        )
        assertNull(
            captureCandidate(
                "https://muse.ai/thread/NEW", emptyList()
            )
        )
    }

    @Test
    fun signInUrlsAndSameChatUrl() {
        assertTrue(looksLikeSignInUrl("https://muse.ai/login"))
        assertTrue(
            looksLikeSignInUrl("https://muse.ai/auth/callback")
        )
        assertTrue(
            looksLikeSignInUrl(
                "https://accounts.google.com/signin"
            )
        )
        assertFalse(
            looksLikeSignInUrl("https://muse.ai/chat/abc-123")
        )
        assertFalse(looksLikeSignInUrl("not a url"))
        assertTrue(
            sameChatUrl(
                "https://muse.ai/chat/abc#top",
                "https://muse.ai/chat/abc/"
            )
        )
        assertFalse(
            sameChatUrl(
                "https://muse.ai/chat/abc",
                "https://muse.ai/chat/def"
            )
        )
        assertEquals(600_000L, NEW_CHAT_TRACKING_MS)
        assertEquals(4_000L, NEW_CHAT_SETTLE_MS)
    }

    @Test
    fun namesAreCleanedAndCapped() {
        assertEquals("Work", cleanOrgName("  Work\t"))
        assertNull(cleanOrgName("   "))
        assertEquals(80, cleanOrgName("x".repeat(200))!!.length)
        assertNull(cleanChatTitle(""))
    }

    @Test
    fun tagsCleanedUnicodeSafeAndCapped() {
        assertEquals("Penting", cleanTag("  #Penting  "))
        assertEquals("riset pasar", cleanTag("riset   pasar"))
        assertEquals("日本語メモ", cleanTag("日本語\u200Bメモ"))
        assertEquals("ab", cleanTag("a\u202Eb"))
        assertNull(cleanTag("   "))
        assertNull(cleanTag("#"))
        assertNull(cleanTag("\u200B\uFEFF"))
        assertEquals(
            MAX_TAG_CHARS,
            cleanTag("x".repeat(MAX_TAG_CHARS))!!.length
        )
        assertNull(cleanTag("x".repeat(MAX_TAG_CHARS + 1)))
        // Emoji counts as one character, not two UTF-16 units.
        assertEquals(
            "🔥".repeat(MAX_TAG_CHARS),
            cleanTag("🔥".repeat(MAX_TAG_CHARS))
        )
        assertEquals(tagKey("PENTING"), tagKey("penting"))
        // Same label, same colour, any casing.
        assertEquals(tagHue("Penting"), tagHue("penting"))
        assertTrue(tagHue("riset") in 0 until 360)
    }

    @Test
    fun decisionsCleanedAndCapped() {
        assertEquals(
            "Pakai harga X.\nAlasan: Y.",
            cleanDecision("  Pakai harga X.\nAlasan: Y.  ")
        )
        assertNull(cleanDecision("  \n "))
        assertEquals(
            MAX_DECISION_CHARS,
            cleanDecision("x".repeat(MAX_DECISION_CHARS))!!.length
        )
        assertNull(
            cleanDecision("x".repeat(MAX_DECISION_CHARS + 1))
        )
        assertEquals(
            "satu dua",
            decisionSummary("satu\n  dua")
        )
        assertTrue(
            decisionSummary("x".repeat(500)).length <= 140
        )
    }

    @Test
    fun sanitizeRepairsTagsStatusAndDecisions() {
        val chat = SavedChat(
            "c1", "Plan", "https://muse.ai/chat/1", "a1",
            tags = mutableListOf(
                "Penting", "penting", "  #riset ", "",
                "x".repeat(MAX_TAG_CHARS + 5)
            ),
            status = "invented"
        )
        val project = Project(
            "p1", "Launch",
            chats = mutableListOf(chat),
            decisions = mutableListOf(
                DecisionNote("d1", "  Keputusan A  ", -5L, Long.MAX_VALUE),
                DecisionNote("d1", "dupe id", 1L, 1L),
                DecisionNote("d2", "   ", 1L, 1L)
            )
        )
        val (_, projects) = sanitizeOrganize(
            emptyList(), listOf(project), setOf("a1")
        )
        val clean = projects[0].chats[0]
        assertEquals(listOf("Penting", "riset"), clean.tags)
        assertEquals("", clean.status)
        assertEquals(1, projects[0].decisions.size)
        val note = projects[0].decisions[0]
        assertEquals("Keputusan A", note.text)
        assertEquals(0L, note.createdAt)
        assertEquals(MAX_DECISION_TS, note.updatedAt)
    }

    @Test
    fun radarOnlySuggestsWhileStatusUnset() {
        assertEquals(
            "running",
            radarSuggestion(AgentStatus.WORKING, "")
        )
        assertEquals(
            "done", radarSuggestion(AgentStatus.DONE, "")
        )
        // Quiet = still working (long task), never "stuck".
        assertEquals(
            "running",
            radarSuggestion(AgentStatus.STUCK_SUSPECTED, "")
        )
        // Waiting for approval is its own state, not "stuck".
        assertNull(
            radarSuggestion(AgentStatus.WAITING_APPROVAL, "")
        )
        assertNull(radarSuggestion(AgentStatus.IDLE, ""))
        assertNull(radarSuggestion(null, ""))
        // A manual decision is never nagged.
        assertNull(
            radarSuggestion(AgentStatus.WORKING, "done")
        )
    }

    @Test
    fun projectRowsFilterByTagStatusAndDecisionSearch() {
        val project = Project(
            "p1", "Launch",
            chats = mutableListOf(
                SavedChat(
                    "c1", "Plan", "https://muse.ai/chat/1",
                    "a1",
                    tags = mutableListOf("penting"),
                    status = "running"
                ),
                SavedChat(
                    "c2", "Riset", "https://muse.ai/chat/2",
                    "a1",
                    tags = mutableListOf("riset"),
                    status = "stuck"
                )
            ),
            decisions = mutableListOf(
                DecisionNote("d1", "Pakai harga X", 100L, 100L),
                DecisionNote("d2", "Tunda iklan", 200L, 200L),
                DecisionNote("d3", "Catatan tiga", 300L, 300L),
                DecisionNote("d4", "Catatan empat", 400L, 400L)
            )
        )
        val accounts = listOf(account("a1", "Alpha"))
        fun chatIds(rows: List<OrgRow>) = rows
            .filterIsInstance<OrgRow.ChatRow>()
            .map { it.chat.id }
        // Tag + status filters.
        assertEquals(
            listOf("c1"),
            chatIds(
                buildProjectRows(
                    listOf(project), accounts, "",
                    tagFilter = "penting"
                )
            )
        )
        assertEquals(
            listOf("c2"),
            chatIds(
                buildProjectRows(
                    listOf(project), accounts, "",
                    statusFilter = "stuck"
                )
            )
        )
        // Search covers tags and decision text; a decision
        // match keeps the project visible.
        assertEquals(
            listOf("c1"),
            chatIds(
                buildProjectRows(
                    listOf(project), accounts, "penting"
                )
            )
        )
        val byDecision = buildProjectRows(
            listOf(project), accounts, "harga x"
        )
        assertTrue(byDecision.any { it is OrgRow.ProjectRow })
        // The matching note itself is shown, even though it is
        // older than the newest three.
        assertEquals(
            listOf("d1"),
            byDecision.filterIsInstance<OrgRow.DecisionRow>()
                .map { it.note.id }
        )
        // A decision match must not bypass a tag filter.
        assertTrue(
            buildProjectRows(
                listOf(project), accounts, "harga x",
                tagFilter = "tidak-ada"
            ).isEmpty()
        )
        // Decisions: newest first, three until expanded.
        val rows = buildProjectRows(
            listOf(project), accounts, ""
        )
        assertTrue(
            rows.any { it is OrgRow.DecisionsHeaderRow }
        )
        assertEquals(
            listOf("d4", "d3", "d2"),
            rows.filterIsInstance<OrgRow.DecisionRow>()
                .map { it.note.id }
        )
        val expanded = buildProjectRows(
            listOf(project), accounts, "",
            expandedDecisions = setOf("p1")
        )
        assertEquals(
            4,
            expanded.filterIsInstance<OrgRow.DecisionRow>().size
        )
        // Collect tags: most-used first.
        val tags = collectTags(listOf(project))
        assertEquals(
            listOf("penting", "riset"), tags.map { it.second }
        )
    }
}
