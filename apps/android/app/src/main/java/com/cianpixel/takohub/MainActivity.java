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
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.view.WindowManager;
import android.view.Gravity;
import android.view.WindowInsets;
import android.text.InputType;
import android.webkit.PermissionRequest;
import android.webkit.JsPromptResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.MessageDigest;

public final class MainActivity extends Activity {
    private static final String DEFAULT_HUB = "https://tako-hub.cianpixel.cv";
    private WebView web;
    private Uri hub;
    private PermissionRequest pendingCamera;
    private boolean foreground;
    private ValueCallback<Uri[]> fileSelection;
    private Uri[] selectedFiles;
    private boolean fileResultPending;
    private String pendingOpenHost;
    private String pendingOpenTerminal;
    private String updateStatus = "never";
    private String availableVersion = "";
    private String availableTag = "";
    private long lastUpdateCheck;
    private boolean updateChecking;
    private boolean updateDownloading;
    private String updateURL = "";
    private String updateDigest = "";
    private long updateSize;
    private long updateDownloaded;
    private String updateError = "";
    private boolean updateReady;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(10, 10, 10));
        getWindow().setNavigationBarColor(Color.rgb(10, 10, 10));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= 35) getWindow().setDecorFitsSystemWindows(false);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 10, 10));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " TakoHubAndroid/2 TakoNotifications/1 TakoAppUpdates/1 TakoAppInstall/1 TakoCamera/1");
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        // The system picker grants access only to content URIs selected by the user.
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (sameOrigin(Uri.parse(url))) deliverNotificationTarget();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (sameOrigin(uri)) return false;
                if ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                ValueCallback<Uri[]> previous = fileSelection;
                fileSelection = null;
                selectedFiles = null;
                fileResultPending = false;
                if (previous != null) previous.onReceiveValue(null);
                fileSelection = callback;
                try {
                    Intent intent = params.createIntent();
                    intent.setAction(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(intent, 3);
                    return true;
                } catch (Exception failure) {
                    fileSelection = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "No file picker is available.", Toast.LENGTH_SHORT).show();
                    return true;
                }
            }
            @Override public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                if ("tako:primary-camera".equals(message) && sameOrigin(Uri.parse(url))) {
                    result.confirm(primaryRearCamera());
                    return true;
                }
                if ("tako:app-update".equals(message) && sameOrigin(Uri.parse(url))) {
                    if ("check".equals(defaultValue)) checkForUpdates(true);
                    else if ("download".equals(defaultValue)) downloadUpdate();
                    else if ("install".equals(defaultValue)) installUpdate();
                    else if ("open".equals(defaultValue) && !availableTag.isEmpty()) {
                        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/cianpixel/tako/releases/tag/" + Uri.encode(availableTag)))); } catch (Exception ignored) { }
                    }
                    result.confirm(appUpdateState());
                    return true;
                }
                if ("tako:notification-settings".equals(message) && sameOrigin(Uri.parse(url))) {
                    String action = defaultValue == null ? "status" : defaultValue;
                    if ("enable".equals(action)) {
                        getPreferences(MODE_PRIVATE).edit().putBoolean("notifications_chosen", true).putBoolean("notifications_enabled", true).apply();
                        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
                    } else if ("disable".equals(action)) {
                        getPreferences(MODE_PRIVATE).edit().putBoolean("notifications_chosen", true).putBoolean("notifications_enabled", false).apply();
                    } else if ("system".equals(action)) {
                        Intent intent = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
                        try { startActivity(intent); } catch (Exception ignored) { startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }
                    }
                    result.confirm(notificationSettings());
                    return true;
                }
                if (!"tako:agent-notification".equals(message) || !sameOrigin(Uri.parse(url))) return super.onJsPrompt(view, url, message, defaultValue, result);
                result.confirm("");
                if (foreground && getPreferences(MODE_PRIVATE).getBoolean("notifications_enabled", false) && getSystemService(NotificationManager.class).areNotificationsEnabled() && !notificationKind(defaultValue).isEmpty()) showAgentNotification(defaultValue);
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
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(Color.rgb(10, 10, 10));
        content.addView(web, new FrameLayout.LayoutParams(-1, -1));
        if (Build.VERSION.SDK_INT >= 35) {
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(content);
        readNotificationIntent(getIntent());
        String saved = getPreferences(MODE_PRIVATE).getString("hub_origin", "");
        if (saved.isEmpty()) showHubAddress(false); else openHub(saved);
    }

    private String primaryRearCamera() {
        // Android lists the default rear camera before auxiliary rear cameras.
        // Only return public, ordinary color cameras that WebView can open.
        try {
            CameraManager manager = getSystemService(CameraManager.class);
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics info = manager.getCameraCharacteristics(id);
                Integer facing = info.get(CameraCharacteristics.LENS_FACING);
                if (facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) continue;
                int[] capabilities = info.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
                if (capabilities == null) continue;
                for (int capability : capabilities) {
                    if (capability == CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE) return id;
                }
            }
        } catch (Exception ignored) { }
        return "";
    }

    private String appUpdateState() {
        JSONObject data = new JSONObject();
        try {
            data.put("status", updateStatus);
            data.put("installed", getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
            data.put("available", availableVersion);
            data.put("checkedAt", lastUpdateCheck);
            data.put("downloaded", updateDownloaded);
            data.put("total", updateSize);
            data.put("ready", updateReady);
            data.put("installAllowed", Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls());
            data.put("error", updateError);
        } catch (Exception ignored) { }
        return data.toString();
    }

    private void publishUpdateState() {
        if (web != null && web.getUrl() != null && sameOrigin(Uri.parse(web.getUrl()))) web.evaluateJavascript("window.dispatchEvent(new Event('tako:app-update-changed'))", null);
    }

    private void checkForUpdates(boolean force) {
        if (updateChecking || updateDownloading || (!force && lastUpdateCheck > 0 && System.currentTimeMillis() - lastUpdateCheck < 6 * 60 * 60 * 1000L)) return;
        updateChecking = true;
        updateStatus = "checking";
        publishUpdateState();
        new Thread(() -> {
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL("https://api.github.com/repos/cianpixel/tako/releases/latest").openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Accept", "application/vnd.github+json");
                connection.setRequestProperty("User-Agent", "Tako-Hub-Android");
                if (connection.getResponseCode() != 200) { connection.disconnect(); throw new java.io.IOException("Release check failed"); }
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                try (InputStream input = connection.getInputStream()) {
                    byte[] chunk = new byte[4096]; int count;
                    while ((count = input.read(chunk)) != -1 && buffer.size() < 1024 * 1024) buffer.write(chunk, 0, count);
                } finally { connection.disconnect(); }
                JSONObject release = new JSONObject(buffer.toString("UTF-8"));
                if (release.optBoolean("draft") || release.optBoolean("prerelease")) throw new java.io.IOException("Invalid release");
                String tag = release.optString("tag_name");
                String version = tag.startsWith("v") ? tag.substring(1) : tag;
                if (!version.matches("\\d+\\.\\d+\\.\\d+")) throw new java.io.IOException("Invalid version");
                String expected = "Tako-" + version + "-android.apk";
                JSONArray assets = release.optJSONArray("assets");
                JSONObject asset = null;
                if (assets != null) for (int i = 0; i < assets.length(); i++) if (expected.equals(assets.getJSONObject(i).optString("name"))) { if (asset != null) throw new IOException("Duplicate APK"); asset = assets.getJSONObject(i); }
                boolean newer = newerVersion(version, getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
                if (newer && asset == null) throw new IOException("Release has no Android APK");
                String assetURL = newer ? asset.optString("browser_download_url") : "";
                String digest = newer ? asset.optString("digest") : "";
                long size = newer ? asset.optLong("size") : 0;
                if (newer && (!assetURL.equals("https://github.com/cianpixel/tako/releases/download/" + tag + "/" + expected) || !digest.matches("sha256:[0-9a-fA-F]{64}") || size <= 0 || size > 1024L * 1024 * 1024)) throw new IOException("APK verification data unavailable");
                runOnUiThread(() -> {
                    if (!availableVersion.equals(newer ? version : "")) { updateReady = false; updateDownloaded = 0; }
                    availableVersion = newer ? version : "";
                    availableTag = newer ? tag : "";
                    updateURL = assetURL;
                    updateDigest = digest;
                    updateSize = size;
                    updateError = "";
                    updateStatus = "current";
                    lastUpdateCheck = System.currentTimeMillis();
                    updateChecking = false;
                    publishUpdateState();
                });
            } catch (Exception ignored) {
                runOnUiThread(() -> { updateStatus = "failed"; updateChecking = false; publishUpdateState(); });
            }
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

    private void downloadUpdate() {
        if (updateDownloading || updateChecking || updateURL.isEmpty() || updateSize <= 0) return;
        final String url = updateURL, digest = updateDigest, version = availableVersion;
        final long size = updateSize;
        updateDownloading = true; updateReady = false; updateDownloaded = 0; updateError = ""; updateStatus = "downloading";
        publishUpdateState();
        new Thread(() -> {
            File partial = new File(getCacheDir(), "update-download.apk");
            File target = new File(getCacheDir(), "update.apk");
            HttpURLConnection connection = null;
            try {
                URL current = new URL(url);
                for (int redirect = 0; ; redirect++) {
                    if (!"https".equalsIgnoreCase(current.getProtocol()) || redirect > 5) throw new IOException("Invalid download redirect");
                    connection = (HttpURLConnection) current.openConnection();
                    connection.setInstanceFollowRedirects(false); connection.setConnectTimeout(15000); connection.setReadTimeout(30000);
                    connection.setRequestProperty("User-Agent", "Tako-Hub-Android");
                    int code = connection.getResponseCode();
                    if (code >= 300 && code < 400) {
                        String location = connection.getHeaderField("Location");
                        if (location == null) throw new IOException("Invalid download redirect");
                        URL next = new URL(current, location); connection.disconnect(); connection = null; current = next; continue;
                    }
                    if (code != 200) throw new IOException("Download failed (HTTP " + code + ")");
                    break;
                }
                MessageDigest hash = MessageDigest.getInstance("SHA-256");
                long written = 0, lastReport = 0;
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(partial)) {
                    byte[] bytes = new byte[65536]; int count;
                    while ((count = input.read(bytes)) != -1) {
                        written += count;
                        if (written > size) throw new IOException("APK size mismatch");
                        output.write(bytes, 0, count); hash.update(bytes, 0, count);
                        if (android.os.SystemClock.elapsedRealtime() - lastReport >= 250) {
                            final long progress = written; lastReport = android.os.SystemClock.elapsedRealtime();
                            runOnUiThread(() -> { updateDownloaded = progress; publishUpdateState(); });
                        }
                    }
                    output.getFD().sync();
                }
                StringBuilder actual = new StringBuilder();
                for (byte b : hash.digest()) actual.append(String.format(java.util.Locale.ROOT, "%02x", b & 0xff));
                if (written != size || !digest.substring(7).equalsIgnoreCase(actual.toString())) throw new IOException("APK verification failed");
                android.content.pm.PackageInfo packageInfo = getPackageManager().getPackageArchiveInfo(partial.getAbsolutePath(), 0);
                if (packageInfo == null || !getPackageName().equals(packageInfo.packageName) || !version.equals(packageInfo.versionName)) throw new IOException("APK package or version mismatch");
                if (!partial.renameTo(target)) throw new IOException("Could not save APK");
                runOnUiThread(() -> { updateDownloaded = size; updateReady = true; updateDownloading = false; updateStatus = "downloaded"; publishUpdateState(); });
            } catch (Exception error) {
                partial.delete();
                runOnUiThread(() -> { updateDownloading = false; updateStatus = "download_failed"; updateError = error.getMessage() == null ? "Download failed" : error.getMessage(); publishUpdateState(); });
            } finally { if (connection != null) connection.disconnect(); }
        }).start();
    }

    private void installUpdate() {
        if (!updateReady || !new File(getCacheDir(), "update.apk").isFile()) return;
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            try { startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))); }
            catch (Exception error) { updateError = "Open Android settings to allow installs from Tako Hub."; publishUpdateState(); }
            return;
        }
        Uri apk = new Uri.Builder().scheme("content").authority(getPackageName() + ".update").path("/update.apk").build();
        Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try { startActivity(install); }
        catch (Exception error) { updateError = "Could not open the Android package installer."; publishUpdateState(); }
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

        TextView title = new TextView(this);
        title.setText("Connect to Tako Hub");
        title.setTextColor(Color.WHITE);
        title.setTextSize(18);
        title.setTypeface(null, Typeface.BOLD);
        content.addView(title);

        TextView description = new TextView(this);
        description.setText("Enter the address of your Tako Hub. You can change it later.");
        description.setTextColor(Color.rgb(172, 172, 172));
        description.setTextSize(14);
        LinearLayout.LayoutParams descriptionParams = new LinearLayout.LayoutParams(-1, -2);
        descriptionParams.topMargin = dp(8);
        content.addView(description, descriptionParams);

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

        AlertDialog shown = new AlertDialog.Builder(this).setView(content).setCancelable(canCancel).create();
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams actionParams = new LinearLayout.LayoutParams(-1, dp(48));
        actionParams.topMargin = dp(20);
        content.addView(actions, actionParams);
        if (canCancel) {
            TextView cancel = new TextView(this);
            cancel.setText("Cancel");
            cancel.setTextColor(Color.LTGRAY);
            cancel.setTextSize(14);
            cancel.setGravity(Gravity.CENTER);
            cancel.setPadding(dp(16), 0, dp(16), 0);
            cancel.setOnClickListener(view -> shown.dismiss());
            actions.addView(cancel, new LinearLayout.LayoutParams(-2, -1));
        }
        TextView connect = new TextView(this);
        connect.setText("Connect");
        connect.setTextSize(14);
        connect.setTypeface(null, Typeface.BOLD);
        connect.setTextColor(Color.rgb(15, 15, 15));
        connect.setGravity(Gravity.CENTER);
        connect.setPadding(dp(20), 0, dp(20), 0);
        GradientDrawable buttonBackground = new GradientDrawable();
        buttonBackground.setColor(Color.rgb(240, 240, 240));
        buttonBackground.setCornerRadius(dp(10));
        connect.setBackground(buttonBackground);
        connect.setOnClickListener(view -> { shown.dismiss(); openHub(input.getText().toString()); });
        actions.addView(connect, new LinearLayout.LayoutParams(-2, dp(42)));
        shown.show();
        GradientDrawable dialogBackground = new GradientDrawable();
        dialogBackground.setColor(Color.rgb(31, 31, 31));
        dialogBackground.setCornerRadius(dp(16));
        shown.getWindow().setBackgroundDrawable(dialogBackground);
        shown.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readNotificationIntent(intent);
        if (web != null && web.getProgress() == 100 && web.getUrl() != null && sameOrigin(Uri.parse(web.getUrl()))) deliverNotificationTarget();
    }
    private void readNotificationIntent(Intent intent) {
        if (intent == null) return;
        String host = intent.getStringExtra("notification_host");
        String terminal = intent.getStringExtra("notification_terminal");
        intent.removeExtra("notification_host");
        intent.removeExtra("notification_terminal");
        if (host != null && terminal != null && !host.isEmpty() && !terminal.isEmpty() && host.length() <= 150 && terminal.length() <= 150) {
            pendingOpenHost = host;
            pendingOpenTerminal = terminal;
        }
    }
    private void deliverNotificationTarget() {
        if (pendingOpenHost == null || pendingOpenTerminal == null) return;
        String script = "window.takoNotificationTarget={hostId:" + JSONObject.quote(pendingOpenHost) + ",terminalId:" + JSONObject.quote(pendingOpenTerminal) + "};window.dispatchEvent(new Event('tako:notification-open'));";
        pendingOpenHost = null;
        pendingOpenTerminal = null;
        web.evaluateJavascript(script, null);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == 3 && fileSelection == null && resultCode == RESULT_OK) {
            Toast.makeText(this, "The page changed while choosing files. Open the terminal and select the photo again.", Toast.LENGTH_LONG).show();
        }
        if (requestCode == 3 && fileSelection != null) {
            selectedFiles = WebFileSelection.parse(resultCode, data);
            fileResultPending = true;
            if (resultCode == RESULT_OK && selectedFiles == null) {
                Toast.makeText(this, "Android did not return a readable file. Please select the photo again.", Toast.LENGTH_LONG).show();
            }
            deliverFileSelection();
        }
    }

    private void deliverFileSelection() {
        if (!foreground || web == null || !fileResultPending || fileSelection == null) return;
        web.post(() -> {
            if (!foreground || !fileResultPending || fileSelection == null) return;
            ValueCallback<Uri[]> callback = fileSelection;
            Uri[] files = selectedFiles;
            fileSelection = null;
            selectedFiles = null;
            fileResultPending = false;
            callback.onReceiveValue(files);
        });
    }

    @Override protected void onPause() {
        foreground = false;
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (web != null) web.onResume();
        deliverFileSelection();
        if (web != null) publishUpdateState();
        checkForUpdates(false);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 1 && pendingCamera != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && sameOrigin(pendingCamera.getOrigin())) pendingCamera.grant(pendingCamera.getResources());
            else pendingCamera.deny();
            pendingCamera = null;
        }
        if (requestCode == 2 && web != null) web.evaluateJavascript("window.dispatchEvent(new Event('tako:notification-settings-changed'))", null);
    }
    private String notificationSettings() {
        boolean chosen = getPreferences(MODE_PRIVATE).getBoolean("notifications_chosen", false);
        boolean enabled = getPreferences(MODE_PRIVATE).getBoolean("notifications_enabled", false);
        boolean allowed = getSystemService(NotificationManager.class).areNotificationsEnabled();
        return (chosen ? "chosen" : "new") + ":" + (enabled ? "on" : "off") + ":" + (allowed ? "allowed" : "blocked");
    }
    private static String notificationKind(String value) {
        if ("permission".equals(value) || "done".equals(value)) return value;
        try { String kind = new JSONObject(value).optString("kind"); return "permission".equals(kind) || "done".equals(kind) ? kind : ""; }
        catch (Exception ignored) { return ""; }
    }
    private static String notificationText(JSONObject data, String key, String fallback, int limit) {
        String value = data.optString(key, fallback).replaceAll("[\\p{Cntrl}\\s]+", " ").trim();
        if (value.isEmpty()) return fallback;
        return value.length() > limit ? value.substring(0, limit) + "…" : value;
    }
    private void showAgentNotification(String payload) {
        String kind = notificationKind(payload);
        if (kind.isEmpty()) return;
        JSONObject data;
        try { data = new JSONObject(payload); } catch (Exception ignored) { data = new JSONObject(); }
        String title = notificationText(data, "title", "Tako Hub", 100);
        String body = notificationText(data, "body", "permission".equals(kind) ? "An agent needs your attention." : "An agent finished its work.", 180);
        String host = notificationText(data, "host", "Tako Hub", 80);
        String id = notificationText(data, "id", kind, 150);
        String hostId = notificationText(data, "hostId", "", 150);
        String terminalId = notificationText(data, "terminalId", "", 150);
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("agent-activity", "Agent activity", NotificationManager.IMPORTANCE_DEFAULT));
        Intent intent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("notification_host", hostId);
        intent.putExtra("notification_terminal", terminalId);
        PendingIntent open = PendingIntent.getActivity(this, id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, "agent-activity")
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle(title)
            .setContentText(body)
            .setSubText(host)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).build();
        manager.notify(id, "permission".equals(kind) ? 1 : 2, notification);
    }
    @Override public void onBackPressed() {
        if (web.getUrl() == null || !sameOrigin(Uri.parse(web.getUrl()))) { showHubMenu(); return; }
        web.evaluateJavascript("typeof window.takoAndroidBack === 'function' && window.takoAndroidBack()", handled -> {
            if ("true".equals(handled)) return;
            if (web.canGoBack()) web.goBack();
            else showHubMenu();
        });
    }

    private void showHubMenu() {
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(18), dp(20), dp(16));
        TextView title = new TextView(this);
        title.setText("Tako Hub");
        title.setTextColor(Color.WHITE);
        title.setTextSize(18);
        title.setTypeface(null, Typeface.BOLD);
        content.addView(title);

        AlertDialog shown = new AlertDialog.Builder(this).setView(content).create();
        String[] labels = {"Change Hub", "Exit", "Cancel"};
        for (int i = 0; i < labels.length; i++) {
            final int action = i;
            TextView row = new TextView(this);
            row.setText(labels[i]);
            row.setTextColor(i == 2 ? Color.rgb(172, 172, 172) : Color.WHITE);
            row.setTextSize(15);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(12), 0, dp(12), 0);
            GradientDrawable background = new GradientDrawable();
            background.setColor(Color.rgb(43, 43, 43));
            background.setCornerRadius(dp(10));
            row.setBackground(background);
            LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(-1, dp(48));
            rowParams.topMargin = dp(i == 0 ? 18 : 8);
            content.addView(row, rowParams);
            row.setOnClickListener(view -> {
                shown.dismiss();
                if (action == 0) showHubAddress(true);
                else if (action == 1) finish();
            });
        }
        shown.show();
        GradientDrawable background = new GradientDrawable();
        background.setColor(Color.rgb(31, 31, 31));
        background.setCornerRadius(dp(16));
        shown.getWindow().setBackgroundDrawable(background);
    }
    @Override protected void onDestroy() { if (pendingCamera != null) pendingCamera.deny(); if (fileSelection != null) { fileSelection.onReceiveValue(null); fileSelection = null; } web.destroy(); super.onDestroy(); }
}
