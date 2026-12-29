package app.freeseek.chat;

import android.os.Build;

/** Separate observation from submission so a live search never receives an
 * extra Enter. A rejected action is also one attempt, not a reason to retry. */
final class PhoneSearchAttempt {
    enum Step { WAIT, FOCUS, SUBMIT, CHECK_KEY, PROMPT, RESULTS, EMPTY, HANDOFF, UNVERIFIED }
    private PhoneScreen.Evidence before;
    private boolean focused, attempted, loading, alreadyEntered;
    private long promptAt = -1;

    void markAttempted() { attempted = true; }

    void begin(PhoneScreen page) {
        before = page.evidence();
        alreadyEntered = page.entered;
    }

    Step next(PhoneScreen page, boolean submitted, long elapsed) {
        var now = page.evidence();
        // Never submit while the app itself is already searching. An exact
        // stale banner, a suggestion and a typed query are not evidence.
        if (now.empty() && !before.empty() && !page.suggestions && !page.loading) return Step.EMPTY;
        boolean heading = now.heading() && !before.heading();
        boolean matches = now.matches() != 0 && now.matches() != before.matches();
        boolean target = now.found() && !before.found();
        // Auto-search may leave the input in place. Do not treat an unrelated
        // recommendation or old empty-state banner as proof of completion.
        boolean leftEditor = !page.hasField();
        boolean resultPage = (submitted || leftEditor) && (matches || target);
        boolean live = page.entered && now.filteredSince(before);
        boolean visible = alreadyEntered && page.entered && (now.found() || page.reading != null) && now.matchingTitles() != 0;
        if (!now.empty() && (heading || (!page.suggestions && (resultPage || (matches && target) || live || visible))))
            return Step.RESULTS;
        if (page.loading && (submitted || page.entered) && promptAt < 0) loading = true;
        if (loading) return elapsed >= 15000 ? Step.UNVERIFIED : Step.WAIT;
        if (submitted) return elapsed >= 12000 ? Step.UNVERIFIED : Step.WAIT;
        // Once the user has been invited to submit, never race their tap.
        if (promptAt >= 0) return elapsed - promptAt >= 18000 ? Step.HANDOFF : Step.WAIT;
        if (elapsed >= 9000) return Step.UNVERIFIED;
        if (!page.entered || elapsed < 850) return Step.WAIT;
        if (attempted) return elapsed >= 2400 ? prompt(elapsed) : Step.WAIT;
        if (!page.hasButton() && page.needsFocus() && !focused && Build.VERSION.SDK_INT >= 30) {
            focused = true;
            return Step.FOCUS;
        }
        if (page.hasButton() || page.explicitSearch()) {
            attempted = true;
            return Step.SUBMIT;
        }
        // Give live results and delayed submit controls a chance to arrive.
        if (elapsed >= 4200) return prompt(elapsed);
        if (elapsed >= 2400) return Step.WAIT;
        return Build.VERSION.SDK_INT >= 33 && page.plainEnter() ? Step.CHECK_KEY : Step.WAIT;
    }

    private Step prompt(long elapsed) {
        promptAt = elapsed;
        return Step.PROMPT;
    }

    long deadline(boolean submitted) {
        return loading ? 15500 : submitted ? 12500 : promptAt >= 0 ? promptAt + 18500 : 9500;
    }
}
