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
