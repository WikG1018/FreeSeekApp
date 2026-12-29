package app.freeseek.chat;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.InterruptedIOException;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import okhttp3.Dns;
import okhttp3.OkHttpClient;
import okhttp3.Request;

@CapacitorPlugin(name = "SyncTransport", permissions = {
    @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" })
})
public class SyncTransportPlugin extends Plugin {
    private final ExecutorService io = Executors.newFixedThreadPool(6);
    private final ExecutorService vault = Executors.newSingleThreadExecutor();
    private final ScheduledThreadPoolExecutor deadlines = new ScheduledThreadPoolExecutor(1);
    private final ConcurrentHashMap<String, Job> active = new ConcurrentHashMap<>();
    private volatile Job prompting;
    private volatile SyncDiscovery discovery;
    private String discoveryId;
    private ScheduledFuture<?> discoveryTimeout;
    private volatile boolean stopped;

    private synchronized void closeDiscovery() {
        if (discoveryTimeout != null) discoveryTimeout.cancel(false);
        if (discovery != null) discovery.close();
        discovery = null;
        discoveryId = null;
    }

    private synchronized SyncDiscovery channel(String id) throws SyncFailure {
        if (!id.equals(discoveryId) || discovery == null) throw new SyncFailure("SYNC_CLOSED");
        if (discoveryTimeout != null) discoveryTimeout.cancel(false);
        discoveryTimeout = deadlines.schedule(() -> {
            synchronized (this) {
                if (id.equals(discoveryId)) closeDiscovery();
            }
        }, 90, TimeUnit.SECONDS);
        return discovery;
    }

    @PluginMethod public synchronized void discover(PluginCall call) {
        if (stopped || !granted()) { call.reject("SYNC_PERMISSION", "SYNC_PERMISSION"); return; }
        if (discoveryId != null) { call.reject("SYNC_BUSY", "SYNC_BUSY"); return; }
        try { discoveryId = id(call); }
        catch (SyncFailure error) { call.reject(error.code, error.code); return; }
        discoveryCall(call, discoveryId);
    }

    private void discoveryCall(PluginCall call, String opening) {
        io.execute(() -> {
            try {
                String key = id(call);
                if (opening != null) {
                    SyncDiscovery created = new SyncDiscovery(getContext(), localAddress());
                    synchronized (this) {
                        if (stopped || !opening.equals(discoveryId)) {
                            created.close();
                            throw new SyncFailure("SYNC_CLOSED");
                        }
                        discovery = created;
                        channel(key);
                    }
                } else if ("nextBeacon".equals(call.getMethodName())) {
                    call.resolve(channel(key).next());
                    return;
                } else {
                    channel(key).send(call.getString("data"), call.getString("address"), call.getInt("port", 45839));
                }
                call.resolve();
            } catch (Exception error) {
                synchronized (this) {
                    if (opening != null && opening.equals(discoveryId)) closeDiscovery();
                }
                String code = error instanceof SyncFailure failure ? failure.code :
                    error instanceof SecurityException ? "SYNC_PERMISSION" : "SYNC_NETWORK";
                call.reject(code, code);
            }
        });
    }
    @PluginMethod public void nextBeacon(PluginCall call) { discoveryCall(call, null); }
    @PluginMethod public void beacon(PluginCall call) { discoveryCall(call, null); }

