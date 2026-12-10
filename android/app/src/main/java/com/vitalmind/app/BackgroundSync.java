package com.vitalmind.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Uploads today's and yesterday's tracked data (steps, active minutes,
 * hourly steps, activity breakdown, sensor-detected sleep, and — if the user
 * turned it on — screen time) to /api/device-sync while the app is closed,
 * so wellbeing stays current without opening VitalMind. Runs from
 * StepTrackerService every 30 minutes.
 *
 * Authenticates with a per-device sync token (from /api/device-token, handed
 * over by the web layer via ActivityTrackerPlugin.setSyncConfig), never the
 * user's login session, so it can't interfere with sign-in.
 */
public final class BackgroundSync {
    private static final String PREFS = "vm_sync";
    private static final long MIN_INTERVAL_MS = 25 * 60_000L;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private BackgroundSync() {}

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static void configure(Context ctx, String url, String token, String userId, boolean screenTime) {
        prefs(ctx).edit()
            .putString("url", url)
            .putString("token", token)
            .putString("userId", userId)
            .putBoolean("screenTime", screenTime)
            .apply();
    }

    public static void setScreenTime(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean("screenTime", on).apply();
    }

    public static void clear(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }

    public static void runAsync(Context ctx, boolean force) {
        final Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> run(app, force));
    }

    private static void run(Context ctx, boolean force) {
        SharedPreferences p = prefs(ctx);
        String url = p.getString("url", null);
        String token = p.getString("token", null);
        if (url == null || token == null) return;
        long now = System.currentTimeMillis();
        if (!force && now - p.getLong("lastSync", 0) < MIN_INTERVAL_MS) return;

        try {
            JSONObject body = new JSONObject();
            body.put("days", buildDays(ctx, p.getBoolean("screenTime", false)));
            body.put("tzOffset", -java.util.TimeZone.getDefault().getOffset(now) / 60_000);

            HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(20_000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            conn.disconnect();
            if (code == 401) {
                // Token revoked (signed out / another account): stop until the app re-configures.
                p.edit().remove("token").apply();
            } else if (code >= 200 && code < 300) {
                p.edit().putLong("lastSync", now).apply();
            }
        } catch (Exception ignored) {
            // Offline — try again next round.
        }
    }

    /** [{ date, steps, activeMinutes, hourly[24], activities{}, sleepHours?, usage{}? }] for yesterday and today. */
    static JSONArray buildDays(Context ctx, boolean screenTime) throws Exception {
        StepStore store = StepStore.get(ctx);
        JSONArray history = store.history(2);
        JSONObject byDate = new JSONObject();
        for (int i = 0; i < history.length(); i++) {
            JSONObject d = history.getJSONObject(i);
            JSONObject o = new JSONObject();
            o.put("date", d.getString("date"));
            o.put("steps", d.optLong("steps"));
            o.put("activeMinutes", d.optLong("activeMinutes"));
            JSONArray q = d.optJSONArray("quarters");
            JSONArray hourly = new JSONArray();
            for (int h = 0; h < 24; h++) {
                long sum = 0;
                for (int k = 0; q != null && k < 4; k++) sum += q.optLong(h * 4 + k);
                hourly.put(sum);
            }
            o.put("hourly", hourly);
            o.put("activities", d.optJSONObject("activities"));
            byDate.put(d.getString("date"), o);
        }

        // Sensor sleep: total of successful Sleep API segments by wake-up date.
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        JSONArray segs = store.sleepSegments();
        JSONObject sleepMs = new JSONObject();
        for (int i = 0; i < segs.length(); i++) {
            JSONArray s = segs.getJSONArray(i);
            if (s.getInt(2) != 0) continue;
            String date = iso.format(new Date(s.getLong(1)));
            sleepMs.put(date, sleepMs.optLong(date) + (s.getLong(1) - s.getLong(0)));
        }
        java.util.Iterator<String> it = sleepMs.keys();
        while (it.hasNext()) {
            String date = it.next();
            if (!byDate.has(date)) continue;
            double hours = Math.round(sleepMs.getLong(date) / 360_000.0) / 10.0;
            if (hours >= 1) byDate.getJSONObject(date).put("sleepHours", hours);
        }

        if (screenTime && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && PhoneUsagePlugin.hasUsageAccess(ctx)) {
            JSONArray usage = UsageSummary.compute(ctx, 2);
            for (int i = 0; i < usage.length(); i++) {
                JSONObject u = usage.getJSONObject(i);
                String date = u.getString("date");
                JSONObject o = byDate.optJSONObject(date);
                if (o == null) {
                    o = new JSONObject();
                    o.put("date", date);
                    byDate.put(date, o);
                }
                o.put("usage", u);
            }
        }

        JSONArray out = new JSONArray();
        it = byDate.keys();
        while (it.hasNext()) out.put(byDate.getJSONObject(it.next()));
        return out;
    }
}
