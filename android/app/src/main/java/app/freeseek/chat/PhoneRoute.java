package app.freeseek.chat;

import android.content.res.Resources;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import org.json.JSONArray;

/** Resolve all destinations before leaving FreeSeek. Screen content can never add
 * a package, change the next query or become input to another app. */
final class PhoneRoute {
    record Stop(PhoneFlow flow, String owner, Intent intent) {}
    final List<Stop> stops = new ArrayList<>();
    final JSONArray reports = new JSONArray();
    final JSONArray articles = new JSONArray();
    boolean partial;
    int index;
    boolean multi() { return stops.size() > 1; }
    boolean reads() {
        for (Stop stop : stops) if (stop.flow.readCount > 0) return true;
        return false;
    }

    static boolean advance(String reason) {
        return switch (reason) {
            case "read", "read-partial", "read-unavailable", "results", "empty" -> true;
            default -> false;
        };
    }

    static List<PhoneFlow> requested(PhoneFlow first, JSONArray others) throws Exception {
        var tasks = new ArrayList<PhoneFlow>();
        tasks.add(first);
        if (others == null || others.length() == 0) return tasks;
        if (others.length() > 2 || !first.mode.equals("search") || !first.target.isEmpty()) throw new IllegalArgumentException();
        int total = first.readCount;
        for (int i = 0; i < others.length(); i++) {
            var flow = PhoneFlow.parse(others.getJSONObject(i));
            total += flow.readCount;
            if (!flow.mode.equals("search") || !flow.target.isEmpty() || total > PhoneFlow.MAX_ARTICLES)
                throw new IllegalArgumentException();
            tasks.add(flow);
        }
        return tasks;
    }

    int resolve(List<PhoneFlow> tasks, List<ResolveInfo> apps, String[] labels, String[] packages, Intent launcher) {
        var owners = new HashSet<String>();
        for (PhoneFlow flow : tasks) {
            int i = PhoneAccess.match(flow.app, labels, packages);
            if (i < 0) return i;
            var info = apps.get(i).activityInfo;
            if (!owners.add(info.packageName)) return -2;
            stops.add(new Stop(flow, info.packageName, new Intent(launcher).setClassName(info.packageName, info.name)));
        }
        return 0;
    }

    boolean authorized(PhoneAccess access, String chat, String reader) {
        for (Stop stop : stops) {
            if (stop.flow.readCount > 0) {
                if (!access.mayRead(chat, stop.owner, reader)) return false;
            } else if (!access.granted(chat, true) && !(multi() && reads() && access.maySearch(chat, stop.owner))) return false;
        }
        return true;
    }

    String preview(Resources words) {
        var text = new StringBuilder();
        for (Stop stop : stops) {
            if (multi()) text.append(1 + stops.indexOf(stop)).append(". ");
            text.append(words.getString(R.string.fs_open_named, stop.flow.app))
                .append("\n").append(stop.flow.preview(words)).append("\n\n");
        }
        return text.toString();
    }

    void save(String status, JSONArray items) {
        var flow = stops.get(index).flow;
        int size = items == null ? 0 : items.length();
        partial |= size < flow.readCount || status.equals("read-partial");
        reports.put(new JSObject().put("app", flow.app).put("status", status).put("count", size));
        for (int i = 0; i < size; i++) {
            var item = items.optJSONObject(i);
            if (item instanceof JSObject result) articles.put(result.put("app", flow.app));
        }
    }
}
