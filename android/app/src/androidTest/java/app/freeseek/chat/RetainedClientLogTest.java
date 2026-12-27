package app.freeseek.chat;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Method;
import org.json.JSONObject;
import org.junit.Test;

public class RetainedClientLogTest {
    private static JSONObject retained(String scope, String event, JSONObject details) throws Exception {
        long now = System.currentTimeMillis();
        JSONObject entry = new JSONObject()
            .put("id", "12345678-1234-1234-1234-123456789abc")
            .put("runId", "87654321-4321-4321-4321-abcdef123456")
            .put("timestamp", now)
            .put("level", "info")
            .put("scope", scope)
            .put("event", event)
            .put("details", details);
        Method sanitize = RetainedClientLog.class.getDeclaredMethod("sanitize", JSONObject.class, long.class);
        sanitize.setAccessible(true);
        JSONObject saved = (JSONObject) sanitize.invoke(null, entry, now);
        assertNotNull(saved);
        JSONObject reopened = (JSONObject) sanitize.invoke(null, new JSONObject(saved.toString()), now);
        assertNotNull(reopened);
        return reopened.getJSONObject("details");
    }

    @Test
    public void retainsAttachmentLimitsWithoutAttachmentDetails() throws Exception {
        JSONObject skipped = retained("chat", "provider.history-attachments-skipped", new JSONObject()
            .put("currentFiles", 0).put("historyFiles", 50).put("inlineBytes", 25165824)
            .put("skippedForSize", 2).put("files", "private.pdf").put("content", "private-body"));
        assertEquals(0, skipped.getInt("currentFiles"));
        assertEquals(50, skipped.getInt("historyFiles"));
        assertEquals(25165824, skipped.getInt("inlineBytes"));
        assertEquals(2, skipped.getInt("skippedForSize"));
        assertEquals(4, skipped.length());
        JSONObject failed = retained("chat", "reply.attempt.failed", new JSONObject()
            .put("phase", "provider-attachments").put("reason", "attachment-limit")
            .put("localKey", "providerFileTooLarge"));
        assertEquals("provider-attachments", failed.getString("phase"));
        assertEquals("attachment-limit", failed.getString("reason"));
        assertEquals("providerFileTooLarge", failed.getString("localKey"));
        JSONObject unknown = retained("chat", "reply.attempt.failed", new JSONObject()
            .put("phase", "private").put("currentBytes", "private"));
        assertEquals(0, unknown.length());
    }

    @Test
    public void retainsUpgradeDecisionWithoutSourceContent() throws Exception {
        JSONObject details = retained("storage", "history.sqlite-migration-failed", new JSONObject()
            .put("stage", "verify-activation").put("lowSpace", true).put("fallback", false)
            .put("title", "private").put("key", "private").put("processed", 16));
        assertEquals("verify-activation", details.getString("stage"));
        assertTrue(details.getBoolean("lowSpace"));
        assertFalse(details.getBoolean("fallback"));
        assertEquals(16, details.getInt("processed"));
        assertFalse(details.toString().contains("private"));
        assertEquals(0, retained("storage", "history.sqlite-migration-retry", new JSONObject()
            .put("stage", "private").put("lowSpace", "private").put("fallback", "private")).length());
    }

    @Test
    public void retainsOnlyApprovedRecoveryStagesAndNoPrivateText() throws Exception {
        JSONObject details = retained("storage", "history.vault-failed", new JSONObject()
            .put("stage", "restore-automatic").put("restoreStage", "originals").put("processed", 513)
            .put("reason", "unconfirmed").put("localKey", "backupUnresolvedHistory")
            .put("title", "private").put("fileName", "private"));
        assertEquals("originals", details.getString("restoreStage"));
        assertEquals("restore-automatic", details.getString("stage"));
        assertEquals("unconfirmed", details.getString("reason"));
        assertEquals(513, details.getInt("processed"));
        assertEquals("backupUnresolvedHistory", details.getString("localKey"));
        assertFalse(details.toString().contains("private"));
        JSONObject unknown = retained("storage", "history.vault-failed", new JSONObject()
            .put("restoreStage", "private").put("localKey", "private").put("reason", "private"));
        assertEquals(0, unknown.length());
    }

    @Test
    public void retainsEvidenceOfPartialHistoryLossWithoutChatContents() throws Exception {
        JSONObject compared = retained("storage", "history.primary-rows-missing", new JSONObject()
            .put("sessionCount", 1).put("protectedCount", 3).put("missingCount", 2)
            .put("sessionId", "private-id").put("title", "private-title"));
        assertEquals(1, compared.getInt("sessionCount"));
        assertEquals(3, compared.getInt("protectedCount"));
        assertEquals(2, compared.getInt("missingCount"));
        assertEquals(3, compared.length());
        JSONObject result = retained("storage", "history.vault-restored", new JSONObject()
            .put("restoredCount", 2).put("keptCount", 1).put("missingOriginalCount", 0)
            .put("skippedCount", 0).put("partial", true).put("content", "private-body"));
        assertEquals(2, result.getInt("restoredCount"));
        assertEquals(1, result.getInt("keptCount"));
        assertEquals(0, result.getInt("missingOriginalCount"));
        assertEquals(0, result.getInt("skippedCount"));
        assertEquals(true, result.getBoolean("partial"));
        assertFalse(result.has("content"));
    }

