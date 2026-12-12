package app.freeseek.chat;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** A single opt-in credential record. Never use a software password or store plaintext on failure. */
final class SyncSecrets {
    private final String alias;
    private static final String PROVIDER = "AndroidKeyStore";
    private static final int MAX_BYTES = 32 * 1024;
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BYTES = 16;
    private final AtomicFile file;

    SyncSecrets(Context context, boolean paired) {
        alias = paired ? "freeseek.sync.devices.v1" : "freeseek.sync.credentials.v1";
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), paired ? "sync-devices.bin" : "sync-credentials.bin"));
    }

    boolean exists() {
        return file.getBaseFile().exists();
    }

    private KeyStore store() throws Exception {
        KeyStore keys = KeyStore.getInstance(PROVIDER);
        keys.load(null);
        return keys;
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore keys = store();
        if (keys.containsAlias(alias)) return (SecretKey) keys.getKey(alias, null);
        if (!create) throw new IOException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }

    void save(String value) throws Exception {
        if (value == null || value.isEmpty() || value.length() > MAX_BYTES) throw new IOException();
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) throw new IOException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(alias.getBytes(StandardCharsets.UTF_8));
        byte[] nonce = cipher.getIV();
        byte[] encrypted = cipher.doFinal(bytes);
        if (nonce.length != NONCE_BYTES || encrypted.length != bytes.length + TAG_BYTES) throw new IOException();
        FileOutputStream out = file.startWrite();
        try {
            out.write(nonce);
            out.write(encrypted);
            file.finishWrite(out);
        } catch (Exception failure) {
            file.failWrite(out);
            throw failure;
        }
    }

    String read() throws Exception {
        try (DataInputStream in = new DataInputStream(file.openRead())) {
            long size = file.getBaseFile().length() - NONCE_BYTES;
            if (size <= TAG_BYTES || size > MAX_BYTES + TAG_BYTES) throw new IOException();
            byte[] nonce = new byte[NONCE_BYTES];
            byte[] encrypted = new byte[(int) size];
            in.readFully(nonce);
            in.readFully(encrypted);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(TAG_BYTES * 8, nonce));
            cipher.updateAAD(alias.getBytes(StandardCharsets.UTF_8));
            return SyncFailure.text(cipher.doFinal(encrypted));
        } catch (FileNotFoundException missing) {
            if (file.getBaseFile().exists()) throw missing;
            return null;
        }
    }

    void clear() throws Exception {
        file.delete();
        KeyStore keys = store();
        if (keys.containsAlias(alias)) keys.deleteEntry(alias);
        if (file.getBaseFile().exists()) throw new IOException();
    }
}
