package app.freeseek.chat;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import java.io.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** 仅装在测试 APK；验证另一个 UID 能读取系统分享 URI，不向任何外部用户发送。 */
public class ShareReceiverActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if ("application/vnd.android.package-archive".equals(getIntent().getType())) {
            receiveInstaller();
            finish();
            return;
        }
        boolean matches = false;
        try {
            Uri uri = getIntent().getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri == null) throw new IOException("No URI");
            try (InputStream input = getContentResolver().openInputStream(uri);
                 ZipInputStream zip = new ZipInputStream(input)) {
                int entries = 0;
                long bytes = 0;
                byte[] buffer = new byte[8192];
                for (ZipEntry entry; (entry = zip.getNextEntry()) != null; zip.closeEntry()) {
                    if (++entries > 16) throw new IOException("Unexpected entry count");
                    int count;
                    long size = 0;
                    while ((count = zip.read(buffer)) != -1) {
                        bytes += count;
                        size += count;
                        if (bytes > 32L * 1024 * 1024) throw new IOException("Test size limit");
                    }
                    if (entry.getName().equals("manifest.json") && size > 0) matches = true;
                }
                android.util.Log.i("FreeSeekShareTest", "entries=" + entries + " bytes=" + bytes + " manifest=" + matches);
            }
        } catch (Exception error) {
            matches = false;
            android.util.Log.i("FreeSeekShareTest", "read failed: " + error.getClass().getSimpleName());
        }
        sendBroadcast(new Intent("app.freeseek.TEST_SHARE_RECEIVED").setPackage("app.freeseek.chat").putExtra("matches", matches));
        finish();
    }

    private void receiveInstaller() {
        Intent receipt = new Intent("app.freeseek.TEST_APK_RECEIVED").setPackage("app.freeseek.chat");
        Uri uri = getIntent().getParcelableExtra(Intent.EXTRA_STREAM);
        try (var cursor = getContentResolver().query(uri, null, null, null, null);
             var input = getContentResolver().openInputStream(uri)) {
            if (cursor == null || !cursor.moveToFirst() || input == null) throw new IOException("No APK");
            receipt.putExtra("name", cursor.getString(cursor.getColumnIndexOrThrow(android.provider.OpenableColumns.DISPLAY_NAME)));
            receipt.putExtra("size", cursor.getLong(cursor.getColumnIndexOrThrow(android.provider.OpenableColumns.SIZE)));
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[65536];
            for (int count; (count = input.read(buffer)) != -1;) digest.update(buffer, 0, count);
            receipt.putExtra("sha256", digest.digest());
        } catch (Exception error) {
            receipt.putExtra("error", error.getClass().getSimpleName());
        }
        sendBroadcast(receipt);
    }
}
