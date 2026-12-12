package app.freeseek.chat;

import android.content.Context;
import android.net.wifi.WifiManager;
import com.getcapacitor.JSObject;
import java.io.Closeable;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/** Foreground rendezvous only. The encrypted datagrams never contain chat data. */
final class SyncDiscovery implements Closeable {
    private static final int PORT = 45839;
    private static final String GROUP = "239.255.92.36";
    private static final int LIMIT = 512;
    private final AtomicBoolean waiting = new AtomicBoolean();
    private final InetAddress group;
    private final MulticastSocket socket;
    private WifiManager.MulticastLock lock;
    private long window;
    private int count;

    SyncDiscovery(Context context, InetAddress local) throws IOException {
        group = InetAddress.getByName(GROUP);
        socket = new MulticastSocket(null);
        try {
            NetworkInterface adapter = NetworkInterface.getByInetAddress(local);
            if (adapter == null) throw new SyncFailure("SYNC_NO_LAN");
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(PORT));
            socket.setNetworkInterface(adapter);
            socket.setTimeToLive(1);
            WifiManager wifi = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                lock = wifi.createMulticastLock("FreeSeek:paired");
                lock.setReferenceCounted(false);
                lock.acquire();
            }
            socket.joinGroup(new InetSocketAddress(group, PORT), adapter);
        } catch (IOException | RuntimeException error) {
            close();
            throw error;
        }
    }

    void send(String data, String address, int port) throws IOException {
        if (data == null || !data.matches("[a-zA-Z0-9+/.=]{56,512}") || port < 1024 ||
                port > 65535 || (address == null && port != PORT)) throw new SyncFailure("SYNC_INVALID");
        InetAddress target = address == null ? group : SyncLan.address(address);
        byte[] bytes = data.getBytes(StandardCharsets.US_ASCII);
        socket.send(new DatagramPacket(bytes, bytes.length, target, port));
    }

    JSObject next() throws IOException {
        if (!waiting.compareAndSet(false, true)) throw new SyncFailure("SYNC_BUSY");
        try {
            long until = android.os.SystemClock.elapsedRealtime() + 30_000;
            byte[] buffer = new byte[LIMIT + 1];
            while (true) {
                long left = until - android.os.SystemClock.elapsedRealtime();
                if (left <= 0) return new JSObject();
                socket.setSoTimeout((int) left);
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try { socket.receive(packet); } catch (SocketTimeoutException idle) { return new JSObject(); }
                if (packet.getLength() > LIMIT || packet.getPort() < 1024 ||
                    !SyncLan.privateAddress(packet.getAddress())) continue;
                long now = android.os.SystemClock.elapsedRealtime();
                if (now - window > 1000) { window = now; count = 0; }
                if (++count > 32) continue;
                String data = new String(buffer, 0, packet.getLength(), StandardCharsets.US_ASCII);
                if (!data.matches("[a-zA-Z0-9+/.=]{56,512}")) continue;
                JSObject result = new JSObject();
                result.put("data", data);
                result.put("address", packet.getAddress().getHostAddress());
                result.put("port", packet.getPort());
                return result;
            }
        } finally { waiting.set(false); }
    }

    @Override public synchronized void close() {
        socket.close();
        if (lock != null && lock.isHeld()) lock.release();
    }
}
