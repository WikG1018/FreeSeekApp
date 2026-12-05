package app.freeseek.chat;

import android.content.Context;
import android.os.Build;
import android.system.Os;
import android.util.Base64;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import java.io.*;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Fetch exact public registry releases. Chat messages, workspace contents and keys never enter a registry
 * request.
 */
final class RuntimePackages {
    private static final long SINGLE = 24L << 20, CACHE = 160L << 20;
    private static String hex(byte[] digest) {
        StringBuilder b = new StringBuilder(digest.length * 2);
        for (byte v : digest)
            b.append(String.format(Locale.ROOT, "%02x", v & 255));
        return b.toString();
    }
    private static byte[] hash(File f, String algo) throws Exception {
        MessageDigest h = MessageDigest.getInstance(algo);
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) != -1;)
                h.update(b, 0, n);
        }
        return h.digest();
    }
    private static void fetch(URL url, String host, long cap, OutputStream out) throws Exception {
        if (!url.getProtocol().equals("https") || !url.getHost().equals(host) || url.getUserInfo() != null
            || url.getPort() != -1)
            throw new IOException("registry-origin");
        HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(18000);
        conn.setInstanceFollowRedirects(false);
        try {
            if (conn.getResponseCode() != 200 || conn.getContentLengthLong() > cap)
                throw new IOException("registry-response");
            try (InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[32768];
                long count = 0;
                for (int n; (n = in.read(buf)) != -1;) {
                    count += n;
                    if (count > cap)
                        throw new IOException("registry-size");
                    out.write(buf, 0, n);
                }
            }
        } finally {
            conn.disconnect();
        }
    }
    private static void prune(File dir, long needed) {
        File[] entries = dir.listFiles();
        if (entries == null)
            return;
        Arrays.sort(entries, Comparator.comparingLong(File::lastModified));
        long total = 0;
        for (File entry : entries)
            total += entry.length();
        for (File f : entries)
            if (total + needed > CACHE || f.lastModified() < System.currentTimeMillis() - 30L * 86400000) {
                long size = f.length();
                if (f.delete())
                    total -= size;
            }
    }
    @RequiresApi(Build.VERSION_CODES.O)
    static synchronized JSObject obtain(Context context, String manager, String name, String version,
        String lock, boolean network) throws Exception {
        boolean npm = manager.equals("npm");
        if (!(npm || manager.equals("pip"))
            || !name.matches(
                npm ? "(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9_.-]{0,90}" : "[a-zA-Z0-9][a-zA-Z0-9_.-]{0,90}")
            || !version.matches("[0-9][a-zA-Z0-9.+_-]{0,63}"))
            throw new IOException("registry-spec");
        File dir = new File(context.getCacheDir(), "agent-package-cache");
        if (!dir.isDirectory() && !dir.mkdir())
            throw new IOException("storage");
        String key = hex(MessageDigest.getInstance("SHA-256").digest(
            (manager + "\n" + name + "\n" + version).getBytes(StandardCharsets.UTF_8)));
        File index = new File(dir, key + ".json");
        JSONObject meta = null;
        if (index.isFile() && index.length() < 4000)
            try {
                JSONObject saved =
                    new JSONObject(new String(Files.readAllBytes(index.toPath()), StandardCharsets.UTF_8));
                File blob = new File(dir, key + ".pkg");
                if (blob.isFile() && blob.length() <= SINGLE
                    && saved.getString("sha256").equals(hex(hash(blob, "SHA-256")))
                    && (lock.isEmpty() || lock.equals(saved.optString("integrity")))) {
                    index.setLastModified(System.currentTimeMillis());
                    blob.setLastModified(System.currentTimeMillis());
                    return new JSObject()
                        .put("name", saved.getString("name"))
                        .put("path", blob.getAbsolutePath())
                        .put("cached", true);
                }
            } catch (Exception ignored) {
            }
        if (!network)
            throw new IOException("registry-offline");
        String origin = npm ? "registry.npmjs.org" : "pypi.org";
        URL metadata = new URL("https://" + origin + (npm ? "/" : "/pypi/") + URLEncoder.encode(name, "UTF-8")
            + "/" + version + (npm ? "" : "/json"));
        ByteArrayOutputStream json = new ByteArrayOutputStream();
        fetch(metadata, origin, 2L << 20, json);
        meta = new JSONObject(json.toString("UTF-8"));
        String archive, filename, integrity;
        if (npm) {
            if (!name.equals(meta.optString("name")) || !version.equals(meta.optString("version")))
                throw new IOException("registry-identity");
            JSONObject dist = meta.getJSONObject("dist");
            archive = dist.getString("tarball");
            integrity = dist.getString("integrity");
            filename = name.replace("@", "").replace('/', '-') + "-" + version + ".tgz";
            if (!integrity.matches("sha512-[a-zA-Z0-9+/]{86}=="))
                throw new IOException("registry-hash");
        } else {
            JSONArray urls = meta.getJSONArray("urls");
            JSONObject wheel = null;
            for (int i = 0; i < urls.length(); i++) {
                JSONObject f = urls.getJSONObject(i);
                String n = f.optString("filename");
                if (!f.optBoolean("yanked")
                    && n.matches("[A-Za-z0-9_.+-]{1,180}-(py3|py2\\.py3)-none-any\\.whl")) {
                    wheel = f;
                    break;
                }
            }
            if (wheel == null)
                throw new IOException("registry-no-compatible-wheel");
            archive = wheel.getString("url");
            filename = wheel.getString("filename");
            integrity = "sha256:" + wheel.getJSONObject("digests").getString("sha256");
        }
        if (!lock.isEmpty() && !lock.equals(integrity))
            throw new IOException("registry-hash");
        prune(dir, SINGLE);
        File partial = new File(dir, key + ".part"), blob = new File(dir, key + ".pkg");
        try {
            try (OutputStream out = new FileOutputStream(partial)) {
                fetch(new URL(archive), npm ? origin : "files.pythonhosted.org", SINGLE, out);
            }
            String sha = hex(hash(partial, "SHA-256"));
            String actual = npm ? "sha512-" + Base64.encodeToString(hash(partial, "SHA-512"), Base64.NO_WRAP)
                                : "sha256:" + sha;
            if (!actual.equals(integrity))
                throw new IOException("registry-hash");
            Os.rename(partial.getPath(), blob.getPath());
            Files.write(index.toPath(),
                new JSONObject()
                    .put("integrity", integrity)
                    .put("sha256", sha)
                    .put("name", filename)
                    .toString()
                    .getBytes(StandardCharsets.UTF_8));
            return new JSObject()
                .put("name", filename)
                .put("path", blob.getAbsolutePath())
                .put("cached", false);
        } finally {
            partial.delete();
        }
    }
}
