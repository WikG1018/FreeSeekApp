package app.freeseek.chat;

import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;

/** Only the proposed actions from the current observation can be applied.
 * The model never supplies a package, coordinate, text to type, or Android intent. */
final class PhonePilot {
    final boolean detail;
    final int signature, window;
    final List<String> options, topics, actions = new ArrayList<>();
    final JSObject observation;
    boolean sentImage;
    String visual = "";

    PhonePilot(PhoneFlow flow, PhoneReading task, PhoneScreen page, int window, int pages,
               boolean detail, List<String> options) {
        this.detail = detail;
        this.window = window;
        signature = page.signature;
        this.options = options;
        topics = detail ? java.util.Collections.emptyList() : page.targets.topics();
        if (detail) {
            if (!task.expanded && page.targets.count(PhoneTargets.Kind.EXPAND) == 1) actions.add("expand");
            if (page.canScroll() && task.detailScrolls < flow.pages && !task.feedback.equals("more-unchanged") &&
                    task.collected().length() < Math.min(task.remaining, PhoneReading.MAX_EXCERPT)) actions.add("more");
            actions.add("keep");
        } else {
            for (int i = 0; i < options.size(); i++) actions.add("pick" + (i + 1));
            for (int i = 0; i < topics.size(); i++) if (task.canTryTab(topics.get(i))) actions.add("tab" + (i + 1));
            if (task.canScrollResults(page, pages)) actions.add("next");
            if (task.size() > 0) actions.add("finish");
        }
        if (task.waits < 2) actions.add("wait");
        actions.add("skip");
        actions.add("handoff");
        observation = new JSObject().put("stage", detail ? "article" : "rank")
            .put("app", flow.app).put("query", flow.query).put("goal", flow.readCount)
            .put("titles", new JSONArray(options)).put("topics", new JSONArray(topics))
            .put("prior", task.prior()).put("feedback", task.feedback)
            .put("read", task.size()).put("actions", new JSONArray(actions));
        if (detail) {
            observation.put("title", task.title).put("visibleText", page.reading.excerpt())
                .put("previousText", task.collected()).put("hasGraphic", page.reading.hasGraphic);
        }
    }

    boolean matches(PhoneScreen page, int currentWindow, boolean article, List<String> current) {
        return signature == page.signature && currentWindow == window && detail == article &&
            options.equals(current) && (article || topics.equals(page.targets.topics())) &&
            (!sentImage || page.readingImageAllowed());
    }

    String accept(String proposed, String text) {
        if (!actions.contains(proposed)) return "unavailable";
        if (sentImage && detail && ("more".equals(proposed) || "keep".equals(proposed)) &&
                text != null && text.length() <= 1800) visual = text.trim();
        return proposed;
    }
}
