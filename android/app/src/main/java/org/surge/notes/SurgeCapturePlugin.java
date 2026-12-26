package org.surge.notes;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** A one-way bridge. The app only saves after the user confirms in the preview. */
@CapacitorPlugin(name = "SurgeCapture")
public class SurgeCapturePlugin extends Plugin {
    static final String CAPTURE = "org.surge.notes.CAPTURE";
    static final String TODAY = "org.surge.notes.TODAY";

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String action = intent.getAction();
        JSObject event = new JSObject();
        if (Intent.ACTION_SEND.equals(action) && ShareText.accepts(intent.getType())) {
            try {
                String text = ShareText.compose(intent.getCharSequenceExtra(Intent.EXTRA_TEXT),
                    intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT));
                if (text.isEmpty()) return;
                if (text.length() > ShareText.MAX_LENGTH) {
                    event.put("action", "tooLong");
                } else {
                    event.put("action", "share");
                    event.put("text", text);
                }
            } catch (RuntimeException invalidExtras) {
                // A sender can provide an unsupported parcel instead of text.
                return;
            }
        } else if (CAPTURE.equals(action) || TODAY.equals(action)) {
            event.put("action", CAPTURE.equals(action) ? "capture" : "today");
        } else return;
        // BridgeActivity delivers the initial intent before JavaScript loads.
        notifyListeners("entry", event, true);
    }
}
