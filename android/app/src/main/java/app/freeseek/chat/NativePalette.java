package app.freeseek.chat;

/** Native window surfaces accept only opaque colors from the active application palette. */
final class NativePalette {
    private NativePalette() {}

    static int opaque(String color, int fallback) {
        return color != null && color.matches("#[0-9A-Fa-f]{6}")
            ? 0xff000000 | Integer.parseInt(color.substring(1), 16) : fallback;
    }
}
