package app.freeseek.chat;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import app.freeseek.chat.PhoneAssistService.SearchAttempt.Step;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Build;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.EditorInfo;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;

/** Screen inspection rules that make cross-app assistance usable without widening its actions. */
public class PhoneScreenAssistTest {
    private final Instrumentation inst = InstrumentationRegistry.getInstrumentation();

    private String fixtureId;

    private void start(String scenario) {
        fixtureId = "freeseek-fixture-" + android.os.SystemClock.elapsedRealtimeNanos();
        Intent intent = new Intent(inst.getContext(), PhoneFixtureActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
            .putExtra("fixtureId", fixtureId)
            .putExtra("scenario", scenario)
            .putExtra("sensitive", scenario.equals("sensitive"))
            .putExtra("imeSearch", !scenario.equals("home"));
        // The component is in the test APK, but instrumentation runs under the
        // target app's UID. Launch as the actual caller, including on Android 11.
        inst.getTargetContext().startActivity(intent);
    }

    // The fixture has its own process. Wait for its window and expected controls,
    // not an arbitrary delay or whichever foreground window happens to appear first.
    @SuppressWarnings("deprecation")
    private PhoneScreen awaitPage(java.util.function.Predicate<PhoneScreen> ready) throws Exception {
        return awaitPage(searchFlow(), false, ready);
    }

    @SuppressWarnings("deprecation")
    private PhoneScreen awaitPage(PhoneFlow flow, boolean verifying, java.util.function.Predicate<PhoneScreen> ready) throws Exception {
        String owner = inst.getContext().getPackageName();
        long deadline = android.os.SystemClock.uptimeMillis() + 6000;
        while (android.os.SystemClock.uptimeMillis() < deadline) {
            AccessibilityNodeInfo root = inst.getUiAutomation().getRootInActiveWindow();
            if (root != null) {
                if (owner.equals(String.valueOf(root.getPackageName()))
                        && !root.findAccessibilityNodeInfosByText(fixtureId).isEmpty()) {
                    PhoneScreen page = new PhoneScreen(root, owner, flow, false, verifying);
                    if (ready.test(page)) return page;
                    page.close();
                } else root.recycle();
            }
            Thread.sleep(60);
        }
        throw new AssertionError("Fixture did not reach the expected state");
    }

    private PhoneScreen filled(String scenario, PhoneAssistService.SearchAttempt attempt) throws Exception {
        start(scenario);
        try (PhoneScreen before = awaitPage(PhoneScreen::hasField)) {
            attempt.begin(before);
            assertTrue(before.fill(searchFlow()));
        }
        return awaitPage(page -> page.entered);
    }

    private PhoneFlow searchFlow() throws Exception {
        return PhoneFlow.parse(new JSONObject().put("action", "search")
            .put("app", "示例书店").put("query", "科幻"));
    }

    @Test public void readingRequiresBoundedSearchAndAnExplicitScope() throws Exception {
        var input = new JSONObject().put("action", "search").put("app", "示例书店").put("query", "科幻");
        assertEquals(0, PhoneFlow.parse(input).readCount);
        assertEquals(3, PhoneFlow.parse(input.put("read_count", 3)).readCount);
        for (Object count : new Object[]{0, -1, 13, 1.5, "2", true}) {
            try {
                PhoneFlow.parse(input.put("read_count", count));
                org.junit.Assert.fail("Invalid read count accepted");
            } catch (IllegalArgumentException expected) { /* rejected */ }
        }
        try {
            PhoneFlow.parse(input.put("read_count", 3).put("open_detail", true).put("target", "指定标题"));
            org.junit.Assert.fail("Named scope broadened");
        } catch (IllegalArgumentException expected) { /* rejected */ }
    }

    @Test public void openingDetailsCannotTurnIntoASideEffect() throws Exception {
        for (String label : new String[]{"发送消息","删除记录","立即下载","支付","Confirm order","Follow","分享","同意并继续"}) {
            try {
                PhoneFlow.parse(new JSONObject().put("action","find").put("app","示例书店")
                    .put("target",label).put("open_detail",true));
                org.junit.Assert.fail("Unsafe target accepted: " + label);
            } catch (IllegalArgumentException expected) { /* no launch */ }
        }
        assertFalse(PhoneTargets.readable("广告"));
        assertFalse(PhoneTargets.readable("Skip ad"));
        assertTrue(PhoneTargets.readable("第 15 册"));
    }

    private PhoneFlow namedItem() throws Exception {
        return PhoneFlow.parse(new JSONObject().put("action","find").put("app","示例书店")
            .put("target","第 15 册").put("open_detail",true));
    }

    @Test public void plainCardIsClickableButSelectionButtonsAndRecycledRowsAreNot() throws Exception {
        var automation = inst.getUiAutomation();
        var old = automation.getServiceInfo();
        var options = automation.getServiceInfo();
        options.flags |= android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(options);
        try {
            for (String scenario : new String[]{"rowPlain","rowWithAction","rowSelection","rowReused"}) {
                start(scenario);
                try (var p = awaitPage(namedItem(),false, page -> page.targets.exactText)) {
                    boolean allowed = scenario.equals("rowPlain") || scenario.equals("rowReused");
                    assertEquals(scenario, allowed ? 1 : 0, p.targets.count(PhoneTargets.Kind.DETAIL));
                    if (scenario.equals("rowReused")) Thread.sleep(1150);
                    assertEquals(scenario,scenario.equals("rowPlain"),p.targets.click(PhoneTargets.Kind.DETAIL,0));
                }
            }
        } finally { automation.setServiceInfo(old); }
    }

    @Test public void toolbarPinIsNotAPasscodeAndOnlyTheNamedNoteCanComplete() throws Exception {
        var automation = inst.getUiAutomation();
        var old = automation.getServiceInfo();
        var info = automation.getServiceInfo();
        info.flags |= android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(info);
        try {
            start("noteEditor");
            try (var page = awaitPage(namedItem(),true,p -> p.sensitive || p.targets.openedNote())) {
                assertFalse(page.sensitive);
                assertTrue(page.targets.openedTitle());
                assertFalse(page.imageAllowed());
                assertFalse(page.hasField());
            }
            try (var page = awaitPage(namedItem(),false,p -> true)) { assertTrue(page.sensitive); }
            start("pinInput");
            try (var page = awaitPage(namedItem(),true,p -> true)) {
                assertTrue(page.sensitive);
                assertFalse(page.imageAllowed());
            }
        } finally { automation.setServiceInfo(old); }
    }

    @Test public void searchIconInPassiveLabelCanOpenTheSearchField() throws Exception {
        start("searchIcon");
        try (var p = awaitPage(page -> page.targets.count(PhoneTargets.Kind.SEARCH) == 1)) {
            assertTrue(p.targets.click(PhoneTargets.Kind.SEARCH,0));
        }
        try (var field = awaitPage(PhoneScreen::hasField)) { assertFalse(field.occupied); }
    }

    @Test public void liveListWithNoHeadingOrSubmitButtonFinishesSearch() throws Exception {
        var automation = inst.getUiAutomation();
        var old = automation.getServiceInfo();
        var info = automation.getServiceInfo();
        info.flags |= android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(info);
        try {
            var attempt = new PhoneAssistService.SearchAttempt();
            try (var p = filled("liveList", attempt)) {
                assertTrue(p.entered);
                assertFalse(p.evidence().heading());
                assertEquals(Step.RESULTS,attempt.next(p,false,1200));
            }
        } finally { automation.setServiceInfo(old); }
    }

    @Test public void waitingForAnAutomaticFilterDoesNotRequestEnter() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        // The entered text and the filter status are separate accessibility
        // updates. Neither intermediate state may dispatch a second search.
        try (var first = filled("delayedFilter", attempt)) {
            assertEquals(Step.WAIT, attempt.next(first, false, 0));
        }
        try (var p = awaitPage(page -> page.entered && page.loading)) {
            assertTrue(p.loading);
            assertEquals(Step.WAIT,attempt.next(p,false,5100));
            assertEquals(Step.WAIT,attempt.next(p,false,11200));
            assertEquals(Step.UNVERIFIED,attempt.next(p,false,15000));
        }
        var before = new PhoneScreen.Evidence(false,false,false,0,3,45);
        assertFalse(before.filteredSince(before));
        assertFalse(new PhoneScreen.Evidence(false,false,false,0,1,0).filteredSince(before));
        assertTrue(new PhoneScreen.Evidence(false,false,false,0,1,45).filteredSince(before));
    }

