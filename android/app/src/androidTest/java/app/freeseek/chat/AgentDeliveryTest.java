package app.freeseek.chat;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcel;
import android.os.ResultReceiver;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class AgentDeliveryTest {
    private final Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();

    @Test public void localizedProgressAndPhoneConsentKeepTheirArguments() throws Exception {
        var preview = new JSONObject().put("action", "timer").put("seconds", 42);
        var calendar = new JSONObject().put("action", "calendar").put("text", "Book club")
            .put("start_ms", 1893456000000L).put("minutes", 38);
        var scroll = PhoneFlow.parse(new JSONObject().put("action", "scroll").put("app", "Books").put("pages", 17));
        var read = PhoneFlow.parse(new JSONObject().put("action", "search").put("app", "Books")
            .put("query", "fiction").put("read_count", 3));
        var find = PhoneFlow.parse(new JSONObject().put("action", "find").put("app", "Books")
            .put("target", "History").put("pages", 29));
        var state = LiveTaskProgress.State.of(LiveTaskProgress.Phase.READING, 2, 5);
        var names = new java.util.HashSet<String>();
        for (String tag : new String[]{"zh-CN","zh-TW","en-US","ja-JP","ko-KR","fr-FR","pt-BR",
                "es-ES","de-DE","id-ID","vi-VN","ru-RU","ar"}) {
            assertTrue(AppLanguage.valid(tag));
            var words = AppLanguage.localized(app, tag);
            names.add(words.getString(R.string.fs_recover_detail));
            var locale = words.getConfiguration().getLocales().get(0);
            assertTrue(PhoneActionsPlugin.describe(preview, words).preview().contains(String.format(locale, "%d", 42)));
            assertTrue(PhoneActionsPlugin.describe(calendar, words).preview().contains(String.format(locale, "%d", 38)));
            assertTrue(scroll.preview(words).contains(String.format(locale, "%d", 17)));
            assertTrue(read.preview(words).contains(String.format(locale, "%d", 3)));
            String target = find.preview(words);
            assertTrue(target.contains("History") && target.contains(String.format(locale, "%d", 29)));
            assertEquals("2/5", state.chip(words));
            assertTrue(state.detail(words).contains(words.getString(R.string.fs_live_reading)));
            String scope = words.getString(R.string.fs_read_scope, "EXCERPT", "MODEL");
            assertTrue(scope.contains("EXCERPT") && scope.contains("MODEL"));
            assertEquals(tag.equals("ar"), words.getConfiguration().getLayoutDirection() == android.view.View.LAYOUT_DIRECTION_RTL);
        }
        var english = AppLanguage.localized(app, "en-US");
        assertEquals("1 second", english.getQuantityString(R.plurals.fs_seconds, 1, 1));
        assertEquals("2 seconds", english.getQuantityString(R.plurals.fs_seconds, 2, 2));
        assertTrue(PhoneFlow.parse(new JSONObject().put("action", "scroll").put("app", "Books"))
            .preview(english).endsWith("1 page"));
        assertEquals(13, names.size());
        assertFalse(AppLanguage.valid("../ar"));
    }

    private Bundle checkPage(String html) throws Exception {
        ArrayBlockingQueue<Bundle> results = new ArrayBlockingQueue<>(1);
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override protected void onReceiveResult(int code, Bundle data) { results.offer(data); }
        };
        // The isolated app process only has platform and production classes on its classpath.
        Parcel parcel = Parcel.obtain();
        ResultReceiver remote;
        try {
            receiver.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            remote = ResultReceiver.CREATOR.createFromParcel(parcel);
        } finally {
            parcel.recycle();
        }
        app.startService(new Intent(app, HtmlCheckService.class).putExtra("html", html)
            .putExtra("inspectMotion", true).putExtra("reply", remote));
        Bundle result = results.poll(HtmlCheckService.REQUEST_MS, TimeUnit.MILLISECONDS);
        assertTrue("The isolated preview must return an observation", result != null);
        return result;
    }

    private void assertObserved(String html, int expected) throws Exception {
        Bundle result = checkPage(html);
        assertEquals(result.getString("stage") + " " + result.getString("detail", ""), "opened", result.getString("status"));
        assertEquals("observe", result.getString("stage"));
        assertEquals(expected, result.getInt("observed", -1));
    }

    @Test public void phoneProposalsNeverDialOrSendDirectly() throws Exception {
        assertTrue(ShareFiles.isDocumentName("演示.webm"));
        assertEquals("video/webm", ShareFiles.typeOf("演示.webm"));
        assertFalse(ShareFiles.isDocumentName("../演示.webm"));
        var dial = PhoneActionsPlugin.describe(new JSONObject().put("action", "dial").put("text", "12345"), AppLanguage.localized(app, "zh-CN"));
        assertEquals(Intent.ACTION_DIAL, dial.intent().getAction());
        assertEquals("tel:12345", dial.intent().getDataString());
        var share = PhoneActionsPlugin.describe(new JSONObject().put("action", "share_text").put("text", "示例"), AppLanguage.localized(app, "zh-CN"));
        assertEquals(Intent.ACTION_CHOOSER, share.intent().getAction());
        for (String invalid : new String[]{"intent", "call", "send", "dial", "timer", "alarm"}) {
            try {
                PhoneActionsPlugin.describe(new JSONObject().put("action", invalid).put("text", "*123#"), AppLanguage.localized(app, "en-US"));
                org.junit.Assert.fail("Accepted " + invalid);
            } catch (IllegalArgumentException expected) { /* Rejected before dispatch. */ }
        }
    }

    @Test public void assistancePageRangeAndDefaultsMatchTheTool() throws Exception {
        JSONObject input = new JSONObject().put("action","search").put("app","示例书店").put("query","历史");
        PhoneFlow flow = PhoneFlow.parse(input);
        assertEquals(12, flow.pages);
        assertEquals(1, PhoneFlow.parse(new JSONObject().put("action","scroll").put("app","示例书店")).pages);
        assertEquals(16, PhoneFlow.parse(new JSONObject(input.toString()).put("read_count",3)).pages);
        assertEquals(40, PhoneFlow.parse(new JSONObject(input.toString()).put("pages",40)).pages);
        assertTrue(flow.preview(AppLanguage.localized(app, "zh-CN")).contains("历史"));
    }

    @Test public void assistanceIsBoundedAndCannotIssueArbitraryCommands() throws Exception {
        JSONObject input = new JSONObject().put("action","search").put("app","示例书店").put("query","历史");
        for (String bad : new String[]{"tap","password","scroll","shell","submit","type","login"}) {
            try {
                PhoneFlow.parse(new JSONObject(input.toString()).put("action",bad));
                org.junit.Assert.fail("Unexpected action " + bad);
            } catch (IllegalArgumentException expected) { /* local flows only */ }
        }
        for (var invalid : new JSONObject[]{
            new JSONObject(input.toString()).put("query","支付密码"),
            new JSONObject(input.toString()).put("pages",0),
            new JSONObject(input.toString()).put("pages",41),
            new JSONObject(input.toString()).put("pages",2.5),
            new JSONObject(input.toString()).put("package","com.example"),
            new JSONObject(input.toString()).put("action","tap"),
            new JSONObject(input.toString()).put("query","one\ntwo")
        }) {
            try { PhoneFlow.parse(invalid); org.junit.Assert.fail("Unsafe arguments"); }
            catch (IllegalArgumentException expected) { /* expected */ }
        }
        assertTrue(PhoneFlow.restricted("com.android.settings","Settings"));
        assertTrue(PhoneFlow.restricted("com.android.permissioncontroller","Permissions"));
        assertTrue(PhoneFlow.restricted("com.bank.app","App"));
        assertTrue(PhoneFlow.restricted("example.client","银\u200b 行"));
        assertTrue(PhoneFlow.restricted("example.client","System Settings"));
        assertTrue(PhoneFlow.privateText("确 认 付\u200b款"));
        assertTrue(PhoneFlow.privateText("Ｐａｓｓｗｏｒｄ"));
        assertFalse(PhoneFlow.restricted("com.example.book","Bookshop"));
        assertTrue(PhoneFlow.privateText("请输入短信验证码"));
        assertTrue(PhoneFlow.privateText("Sign in to your account"));
        assertFalse(PhoneFlow.privateText("示例书店"));
        var sms = PhoneActionsPlugin.describe(new JSONObject().put("action","sms_draft")
            .put("number","12345").put("text","Hello"), AppLanguage.localized(app, "zh-CN"));
        assertEquals(Intent.ACTION_SENDTO, sms.intent().getAction());
        assertEquals("smsto:12345", sms.intent().getDataString());
        assertEquals("Hello", sms.intent().getStringExtra("sms_body"));
    }

    private java.util.List<byte[]> scene(String source, String config) throws Exception {
        var frames = new java.util.ArrayList<byte[]>();
        var done = new ArrayBlockingQueue<Bundle>(1);
        var callback = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                if (code == 1) frames.add(data.getByteArray("frame"));
                else done.offer(data);
            }
        };
        Parcel parcel = Parcel.obtain();
        ResultReceiver remote;
        try {
            callback.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            remote = ResultReceiver.CREATOR.createFromParcel(parcel);
        } finally { parcel.recycle(); }
        app.startService(new Intent(app, HtmlCheckService.class).putExtra("html", source)
            .putExtra("reply", remote).putExtra("scene", config).putExtra("job","test"));
        Bundle result = done.poll(24, TimeUnit.SECONDS);
        assertTrue("No result", result != null);
        assertEquals(result.toString(), "opened", result.getString("status"));
        return frames;
    }

    @Test public void capturesRealPixelsAndRecordsChangingFrames() throws Exception {
        if (Build.VERSION.SDK_INT < 28) return;
        String page = "<html><body style='margin:0;background:red'><button style='width:100vw;height:100vh;background:red' "
            + "onclick=\"this.style.background='blue'\">click</button></body></html>";
        var frames = scene(page, "{\"actions\":[{\"kind\":\"tap\",\"x\":100,\"y\":100}]}");
        assertEquals(1, frames.size());
        var image = android.graphics.BitmapFactory.decodeByteArray(frames.get(0), 0, frames.get(0).length);
        assertEquals(360, image.getWidth());
        int color = image.getPixel(30, 30);
        assertTrue("Expected blue after tap: " + color, android.graphics.Color.blue(color) > 190 && android.graphics.Color.red(color) < 40);
        image.recycle();
        var video = scene("<html><body><script>let n=0;setInterval(()=>document.body.style.background=(n++%2?'blue':'red'),100)</script></body></html>",
            "{\"video\":true,\"seconds\":1,\"landscape\":true}");
        assertEquals(15, video.size());
        assertEquals("WEBP", new String(video.get(0),8,4,java.nio.charset.StandardCharsets.US_ASCII));
        assertTrue("Static recording",video.stream().anyMatch(bytes -> !java.util.Arrays.equals(bytes, video.get(0))));
    }

    @Test public void packagedPageProbeChecksMotionAndTheEffectOfEachClick() throws Exception {
        String scene = "<html><body><div id='wheel' style='width:30px;height:30px;background:blue'></div>" +
            "<button id='control'>Pause</button><script>let moving=true,x=0;" +
            "function frame(){if(moving) wheel.style.transform='translateX('+(++x)+'px)';requestAnimationFrame(frame)}frame();" +
            "control.onclick=()=>{TOGGLE;control.textContent=control.textContent==='Pause'?'Resume':'Pause'};</script></body></html>";
        String working = scene.replace("TOGGLE", "moving=!moving");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            // Separate WebView data directories are available from API 28.
            Bundle unavailable = checkPage(working);
            assertEquals("unavailable", unavailable.getString("status"));
            assertFalse("An unavailable check must not claim it observed a page", unavailable.containsKey("observed"));
            return;
        }
        assertObserved(working, 7);
        assertObserved(scene.replace("TOGGLE", "void 0"), 1);
        assertObserved("<html><body><button>Pause</button></body></html>", 0);
    }

    @Test public void packagedGoalKernelResumesParallelReadsInOrderAfterAnError() throws Exception {
        AgentGoalKernel kernel = new AgentGoalKernel(app);
        JSONObject run = new JSONObject().put("id", "parallel").put("status", "running")
            .put("criteria", new JSONArray()).put("met", new JSONArray()).put("startedAt", 1)
            .put("totalRequests", 0).put("segmentRequests", 0).put("budgetRequests", 40);
        JSONArray links = new JSONArray();
        JSONArray calls = new JSONArray();
        for (int i = 0; i < 3; i++) {
            String url = "https://example.com/" + i;
            links.put(url);
            calls.put(new JSONObject().put("type", "tool_use").put("id", "call" + i)
                .put("name", "read_web_page").put("input", new JSONObject().put("url", url)));
        }
        JSONObject input = new JSONObject().put("run", run).put("protocol", "anthropic")
            .put("body", new JSONObject().put("messages", new JSONArray()))
            .put("files", new JSONArray()).put("links", links)
            .put("definitions", new JSONArray().put(new JSONObject().put("name", "read_web_page")
                .put("description", "read").put("parameters", new JSONObject())));
        JSONObject start = new JSONObject(kernel.call("next", kernel.call("create", input.toString()), 2));
        String reply = new JSONObject().put("type", "message").put("content", calls).toString();
        String received = kernel.call("apply", start.getJSONObject("state").toString(),
            new JSONObject().put("confirmed", true).put("content", reply).toString());
        JSONObject group = new JSONObject(kernel.call("next", received, 3));
        assertEquals(2, group.getJSONObject("effect").getJSONArray("more").length());
        String state = group.getJSONObject("state").toString();
        assertEquals(3, new JSONObject(kernel.call("view", state)).getJSONObject("readBatch").getInt("total"));
        String outcomes = new JSONObject().put("content", "first").put("more", new JSONArray()
            .put(new JSONObject().put("error", "timeout")).put(new JSONObject().put("content", "third"))).toString();
        JSONObject sent = new JSONObject(kernel.call("next", kernel.call("apply", state, outcomes), 4));
        JSONArray steps = sent.getJSONObject("state").getJSONArray("steps");
        JSONArray messages = sent.getJSONObject("effect").getJSONObject("body").getJSONArray("messages");
        JSONArray results = messages.getJSONObject(messages.length()-1).getJSONArray("content");
        for (int i = 0; i < 3; i++) {
            assertEquals(i == 1 ? "failed" : "done", steps.getJSONObject(i).getString("status"));
            assertEquals("call" + i, results.getJSONObject(i).getString("tool_use_id"));
        }
    }

    @Test public void packagedGoalKernelRechecksAnOldDeliveryClaim() throws Exception {
        AgentGoalKernel kernel = new AgentGoalKernel(app);
        JSONObject run = new JSONObject().put("id", "delivery-fixture").put("mode", "goal")
            .put("status", "running").put("criteria", new JSONArray().put("交付一个 Word 文件"))
            .put("met", new JSONArray().put(1)).put("requestLimit", 8).put("totalRequests", 1)
            .put("segmentRequests", 1).put("budgetRequests", 8).put("startedAt", 0);
        JSONObject input = new JSONObject().put("run", run).put("protocol", "openai")
            .put("delivery", new JSONObject().put("formats", new JSONArray().put(new JSONArray().put("docx"))).put("html", new JSONObject()))
            .put("body", new JSONObject().put("messages", new JSONArray())).put("files", new JSONArray()).put("links", new JSONArray())
            .put("definitions", new JSONArray());
        String state = kernel.call("create", input.toString());
        JSONObject stage = new JSONObject(kernel.call("next", state, 1));
        JSONObject message = new JSONObject().put("role","assistant").put("content","文件已经生成。");
        JSONObject response = new JSONObject().put("choices",new JSONArray().put(new JSONObject()
            .put("finish_reason","stop").put("message",message)));
        JSONObject checked = new JSONObject(kernel.call("apply", stage.getJSONObject("state").toString(),
            new JSONObject().put("confirmed",true).put("content",response.toString()).toString()));
        assertEquals("deliverable-missing", checked.getJSONObject("run").getString("reason"));
        assertEquals(0, checked.getJSONObject("run").getJSONArray("met").length());
        assertEquals("", checked.getString("answer"));
    }
}
