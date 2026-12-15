package com.cianpixel.takohub;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

public final class MainActivity extends Activity {
    private WebView web;
    private Uri hub;
    private PermissionRequest pendingCamera;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(10, 10, 10));
        getWindow().setNavigationBarColor(Color.rgb(10, 10, 10));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 10, 10));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (sameOrigin(uri)) return false;
                if ("https".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!sameOrigin(request.getOrigin())) { request.deny(); return; }
                    for (String resource : request.getResources()) {
                        if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) { request.deny(); return; }
                    }
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) request.grant(request.getResources());
                    else { pendingCamera = request; requestPermissions(new String[]{Manifest.permission.CAMERA}, 1); }
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) { if (pendingCamera == request) pendingCamera = null; }
        });
        setContentView(web);
        String saved = getPreferences(MODE_PRIVATE).getString("hub_origin", "");
        if (saved.isEmpty()) showHubAddress(false); else openHub(saved);
        checkForUpdates();
    }

    private void checkForUpdates() {
        new Thread(() -> {
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL("https://api.github.com/repos/cianpixel/tako/releases/latest").openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Accept", "application/vnd.github+json");
                connection.setRequestProperty("User-Agent", "Tako-Hub-Android");
                if (connection.getResponseCode() != 200) { connection.disconnect(); return; }
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                try (InputStream input = connection.getInputStream()) {
                    byte[] chunk = new byte[4096]; int count;
                    while ((count = input.read(chunk)) != -1 && buffer.size() < 1024 * 1024) buffer.write(chunk, 0, count);
                } finally { connection.disconnect(); }
                JSONObject release = new JSONObject(buffer.toString("UTF-8"));
                if (release.optBoolean("draft") || release.optBoolean("prerelease")) return;
                String tag = release.optString("tag_name");
                String version = tag.startsWith("v") ? tag.substring(1) : tag;
                if (!newerVersion(version, getPackageManager().getPackageInfo(getPackageName(), 0).versionName)) return;
                String expected = "Tako-" + version + "-android.apk";
                JSONArray assets = release.optJSONArray("assets");
                boolean available = false;
                if (assets != null) for (int i = 0; i < assets.length(); i++) if (expected.equals(assets.getJSONObject(i).optString("name"))) available = true;
                if (!available) return;
                Uri releasePage = Uri.parse("https://github.com/cianpixel/tako/releases/tag/" + Uri.encode(tag));
                runOnUiThread(() -> { if (!isFinishing() && !isDestroyed()) new AlertDialog.Builder(this).setTitle("Update available").setMessage("Tako Hub " + version + " is available.").setNegativeButton("Later", null).setPositiveButton("View release", (dialog, which) -> startActivity(new Intent(Intent.ACTION_VIEW, releasePage))).show(); });
            } catch (Exception ignored) { /* Check again next launch. */ }
        }).start();
    }

    private static boolean newerVersion(String candidate, String current) {
        if (candidate == null || current == null || !candidate.matches("\\d+\\.\\d+\\.\\d+") || !current.matches("\\d+\\.\\d+\\.\\d+")) return false;
        try {
            String[] a = candidate.split("\\."), b = current.split("\\.");
            for (int i = 0; i < 3; i++) { long left = Long.parseLong(a[i]), right = Long.parseLong(b[i]); if (left != right) return left > right; }
        } catch (NumberFormatException ignored) { }
        return false;
    }

    private boolean sameOrigin(Uri uri) {
        if (hub == null || uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        int port = uri.getPort() == -1 ? 443 : uri.getPort();
        int hubPort = hub.getPort() == -1 ? 443 : hub.getPort();
        return uri.getHost() != null && uri.getHost().equalsIgnoreCase(hub.getHost()) && port == hubPort;
    }

    private void openHub(String address) {
        Uri value = Uri.parse(address.trim());
        if (!"https".equalsIgnoreCase(value.getScheme()) || value.getHost() == null || value.getUserInfo() != null || value.getQuery() != null || value.getFragment() != null || !(value.getPath() == null || value.getPath().isEmpty() || value.getPath().equals("/"))) {
            Toast.makeText(this, "Enter an HTTPS Hub address, for example https://hub.example.com", Toast.LENGTH_LONG).show();
            showHubAddress(hub != null);
            return;
        }
        String origin = "https://" + value.getAuthority();
        hub = Uri.parse(origin);
        getPreferences(MODE_PRIVATE).edit().putString("hub_origin", origin).apply();
        web.loadUrl(origin + "/");
    }

    private void showHubAddress(boolean canCancel) {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setHint("https://hub.example.com");
        if (hub != null) input.setText(hub.toString());
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("Connect to Tako Hub").setMessage("Enter your Hub address.").setView(input).setPositiveButton("Connect", (d, which) -> openHub(input.getText().toString())).setCancelable(canCancel);
        if (canCancel) dialog.setNegativeButton("Cancel", null);
        dialog.show();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 1 && pendingCamera != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && sameOrigin(pendingCamera.getOrigin())) pendingCamera.grant(pendingCamera.getResources());
            else pendingCamera.deny();
            pendingCamera = null;
        }
    }
    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else new AlertDialog.Builder(this).setTitle("Tako Hub").setItems(new String[]{"Change Hub", "Exit"}, (dialog, item) -> {
            if (item == 0) showHubAddress(true); else finish();
        }).setNegativeButton("Cancel", null).show();
    }
    @Override protected void onDestroy() { if (pendingCamera != null) pendingCamera.deny(); web.destroy(); super.onDestroy(); }
}
