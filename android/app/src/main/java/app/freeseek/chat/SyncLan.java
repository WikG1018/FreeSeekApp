package app.freeseek.chat;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/** Exactly one peer. JS authenticates and encrypts the contents of the length-prefixed frames. */
final class SyncLan implements Closeable {
    static final int LIMIT = 512 * 1024;
    static final int IDLE_MS = 120_000;
    private final AtomicBoolean reading = new AtomicBoolean();
    private final AtomicBoolean writing = new AtomicBoolean();
    private final AtomicBoolean accepting = new AtomicBoolean();
    private volatile ServerSocket server;
    private volatile Socket peer;
    private volatile boolean ready;
    private volatile boolean closed;

    static boolean privateAddress(InetAddress address) {
        return address instanceof Inet4Address && address.isSiteLocalAddress();
    }

    // Strict numeric addresses: no DNS, ambiguous octal notation or loopback aliases.
    static InetAddress address(String literal) throws IOException {
        if (literal == null || literal.length() > 15) throw new SyncFailure("SYNC_INVALID");
        String[] octets = literal.split("\\.", -1);
        if (octets.length != 4) throw new SyncFailure("SYNC_INVALID");
        byte[] bytes = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (!octets[i].matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(octets[i]) > 255) {
                throw new SyncFailure("SYNC_INVALID");
            }
            bytes[i] = (byte) Integer.parseInt(octets[i]);
        }
        InetAddress host = InetAddress.getByAddress(bytes);
        if (!privateAddress(host)) throw new SyncFailure("SYNC_INVALID");
        return host;
    }

    synchronized int listen(InetAddress local) throws IOException {
        if (closed) throw new SyncFailure("SYNC_CLOSED");
        if (server != null || peer != null) throw new SyncFailure("SYNC_BUSY");
        server = new ServerSocket();
        server.bind(new InetSocketAddress(local, 0), 1);
        server.setSoTimeout(IDLE_MS);
        return server.getLocalPort();
    }

    InetAddress accept() throws IOException {
        ServerSocket listener = server;
        if (closed || listener == null) throw new SyncFailure("SYNC_CLOSED");
        if (!accepting.compareAndSet(false, true)) throw new SyncFailure("SYNC_BUSY");
        Socket socket = listener.accept();
        try {
            listener.close();
            prepare(socket);
            return socket.getInetAddress();
        } catch (IOException error) {
            socket.close();
            throw error;
        }
    }

    void connect(InetAddress local, InetAddress remote, int port) throws IOException {
        if (port < 1024 || port > 65535) throw new SyncFailure("SYNC_INVALID");
        Socket socket;
        synchronized (this) {
            if (closed) throw new SyncFailure("SYNC_CLOSED");
            if (server != null || peer != null) throw new SyncFailure("SYNC_BUSY");
            peer = socket = new Socket();
        }
        socket.bind(new InetSocketAddress(local, 0));
        socket.connect(new InetSocketAddress(remote, port), 15_000);
        prepare(socket);
    }

    private synchronized void prepare(Socket socket) throws IOException {
        if (closed) throw new SyncFailure("SYNC_CLOSED");
        peer = socket;
        socket.setSoTimeout(IDLE_MS);
        socket.setTcpNoDelay(true);
        ready = true;
    }

    void send(String data) throws IOException {
        if (closed || !ready) throw new SyncFailure("SYNC_CLOSED");
        if (data == null || data.isEmpty()) throw new SyncFailure("SYNC_INVALID");
        if (data.length() > LIMIT) throw new SyncFailure("SYNC_TOO_LARGE");
        if (!writing.compareAndSet(false, true)) throw new SyncFailure("SYNC_BUSY");
        try {
            byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > LIMIT) throw new SyncFailure("SYNC_TOO_LARGE");
            DataOutputStream out = new DataOutputStream(peer.getOutputStream());
            out.writeInt(bytes.length);
            out.write(bytes);
            out.flush();
        } finally {
            writing.set(false);
        }
    }

    String receive() throws IOException {
        if (closed || !ready) throw new SyncFailure("SYNC_CLOSED");
        if (!reading.compareAndSet(false, true)) throw new SyncFailure("SYNC_BUSY");
        try {
            DataInputStream in = new DataInputStream(peer.getInputStream());
            int size = in.readInt();
            if (size == 0) throw new SyncFailure("SYNC_PROTOCOL");
            if (size < 0 || size > LIMIT) throw new SyncFailure("SYNC_TOO_LARGE");
            byte[] bytes = new byte[size];
            in.readFully(bytes);
            return SyncFailure.text(bytes);
        } finally {
            reading.set(false);
        }
    }

    @Override public synchronized void close() {
        closed = true;
        try { if (server != null) server.close(); } catch (IOException ignored) {}
        try { if (peer != null) peer.close(); } catch (IOException ignored) {}
    }
}
