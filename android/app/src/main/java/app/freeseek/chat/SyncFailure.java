package app.freeseek.chat;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;

/** Only these codes, never addresses, credentials, response bodies or exception messages, cross the bridge. */
final class SyncFailure extends IOException {
    final String code;

    SyncFailure(String code) {
        super(code);
        this.code = code;
    }

    static String text(byte[] bytes) throws SyncFailure {
        try {
            return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException invalid) {
            throw new SyncFailure("SYNC_PROTOCOL");
        }
    }
}