    @Test public void clickableLoginButtonDoesNotEndAssistance() throws Exception {
        start("home");
        try (PhoneScreen page = awaitPage(p -> p.sensitive || p.hasButton())) {
            assertFalse(page.sensitive);
            assertTrue(page.hasButton());
            assertTrue(page.openSearch());
        }
        try (PhoneScreen page = awaitPage(PhoneScreen::hasField)) {
            assertFalse(page.sensitive);
        }
    }

    @Test public void onlyAnUnambiguousAdSkipCanBeClicked() throws Exception {
        for (String scenario : new String[]{"systemPrompt", "decoy", "twoSkips", "onboarding"}) {
            start(scenario);
            try (PhoneScreen page = awaitPage(p -> p.sensitive || p.splash)) {
                assertFalse(scenario, page.skipAd());
                if ("systemPrompt".equals(scenario)) assertEquals("permission", page.barrier);
            }
        }
        for (String scenario : new String[]{"advert", "adBadge"}) {
            start(scenario);
            try (PhoneScreen page = awaitPage(PhoneScreen::canSkip)) {
                assertTrue(page.skipAd());
            }
            try (PhoneScreen page = awaitPage(p -> !p.splash)) {
                assertFalse(page.skipAd());
            }
        }
        assertTrue(PhoneScreen.skipLabel("5 秒 跳过"));
        assertTrue(PhoneScreen.skipLabel("Skip ad"));
        assertFalse(PhoneScreen.skipLabel("跳过并下载"));
        assertFalse(PhoneScreen.skipLabel("Skip and buy"));
    }

