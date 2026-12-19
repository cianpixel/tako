package com.cianpixel.takohub;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import junit.framework.TestCase;

public final class WebFileSelectionTest extends TestCase {
    public void testSingleDocument() {
        Uri image = Uri.parse("content://media/images/1");
        Uri[] files = WebFileSelection.parse(Activity.RESULT_OK, new Intent().setData(image));
        assertEquals(1, files.length);
        assertEquals(image, files[0]);
    }

    public void testClipDataOnlyAndDuplicateUri() {
        Uri first = Uri.parse("content://media/images/1");
        Uri second = Uri.parse("content://media/images/2");
        ClipData clip = ClipData.newRawUri("photos", first);
        clip.addItem(new ClipData.Item(second));
        Intent result = new Intent();
        result.setClipData(clip);
        Uri[] files = WebFileSelection.parse(Activity.RESULT_OK, result);
        assertEquals(2, files.length);
        assertEquals(first, files[0]);
        assertEquals(second, files[1]);
        result.setData(first);
        assertEquals(2, WebFileSelection.parse(Activity.RESULT_OK, result).length);
    }

    public void testCancelAndEmptyResult() {
        assertNull(WebFileSelection.parse(Activity.RESULT_CANCELED, new Intent().setData(Uri.parse("content://media/images/1"))));
        assertNull(WebFileSelection.parse(Activity.RESULT_OK, null));
        assertNull(WebFileSelection.parse(Activity.RESULT_OK, new Intent()));
    }

    public void testRejectsPrivateFileAndUpdateProvider() {
        assertNull(WebFileSelection.parse(Activity.RESULT_OK, new Intent().setData(Uri.parse("file:///data/data/com.cianpixel.takohub/private"))));
        assertNull(WebFileSelection.parse(Activity.RESULT_OK, new Intent().setData(Uri.parse("content://com.cianpixel.takohub.update/update.apk"))));
    }
}
