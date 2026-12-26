package org.surge.notes;

import java.util.Locale;

/** Normalize a text share without resolving, opening or fetching its contents. */
final class ShareText {
    static final int MAX_LENGTH = 24000;

    private ShareText() {}

    static boolean accepts(String type) {
        if (type == null) return false;
        return "text/plain".equals(type.split(";", 2)[0].trim().toLowerCase(Locale.ROOT));
    }

    static String compose(CharSequence text, CharSequence subject) {
        if (text == null) return "";
        String body = text.toString().replace("\r\n", "\n").trim();
        if (body.isEmpty() || subject == null) return body;
        String title = subject.toString().trim();
        if (title.isEmpty() || body.startsWith(title)) return body;
        return title + "\n" + body;
    }
}