    @Test public void chatApprovalsStayOnThisDeviceAndCanBeRevoked() {
        var prefs = inst.getTargetContext().getSharedPreferences("fixture-approvals", 0);
        prefs.edit().clear().putBoolean("disclosed", true).apply();
        try {
            var a = new PhoneAccess(prefs);
            assertFalse("Old disclosure did not cover screenshots", a.consent());
            a.consent(true);
            assertFalse(a.automatic());
            a.allowRead("only-read", "app.one", "model-1");
            assertTrue(a.mayRead("only-read", "app.one", "model-1"));
            assertFalse("Reading cannot implicitly authorize other apps", a.granted("only-read", true));
            a.allowSearch("only-read", "app.two");
            assertTrue(a.maySearch("only-read", "app.two"));
            assertFalse(a.mayRead("only-read", "app.two", "text:model-1"));
            assertFalse(a.mayRead("only-read", "app.one", "with-images:model-1"));
            a.forget("only-read");
            assertFalse(a.maySearch("only-read", "app.two"));
            a.grant("first-chat", true);
            assertTrue(new PhoneAccess(prefs).granted("first-chat", true));
            assertFalse(a.granted("another-chat", true));
            assertFalse(a.mayRead("first-chat", "app.one", "model-1"));
            a.allowRead("first-chat", "app.one", "model-1");
            assertTrue(new PhoneAccess(prefs).mayRead("first-chat", "app.one", "model-1"));
            assertFalse(a.mayRead("first-chat", "app.one", "model-2"));
            assertFalse(a.mayRead("first-chat", "app.two", "model-1"));
            assertFalse(a.mayRead("another-chat", "app.one", "model-1"));
            assertFalse(prefs.getAll().toString().contains("app.one"));
            assertFalse(prefs.getAll().toString().contains("first-chat"));
            a.forget("first-chat");
            assertFalse(a.hasChats());
            a.grant("open", false);
            assertFalse(a.granted("open", true));
            a.automatic(true);
            assertTrue(a.granted("fresh", true));
            assertFalse(a.mayRead("fresh", "app.one", "model-1"));
            a.allowRead("fresh", "app.one", "model-1");
            assertTrue(a.mayRead("fresh", "app.one", "model-1"));
            a.forget("fresh");
            assertFalse(a.mayRead("fresh", "app.one", "model-1"));
            assertFalse(a.granted("", true));
            a.automatic(false);
            assertFalse(a.granted("fresh", true));
            assertFalse(a.granted("open", false));
            a.automatic(true);
            a.consent(false);
            assertFalse(a.granted("fresh", true));
            assertFalse(a.automatic());
            String[] apps = {"书店", "书店助手", "Book Store"};
            String[] ids = {"book", "other", "third"};
            assertEquals(0, PhoneAccess.match("书店", apps, ids));
            assertEquals(2, PhoneAccess.match("bookstore", apps, ids));
            assertEquals(-1, PhoneAccess.match("书", apps, ids));
            apps[1] = "书店";
            assertEquals(-2, PhoneAccess.match("书店", apps, ids));
        } finally { prefs.edit().clear().apply(); }
    }

    @Test public void privatePromptsStopEvenIfClickable() throws Exception {
        for (String scenario : new String[] {"sensitive", "payment", "otp"}) {
            start(scenario);
            try (PhoneScreen page = awaitPage(p -> true)) {
                assertTrue(scenario, page.sensitive);
                assertFalse(page.openSearch());
            }
        }
    }

