package app.freeseek.chat;

import static app.freeseek.chat.PhoneTargets.Kind;

/** Read-only navigation. A click is an attempt, never a receipt. */
final class PhoneNavigation {
    enum Step { WAIT, BACK, EXPAND, DONE, EXPANDED, UNKNOWN, NOT_EXPANDED }
    private int origin, beforeExpand;
    private long started;
    private boolean backing, expanding, opened;
    private int headingSamples;

    void begin(PhoneScreen page, long now) {
        origin = page.signature;
        started = now;
        opened = true;
    }

    void alreadyOpen(long now) {
        started = now;
        opened = true;
        fromList = false;
    }

    private boolean fromList = true;

    void extend(long elapsed) {
        if (opened) started += elapsed;
    }

    Step inspect(PhoneScreen page, boolean expand, long now) {
        var t = page.targets;
        long elapsed = now - started;
        if (backing) return page.signature == origin || elapsed > 3500 ? Step.UNKNOWN : Step.WAIT;
        if (expanding) {
            if (page.signature != beforeExpand && t.collapsed && t.exactText) return Step.EXPANDED;
            return elapsed > 4200 ? Step.NOT_EXPANDED : Step.WAIT;
        }
        if ((fromList && page.signature == origin) || page.suggestions || page.hasField()) {
            headingSamples = 0;
            return elapsed > 5500 ? Step.UNKNOWN : Step.WAIT;
        }
        // An unchanged result card, a loading spinner or an unrelated banner is not proof.
        boolean detail = t.openedTitle() || (t.singleStaticTitle() &&
            (t.count(Kind.BACK) == 1 || t.count(Kind.EXPAND) == 1 || t.collapsed));
        if (detail) {
            if (!expand) return Step.DONE;
            if (t.collapsed) return Step.EXPANDED;
            if (t.count(Kind.EXPAND) == 1) return Step.EXPAND;
            return elapsed > 4200 ? Step.NOT_EXPANDED : Step.WAIT;
        }
        // Only a verified in-app Back button is eligible, never a global Back gesture.
        if (fromList && elapsed >= 2400 && t.otherTitle && !t.exactText && !page.results && t.count(Kind.BACK) == 1) {
            if (++headingSamples >= 2) return Step.BACK;
        } else headingSamples = 0;
        return elapsed > 5500 ? Step.UNKNOWN : Step.WAIT;
    }

    void acted(Step step, PhoneScreen page, long now) {
        started = now;
        if (step == Step.BACK) backing = true;
        if (step == Step.EXPAND) {
            expanding = true;
            beforeExpand = page.signature;
        }
    }
}
