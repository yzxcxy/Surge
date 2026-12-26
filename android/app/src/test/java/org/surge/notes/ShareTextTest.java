package org.surge.notes;

import static org.junit.Assert.*;
import org.junit.Test;

public class ShareTextTest {
    @Test public void acceptsOnlyPlainText() {
        assertTrue(ShareText.accepts("text/plain"));
        assertTrue(ShareText.accepts("TEXT/PLAIN; charset=utf-8"));
        assertFalse(ShareText.accepts("text/html"));
        assertFalse(ShareText.accepts("image/png"));
        assertFalse(ShareText.accepts(null));
    }

    @Test public void keepsTitleAndLinkWithoutRepeatingTitle() {
        assertEquals("散步地图\nhttps://example.org", ShareText.compose("https://example.org ", "散步地图"));
        assertEquals("散步地图\n旧街", ShareText.compose("散步地图\r\n旧街", "散步地图"));
        assertEquals("记录一段文字", ShareText.compose(" 记录一段文字 ", null));
    }

    @Test public void ignoresMissingBodyAndKeepsPlainTextLiteral() {
        assertEquals("", ShareText.compose(null, "标题"));
        assertEquals("", ShareText.compose("  ", "标题"));
        assertEquals("<b>原文</b>", ShareText.compose("<b>原文</b>", ""));
    }
}
