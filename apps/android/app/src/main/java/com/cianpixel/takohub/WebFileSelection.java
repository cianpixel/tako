package com.cianpixel.takohub;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import java.util.LinkedHashSet;

/** Normalize system document and photo picker results independently of WebView versions. */
final class WebFileSelection {
    static Uri[] parse(int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null) return null;
        LinkedHashSet<Uri> files = new LinkedHashSet<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) add(files, clip.getItemAt(i).getUri());
        }
        add(files, data.getData());
        return files.isEmpty() ? null : files.toArray(new Uri[0]);
    }

    private static void add(LinkedHashSet<Uri> files, Uri uri) {
        // Selected documents must come from a content provider, never app-private file paths.
        if (uri != null && "content".equalsIgnoreCase(uri.getScheme()) && uri.getAuthority() != null
                && !"com.cianpixel.takohub.update".equals(uri.getAuthority())) files.add(uri);
    }
}