    @Test
    public void keepsOnlyKnownStartupRouteValues() throws Exception {
        String[] sources = { "native", "database", "legacy" };
        for (int index = 0; index < sources.length; index++) {
            String preferenceSource = sources[index];
            String selectionSource = sources[(index + 1) % sources.length];
            String page = index % 2 == 0 ? "last-chat" : "new-chat";
            JSONObject details = retained("app", "startup.chat-route", new JSONObject()
                .put("startupPreferenceSource", preferenceSource)
                .put("lastSelectionSource", selectionSource)
                .put("startupPage", page)
                .put("chatTitle", "synthetic private title"));
            assertEquals(preferenceSource, details.getString("startupPreferenceSource"));
            assertEquals(selectionSource, details.getString("lastSelectionSource"));
            assertEquals(page, details.getString("startupPage"));
            assertFalse(details.has("chatTitle"));
        }
        JSONObject rejected = retained("app", "startup.chat-route", new JSONObject()
            .put("startupPreferenceSource", "last-chat")
            .put("lastSelectionSource", "synthetic private path")
            .put("startupPage", "database"));
        assertEquals(0, rejected.length());
        JSONObject outOfScope = retained("app", "unhandled-rejection", new JSONObject()
            .put("startupPreferenceSource", "database")
            .put("startupPage", "last-chat"));
        assertEquals(0, outOfScope.length());
    }

    @Test
    public void keepsVerifiedHistoryCountsAndAllowedReasonsWithoutInferringDamage() throws Exception {
        String[] reasons = {
            "empty-after-known-history", "unreadable", "read-timeout", "checkpoint-timeout", "selection-uncertain"
        };
        for (String reason : reasons) {
            JSONObject details = retained("storage", "history.startup-read-failed", new JSONObject()
                .put("historyReason", reason)
                .put("name", "HistoryMissingError")
                .put("canStartFresh", false)
                .put("previousSessionCount", 8)
                .put("activeCount", 0)
                .put("alternateCount", 0)
                .put("indexCount", 0));
            assertEquals(reason, details.getString("historyReason"));
            assertEquals("HistoryMissingError", details.getString("name"));
            assertFalse(details.getBoolean("canStartFresh"));
            assertEquals(8, details.getInt("previousSessionCount"));
            assertEquals(0, details.getInt("activeCount"));
            assertEquals(0, details.getInt("alternateCount"));
            assertEquals(0, details.getInt("indexCount"));
        }
        JSONObject repair = retained("storage", "history.retry-repaired", new JSONObject()
            .put("state", "both-empty")
            .put("historyReason", "leveldb-checksum-mismatch"));
        assertEquals("both-empty", repair.getString("state"));
        assertFalse(repair.has("historyReason"));
        JSONObject outOfScope = retained("backup", "import.failed", new JSONObject()
            .put("historyReason", "unreadable")
            .put("state", "both-empty"));
        assertEquals(0, outOfScope.length());
    }

    @Test
    public void retainsSaveTimingsAndRecognizesInterruptedStorageWrites() throws Exception {
        JSONObject timing = retained("storage", "history.chat-committed", new JSONObject()
            .put("snapshotMs", 25).put("transactionWaitMs", 340).put("commitMs", 250)
            .put("content", "fixture text"));
        assertEquals(25, timing.getInt("snapshotMs"));
        assertEquals(340, timing.getInt("transactionWaitMs"));
        assertEquals(250, timing.getInt("commitMs"));
        assertFalse(timing.has("content"));
        JSONObject conflict = retained("storage", "history.session-save-failed", new JSONObject()
            .put("reason", "conflict").put("name", "ChangedSessionError"));
        assertEquals("conflict", conflict.getString("reason"));
        assertEquals("ChangedSessionError", conflict.getString("name"));
    }

    @Test
    public void keepsCompressionDiagnosticsWithoutSummaryText() throws Exception {
        JSONObject details = retained("chat", "compression.strategy", new JSONObject()
            .put("phase", "leaf")
            .put("transport", "non-streaming")
            .put("strategy", "verify-with-non-streaming")
            .put("failureKey", "compressionFailedMissingTerminal")
            .put("windowTokens", 1000000)
            .put("requestedOutputTokens", 4096)
            .put("targetTokens", 518)
            .put("reportedInputTokens", 4735)
            .put("summaryText", "synthetic private summary"));
        assertEquals("leaf", details.getString("phase"));
        assertEquals("non-streaming", details.getString("transport"));
        assertEquals("verify-with-non-streaming", details.getString("strategy"));
        assertEquals("compressionFailedMissingTerminal", details.getString("failureKey"));
        assertEquals(1000000, details.getInt("windowTokens"));
        assertEquals(4096, details.getInt("requestedOutputTokens"));
        assertEquals(518, details.getInt("targetTokens"));
        assertEquals(4735, details.getInt("reportedInputTokens"));
        assertFalse(details.has("summaryText"));

        JSONObject unrelated = retained("chat", "reply.started", new JSONObject()
            .put("strategy", "verify-with-non-streaming"));
        assertFalse(unrelated.has("strategy"));
    }
}