    @Test public void enterDoesNotSendOrGuessAnUnknownAction() throws Exception {
        for (String scenario : new String[]{"send", "genericSend", "unlabelled"}) {
            var attempt = new PhoneAssistService.SearchAttempt();
            try (PhoneScreen page = filled(scenario, attempt)) {
                Step waiting = Build.VERSION.SDK_INT >= 33 && !scenario.equals("send") ? Step.CHECK_KEY : Step.WAIT;
                assertEquals(waiting, attempt.next(page, false, 1000));
                assertFalse(page.imeSearch(searchFlow()));
                assertEquals(waiting, attempt.next(page, false, 1500));
                assertEquals(Step.WAIT, attempt.next(page, false, 2450));
                assertEquals(Step.PROMPT, attempt.next(page, false, 4250));
                assertEquals(Step.WAIT, attempt.next(page, false, 5300));
                assertEquals(Step.HANDOFF, attempt.next(page, false, 23000));
            }
        }
    }

    @Test public void searchWithoutButtonSubmitsFromImeAction() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen page = filled("explicit", attempt)) {
            assertFalse(page.hasButton());
            if (Build.VERSION.SDK_INT < 30) {
                assertFalse("Older Android waits for manual or live results", page.imeSearch(searchFlow()));
                return;
            }
            assertEquals(Step.SUBMIT, attempt.next(page, false, 1000));
            assertTrue("The explicit IME search must work", page.imeSearch(searchFlow()));
        }
        try (PhoneScreen page = awaitPage(p -> p.results)) {
            assertEquals(Step.RESULTS, attempt.next(page, true, 800));
        }
    }

    @Test public void liveResultsPreemptButtonAndImeEvenWithFieldVisible() throws Exception {
        for (String mode : new String[]{"auto", "autoButton", "autoEmpty"}) {
            var attempt = new PhoneAssistService.SearchAttempt();
            try (PhoneScreen filled = filled(mode, attempt)) { assertTrue(filled.entered); }
            try (PhoneScreen page = awaitPage(p -> p.results || p.empty)) {
                assertTrue(page.entered);
                assertEquals(mode.equals("autoEmpty") ? Step.EMPTY : Step.RESULTS, attempt.next(page, false, 1000));
            }
        }
    }

    @Test public void staleEmptyLabelIsNotAResultAndSubmitOnlyRunsOnce() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen page = filled("stale", attempt)) {
            assertTrue(page.empty);
            assertEquals(Step.WAIT, attempt.next(page, false, 300));
            assertEquals(Step.SUBMIT, attempt.next(page, false, 1000));
            assertEquals(Step.WAIT, attempt.next(page, true, 2000));
            assertEquals(Step.WAIT, attempt.next(page, true, 5500));
            assertEquals(Step.UNVERIFIED, attempt.next(page, true, 12500));
        }
    }

    @Test public void suggestionsDoNotCountAsResults() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen first = filled("suggest", attempt)) { assertTrue(first.entered); }
        try (PhoneScreen page = awaitPage(p -> p.suggestions)) {
            assertFalse(page.results);
            assertEquals(Step.SUBMIT, attempt.next(page, false, 1000));
            assertEquals(Step.WAIT, attempt.next(page, false, 1500));
        }
    }

    @SuppressWarnings("deprecation")
    private AccessibilityNodeInfo awaitFocusedInput() throws Exception {
        long deadline = android.os.SystemClock.uptimeMillis() + 6000;
        while (android.os.SystemClock.uptimeMillis() < deadline) {
            var root = inst.getUiAutomation().getRootInActiveWindow();
            if (root != null) {
                try {
                    if (!root.findAccessibilityNodeInfosByText(fixtureId).isEmpty()) {
                        var input = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                        if (input != null) return input;
                    }
                } finally {
                    root.recycle();
                }
            }
            Thread.sleep(60);
        }
        throw new AssertionError("The current fixture did not expose an input focus");
    }

    @SuppressWarnings("deprecation")
    @Test public void recheckQueryAtThePointOfSubmission() throws Exception {
        try (PhoneScreen page = filled("explicit", new PhoneAssistService.SearchAttempt())) {
            AccessibilityNodeInfo input = awaitFocusedInput();
            try {
                assertEquals(inst.getContext().getPackageName(), String.valueOf(input.getPackageName()));
                assertEquals("科幻", input.getText().toString());
                var updated = new android.os.Bundle();
                updated.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "历史");
                assertTrue(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, updated));
            } finally {
                input.recycle();
            }
            try (PhoneScreen fresh = awaitPage(p -> p.occupied)) { assertFalse(fresh.entered); }
            assertFalse("Never submit text typed after inspection", page.imeSearch(searchFlow()));
        }
    }

    @Test public void genericEnterRequiresVerifiedSearchMetadataAndTheSameAppAndQuery() throws Exception {
        try (PhoneScreen page = filled("unlabelled", new PhoneAssistService.SearchAttempt())) {
            EditorInfo editor = new EditorInfo();
            editor.inputType = android.text.InputType.TYPE_CLASS_TEXT;
            editor.packageName = inst.getContext().getPackageName();
            for (int action : new int[]{EditorInfo.IME_ACTION_SEND, EditorInfo.IME_ACTION_DONE,
                    EditorInfo.IME_ACTION_GO, EditorInfo.IME_ACTION_UNSPECIFIED,
                    EditorInfo.IME_ACTION_SEARCH | EditorInfo.IME_FLAG_NO_ENTER_ACTION}) {
                editor.imeOptions = action;
                assertFalse(page.matchesEditor(editor, searchFlow()));
            }
            editor.imeOptions = EditorInfo.IME_ACTION_SEARCH;
            assertEquals(Build.VERSION.SDK_INT >= 33, page.matchesEditor(editor, searchFlow()));
            editor.actionLabel = "发送";
            assertFalse(page.matchesEditor(editor, searchFlow()));
            editor.actionLabel = null;
            editor.actionId = EditorInfo.IME_ACTION_SEND;
            assertFalse(page.matchesEditor(editor, searchFlow()));
            editor.actionId = 0;
            editor.packageName = "another.example";
            assertFalse(page.matchesEditor(editor, searchFlow()));
            editor.packageName = inst.getContext().getPackageName();
            assertFalse(page.matchesEditor(editor, PhoneFlow.parse(new JSONObject().put("action", "search")
                .put("app", "示例书店").put("query", "别人输入的词"))));
            editor.inputType |= android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE;
            assertFalse(page.matchesEditor(editor, searchFlow()));
        }
    }

    @Test public void aLateButtonOnlySubmitsTheExactApprovedQuery() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen first = filled("lateButton", attempt)) {
            if (!first.hasButton()) assertFalse(attempt.next(first, false, 950) == Step.SUBMIT);
        }
        try (PhoneScreen late = awaitPage(PhoneScreen::hasButton)) {
            assertFalse(late.results);
            assertEquals(Step.SUBMIT, attempt.next(late, false, 1700));
            assertTrue(late.submitButton(searchFlow()));
            assertEquals(Step.WAIT, attempt.next(late, false, 2200));
        }
        try (PhoneScreen result = awaitPage(p -> p.results)) {
            assertEquals(Step.RESULTS, attempt.next(result, true, 700));
        }
        var other = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen first = filled("otherQuery", other)) { assertTrue(first.entered); }
        try (PhoneScreen page = awaitPage(p -> p.suggestions)) {
            assertFalse(page.hasButton());
            assertFalse(page.results);
            assertFalse(page.submitButton(searchFlow()));
            assertEquals(Step.WAIT, other.next(page, false, 2500));
            assertEquals(Step.PROMPT, other.next(page, false, 4500));
        }
    }

    @Test public void manualTapCanContinueAfterFiveSecondsAndNeverResubmits() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen page = filled("unlabelled", attempt)) {
            assertFalse(page.hasButton());
            assertEquals(Step.PROMPT, attempt.next(page, false, 4500));
        }
        try (PhoneScreen page = filled("lateButton", new PhoneAssistService.SearchAttempt())) {
            assertTrue(page.entered);
        }
        try (PhoneScreen page = awaitPage(PhoneScreen::hasButton)) {
            assertEquals(Step.WAIT, attempt.next(page, false, 7000));
            assertTrue(attempt.deadline(false) > 18000);
            assertTrue(page.submitButton(searchFlow())); // simulate the user's tap
        }
        try (PhoneScreen result = awaitPage(p -> p.results)) {
            assertEquals(Step.RESULTS, attempt.next(result, false, 8200));
        }
    }

    @Test public void lateResultsAfterAutomaticSubmitAreAccepted() throws Exception {
        var attempt = new PhoneAssistService.SearchAttempt();
        try (PhoneScreen first = filled("lateResult", attempt)) { assertTrue(first.entered); }
        try (PhoneScreen result = awaitPage(p -> p.results)) {
            assertEquals(Step.RESULTS, attempt.next(result, true, 10500));
        }
    }
}
