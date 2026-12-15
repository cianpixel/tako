package com.cianpixel.takohub;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.view.WindowManager;
import android.text.InputType;
import android.webkit.PermissionRequest;
import android.webkit.JsPromptResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

public final class MainActivity extends Activity {
    private static final String DEFAULT_HUB = "https://tako-hub.cianpixel.cv";
    private WebView web;
    private Uri hub;
    private PermissionRequest pendingCamera;
    private boolean foreground;
    private String pendingNotification;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(10, 10, 10));
        getWindow().setNavigationBarColor(Color.rgb(10, 10, 10));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 10, 10));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " TakoHubAndroid/1");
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
            @Override public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                if (!"tako:agent-notification".equals(message) || !sameOrigin(Uri.parse(url))) return super.onJsPrompt(view, url, message, defaultValue, result);
                result.confirm("");
                if (!foreground || !("permission".equals(defaultValue) || "done".equals(defaultValue))) return true;
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    pendingNotification = defaultValue;
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
                } else showAgentNotification(defaultValue);
                return true;
            }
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
        int pad = dp(20);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(pad, dp(12), pad, dp(4));

        TextView description = new TextView(this);
        description.setText("Enter the address of your Tako Hub. You can change it later.");
        description.setTextColor(Color.rgb(172, 172, 172));
        description.setTextSize(14);
        content.addView(description);

        TextView label = new TextView(this);
        label.setText("Hub address");
        label.setTextColor(Color.rgb(220, 220, 220));
        label.setTextSize(13);
        label.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(-1, -2);
        labelParams.topMargin = dp(20);
        content.addView(label, labelParams);

        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://hub.example.com");
        input.setText(hub != null ? hub.toString() : DEFAULT_HUB);
        input.setTextColor(Color.WHITE);
        input.setHintTextColor(Color.rgb(120, 120, 120));
        input.setTextSize(14);
        input.setPadding(dp(12), 0, dp(12), 0);
        GradientDrawable inputBackground = new GradientDrawable();
        inputBackground.setColor(Color.rgb(24, 24, 24));
        inputBackground.setCornerRadius(dp(10));
        inputBackground.setStroke(dp(1), Color.rgb(75, 75, 75));
        input.setBackground(inputBackground);
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(-1, dp(48));
        inputParams.topMargin = dp(8);
        content.addView(input, inputParams);

        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("Connect to Tako Hub").setView(content).setPositiveButton("Connect", (d, which) -> openHub(input.getText().toString())).setCancelable(canCancel);
        if (canCancel) dialog.setNegativeButton("Cancel", null);
        AlertDialog shown = dialog.create();
        shown.setOnShowListener(ignored -> {
            shown.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(Color.WHITE);
            shown.getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(Color.LTGRAY);
        });
        shown.show();
        shown.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override protected void onPause() {
        foreground = false;
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (web != null) web.onResume();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 1 && pendingCamera != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && sameOrigin(pendingCamera.getOrigin())) pendingCamera.grant(pendingCamera.getResources());
            else pendingCamera.deny();
            pendingCamera = null;
        }
        if (requestCode == 2 && pendingNotification != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) showAgentNotification(pendingNotification);
            pendingNotification = null;
        }
    }
    private void showAgentNotification(String kind) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("agent-activity", "Agent activity", NotificationManager.IMPORTANCE_DEFAULT));
        Intent intent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, "agent-activity")
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle("Tako Hub")
            .setContentText("permission".equals(kind) ? "An agent needs your attention." : "An agent finished its work.")
            .setContentIntent(open).setAutoCancel(true).build();
        manager.notify("permission".equals(kind) ? 1 : 2, notification);
    }
    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else new AlertDialog.Builder(this).setTitle("Tako Hub").setItems(new String[]{"Change Hub", "Exit"}, (dialog, item) -> {
            if (item == 0) showHubAddress(true); else finish();
        }).setNegativeButton("Cancel", null).show();
    }
    @Override protected void onDestroy() { if (pendingCamera != null) pendingCamera.deny(); web.destroy(); super.onDestroy(); }
}