    private static final class Client {
        static final OkHttpClient DAV = new OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).proxy(Proxy.NO_PROXY)
            .retryOnConnectionFailure(false).connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS).writeTimeout(45, TimeUnit.SECONDS)
            .callTimeout(60, TimeUnit.SECONDS).build();
    }

    @Override public void load() {
        deadlines.setRemoveOnCancelPolicy(true);
    }

    private final class Job {
        final String id;
        final SyncLan lan;
        final SyncDav dav;
        volatile String closed;
        private ScheduledFuture<?> timeout;
        private long generation;

        Job(String id, boolean cloud) {
            this.id = id;
            lan = cloud ? null : new SyncLan();
            dav = cloud ? new SyncDav() : null;
        }

        synchronized void reset() {
            if (closed != null) return;
            if (timeout != null) timeout.cancel(false);
            long tick = ++generation;
            timeout = deadlines.schedule(() -> {
                synchronized (this) {
                    if (generation == tick) stop("SYNC_TIMEOUT");
                }
            }, lan == null ? 60_000 : SyncLan.IDLE_MS, TimeUnit.MILLISECONDS);
        }

        synchronized void stop(String code) {
            if (closed != null) return;
            closed = code;
            if (timeout != null) timeout.cancel(false);
            if (lan != null) lan.close();
            if (dav != null) dav.close();
            active.remove(id, this);
        }
    }

    private static String id(PluginCall call) throws SyncFailure {
        String value = call.getString("id", "");
        if (!value.matches("[a-f0-9]{32}")) throw new SyncFailure("SYNC_INVALID");
        return value;
    }

    private synchronized Job reserve(PluginCall call, boolean cloud) throws SyncFailure {
        String id = id(call);
        if (active.size() >= 5 || active.containsKey(id)) throw new SyncFailure("SYNC_BUSY");
        if (!cloud) for (Job job : active.values()) if (job.lan != null) throw new SyncFailure("SYNC_BUSY");
        Job job = new Job(id, cloud);
        active.put(id, job);
        job.reset();
        return job;
    }

    private boolean granted() {
        return Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED;
    }

    private synchronized void ask(PluginCall call, Job job) throws SyncFailure {
        if (Boolean.TRUE.equals(call.getBoolean("automatic"))) throw new SyncFailure("SYNC_PERMISSION");
        if (job.closed != null) throw new SyncFailure(job.closed);
        if (prompting != null) throw new SyncFailure("SYNC_PERMISSION");
        prompting = job;
        getBridge().executeOnMainThread(() -> {
            if (job.closed != null) {
                prompting = null;
                call.reject(job.closed, job.closed);
                return;
            }
            try {
                requestPermissionForAlias("localNetwork", call, "permissionResult");
            } catch (RuntimeException unavailable) {
                prompting = null;
                job.stop("SYNC_PERMISSION");
                call.reject("SYNC_PERMISSION", "SYNC_PERMISSION");
            }
        });
    }

    @PermissionCallback private void permissionResult(PluginCall call) {
        Job job = prompting;
        prompting = null;
        if (job == null || call == null) return;
        if (job.closed == null && granted()) {
            run(call, job);
        } else {
            job.stop("SYNC_PERMISSION");
            call.reject(job.closed, job.closed);
        }
    }

    private static boolean local(InetAddress address) {
        byte[] bytes = address.getAddress();
        return address.isSiteLocalAddress() || address.isLinkLocalAddress() || address.isLoopbackAddress() ||
            (bytes.length == 16 && (bytes[0] & 0xfe) == 0xfc);
    }

    private InetAddress localAddress() throws Exception {
        ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        Network network = manager == null ? null : manager.getActiveNetwork();
        if (network != null) {
            NetworkCapabilities caps = manager.getNetworkCapabilities(network);
            LinkProperties link = manager.getLinkProperties(network);
            if (caps != null && link != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) {
                for (LinkAddress entry : link.getLinkAddresses()) {
                    if (SyncLan.privateAddress(entry.getAddress())) return entry.getAddress();
                }
            }
        }
        // A local hotspot may be active while the default route is cellular.
        for (NetworkInterface adapter : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!adapter.getName().matches("(?:wlan|swlan|eth|ap|softap|wifi)[0-9]+") ||
                !adapter.isUp() || adapter.isLoopback()) continue;
            for (InetAddress address : Collections.list(adapter.getInetAddresses())) {
                if (SyncLan.privateAddress(address)) return address;
            }
        }
        throw new SyncFailure("SYNC_NO_LAN");
    }

    private void cloud(PluginCall call, Job job) throws Exception {
        List<Request> requests = SyncDav.plan(call.getString("baseUrl"), call.getString("username"),
            call.getString("password"), call.getString("method"), call.getString("name"),
            call.getString("condition"), call.getString("data"));
        OkHttpClient client = Client.DAV;
        // Don't show a LAN permission dialog for public cloud storage. Pin checked answers for this request.
        if (!granted()) {
            List<InetAddress> addresses = Dns.SYSTEM.lookup(requests.get(0).url().host());
            for (InetAddress address : addresses) {
                if (local(address)) {
                    ask(call, job);
                    return;
                }
            }
            client = client.newBuilder().dns(host -> addresses).build();
        }
        SyncDav.Result result = job.dav.execute(client, requests);
        if (job.closed != null) throw new SyncFailure(job.closed);
        JSObject response = new JSObject().put("status", result.status);
        if (result.etag != null) response.put("etag", result.etag);
        if (result.data != null) response.put("data", result.data);
        job.stop("SYNC_CLOSED");
        call.resolve(response);
    }

    private void peer(PluginCall call, Job job) throws Exception {
        JSObject response = new JSObject();
        switch (call.getMethodName()) {
            case "listen" -> {
                if (!granted()) { ask(call, job); return; }
                InetAddress address = localAddress();
                response.put("port", job.lan.listen(address)).put("address", address.getHostAddress());
            }
            case "accept" -> {
                if (!SyncLan.privateAddress(job.lan.accept())) throw new SyncFailure("SYNC_INVALID");
            }
            case "connect" -> {
                InetAddress remote = SyncLan.address(call.getString("address"));
                int port = call.getInt("port", 0);
                if (port < 1024 || port > 65535) throw new SyncFailure("SYNC_INVALID");
                if (!granted()) { ask(call, job); return; }
                job.lan.connect(localAddress(), remote, port);
            }
            case "send" -> job.lan.send(call.getString("data"));
            case "receive" -> response.put("data", job.lan.receive());
            default -> throw new SyncFailure("SYNC_INVALID");
        }
        if (job.closed != null) throw new SyncFailure(job.closed);
        job.reset();
        call.resolve(response);
    }

    private boolean systemProxyConfigured() {
        try {
            ConnectivityManager network = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            return network != null && network.getDefaultProxy() != null;
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    static String directFailure(String code, boolean cloud, boolean proxy) {
        return cloud && proxy && ("SYNC_NETWORK".equals(code) || "SYNC_TIMEOUT".equals(code))
            ? "SYNC_DIRECT_PROXY" : code;
    }

    private void run(PluginCall call, Job job) {
        try {
            io.execute(() -> {
                try {
                    if (job.closed != null) throw new SyncFailure(job.closed);
                    if (job.dav != null) cloud(call, job);
                    else peer(call, job);
                } catch (Exception error) {
                    String code = job.closed != null ? job.closed
                        : error instanceof SyncFailure failure ? failure.code
                        : error instanceof SecurityException ? "SYNC_PERMISSION"
                        : error instanceof InterruptedIOException ? "SYNC_TIMEOUT" : "SYNC_NETWORK";
                    if (job.dav != null && error instanceof java.io.IOException
                            && !(error instanceof SyncFailure)) {
                        code = directFailure(code, true, systemProxyConfigured());
                        if ("SYNC_DIRECT_PROXY".equals(code)) {
                            DiagnosticsLog.warn(getContext(), "storage", "sync.dav-direct-failed", new JSObject());
                        }
                    }
                    if (!"SYNC_BUSY".equals(code)) job.stop(code);
                    call.reject(code, code);
                }
            });
        } catch (RejectedExecutionException stopped) {
            job.stop("SYNC_CLOSED");
            call.reject("SYNC_CLOSED", "SYNC_CLOSED");
        }
    }

    private void start(PluginCall call, boolean cloud) {
        try { run(call, reserve(call, cloud)); }
        catch (SyncFailure failure) { call.reject(failure.code, failure.code); }
    }

    private void existing(PluginCall call) {
        try {
            Job job = active.get(id(call));
            if (job == null || job.lan == null) throw new SyncFailure("SYNC_CLOSED");
            run(call, job);
        } catch (SyncFailure failure) { call.reject(failure.code, failure.code); }
    }

    @PluginMethod public void dav(PluginCall call) { start(call, true); }
    @PluginMethod public void listen(PluginCall call) { start(call, false); }
    @PluginMethod public void connect(PluginCall call) { start(call, false); }
    @PluginMethod public void accept(PluginCall call) { existing(call); }
    @PluginMethod public void send(PluginCall call) { existing(call); }
    @PluginMethod public void receive(PluginCall call) { existing(call); }
    @PluginMethod public void close(PluginCall call) {
        try {
            synchronized (this) {
                if (id(call).equals(discoveryId)) closeDiscovery();
            }
            Job job = active.get(id(call));
            if (job != null) job.stop("SYNC_CLOSED");
            call.resolve();
        } catch (SyncFailure failure) { call.reject(failure.code, failure.code); }
    }

    private void secret(PluginCall call) {
        vault.execute(() -> {
            try {
                SyncSecrets secrets = new SyncSecrets(getContext(), "peers".equals(call.getString("slot")));
                JSObject result = new JSObject();
                switch (call.getMethodName()) {
                    case "saveSecret" -> secrets.save(call.getString("value"));
                    case "hasSecret" -> result.put("present", secrets.exists());
                    case "readSecret" -> {
                        String value = secrets.read();
                        if (value != null) result.put("value", value);
                    }
                    case "clearSecret" -> secrets.clear();
                }
                call.resolve(result);
            } catch (Exception unavailable) { call.reject("SYNC_SECRET", "SYNC_SECRET"); }
        });
    }
    @PluginMethod public void saveSecret(PluginCall call) { secret(call); }
    @PluginMethod public void hasSecret(PluginCall call) { secret(call); }
    @PluginMethod public void readSecret(PluginCall call) { secret(call); }
    @PluginMethod public void clearSecret(PluginCall call) { secret(call); }

    @Override protected void handleOnStart() { stopped = false; }

    @Override protected void handleOnStop() {
        stopped = true;
        closeDiscovery();
        for (Job job : active.values()) job.stop("SYNC_CLOSED");
    }

    @Override protected void handleOnDestroy() {
        handleOnStop();
        deadlines.shutdownNow();
        io.shutdownNow();
        vault.shutdown();
    }
}
