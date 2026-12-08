package com.vitalmind.app;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

// Exposes the phone's screen on/off history (from UsageStatsManager) so the
// web layer can estimate sleep as the longest overnight stretch the screen
// stayed off, plus a daily digital-wellbeing summary (screen time, unlocks,
// late-night use, time per app and app category). Needs the special "Usage access" permission, which the user
// grants from system settings — openAccessSettings() takes them there.
@CapacitorPlugin(name = "PhoneUsage")
public class PhoneUsagePlugin extends Plugin {

    @PluginMethod
    public void checkAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P);
        ret.put("granted", hasUsageAccess());
        call.resolve(ret);
    }

    @PluginMethod
    public void openAccessSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (Exception e) {
            // Some OEMs reject the package-scoped variant; fall back to the list.
            Intent fallback = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(fallback);
        }
        call.resolve();
    }

    // Returns screen on/off transitions between startMs and endMs as
    // [{ t: epochMs, on: boolean }], oldest first. Android keeps roughly the
    // last week of these events.
    @PluginMethod
    public void getScreenEvents(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            call.reject("Screen events need Android 9 or newer");
            return;
        }
        if (!hasUsageAccess()) {
            call.reject("Usage access not granted");
            return;
        }
        Long startMs = call.getLong("startMs");
        Long endMs = call.getLong("endMs");
        if (startMs == null || endMs == null) {
            call.reject("startMs and endMs are required");
            return;
        }

        UsageStatsManager usm = (UsageStatsManager) getContext().getSystemService(Context.USAGE_STATS_SERVICE);
        UsageEvents events = usm.queryEvents(startMs, endMs);
        UsageEvents.Event event = new UsageEvents.Event();
        JSArray out = new JSArray();
        while (events.hasNextEvent()) {
            events.getNextEvent(event);
            int type = event.getEventType();
            if (type == UsageEvents.Event.SCREEN_INTERACTIVE || type == UsageEvents.Event.SCREEN_NON_INTERACTIVE) {
                JSObject e = new JSObject();
                e.put("t", event.getTimeStamp());
                e.put("on", type == UsageEvents.Event.SCREEN_INTERACTIVE);
                out.put(e);
            }
        }
        JSObject ret = new JSObject();
        ret.put("events", out);
        call.resolve(ret);
    }

    // Daily digital-wellbeing summary for the last `days` local days, oldest first:
    // { days: [{ date, screenMin, nightMin, unlocks, pickups, firstUseMin,
    //            apps: [{ label, category, min, launches }], categories: { social: min, ... } }] }
    // Computed here rather than in JS so only small totals cross the bridge.
    @PluginMethod
    public void getUsageSummary(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            call.reject("Screen time needs Android 9 or newer");
            return;
        }
        if (!hasUsageAccess()) {
            call.reject("Usage access not granted");
            return;
        }
        int days = Math.max(1, Math.min(10, call.getInt("days", 7)));

        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        cal.add(Calendar.DAY_OF_YEAR, -(days - 1));
        long[] dayStart = new long[days + 1];
        for (int i = 0; i <= days; i++) {
            dayStart[i] = cal.getTimeInMillis();
            cal.add(Calendar.DAY_OF_YEAR, 1);
        }
        long rangeStart = dayStart[0];
        long now = System.currentTimeMillis();

        DayStats[] stats = new DayStats[days];
        for (int i = 0; i < days; i++) stats[i] = new DayStats();
        Set<String> ignored = ignoredPackages();

        UsageStatsManager usm = (UsageStatsManager) getContext().getSystemService(Context.USAGE_STATS_SERVICE);
        UsageEvents events = usm.queryEvents(rangeStart, now);
        UsageEvents.Event e = new UsageEvents.Event();

        Long screenOnSince = null;
        boolean sawScreenEvent = false;
        String fgPkg = null;
        long fgSince = 0;
        String lastLaunched = null;

        while (events.hasNextEvent()) {
            events.getNextEvent(e);
            long t = e.getTimeStamp();
            int type = e.getEventType();
            String pkg = e.getPackageName();

            if (type == UsageEvents.Event.SCREEN_INTERACTIVE) {
                if (!sawScreenEvent) sawScreenEvent = true;
                if (screenOnSince == null) screenOnSince = t;
                int d = dayIndex(dayStart, t);
                if (d >= 0) {
                    stats[d].pickups++;
                    long minuteOfDay = (t - dayStart[d]) / 60_000L;
                    if (stats[d].firstUseMin < 0 && minuteOfDay >= 4 * 60) stats[d].firstUseMin = (int) minuteOfDay;
                }
                lastLaunched = null;
            } else if (type == UsageEvents.Event.SCREEN_NON_INTERACTIVE || type == 26 /* DEVICE_SHUTDOWN */) {
                if (!sawScreenEvent) {
                    // Screen was on since before the range started.
                    sawScreenEvent = true;
                    screenOnSince = rangeStart;
                }
                if (screenOnSince != null) addScreen(stats, dayStart, screenOnSince, t);
                screenOnSince = null;
                if (fgPkg != null) addApp(stats, dayStart, fgPkg, fgSince, t);
                fgPkg = null;
                lastLaunched = null;
            } else if (type == UsageEvents.Event.KEYGUARD_HIDDEN) {
                int d = dayIndex(dayStart, t);
                if (d >= 0) stats[d].unlocks++;
            } else if (type == UsageEvents.Event.ACTIVITY_RESUMED) {
                if (pkg == null || ignored.contains(pkg)) {
                    if (fgPkg != null) addApp(stats, dayStart, fgPkg, fgSince, t);
                    fgPkg = null;
                    continue;
                }
                if (!pkg.equals(fgPkg)) {
                    if (fgPkg != null) addApp(stats, dayStart, fgPkg, fgSince, t);
                    fgPkg = pkg;
                    fgSince = t;
                }
                if (!pkg.equals(lastLaunched)) {
                    int d = dayIndex(dayStart, t);
                    if (d >= 0) stats[d].app(pkg).launches++;
                    lastLaunched = pkg;
                }
            } else if (type == UsageEvents.Event.ACTIVITY_PAUSED || type == UsageEvents.Event.ACTIVITY_STOPPED) {
                if (pkg != null && pkg.equals(fgPkg)) {
                    addApp(stats, dayStart, fgPkg, fgSince, t);
                    fgPkg = null;
                }
            }
        }
        if (screenOnSince != null) addScreen(stats, dayStart, screenOnSince, now);
        if (fgPkg != null) addApp(stats, dayStart, fgPkg, fgSince, now);

        PackageManager pm = getContext().getPackageManager();
        Map<String, String[]> labelCache = new HashMap<>();
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        JSArray out = new JSArray();
        for (int i = 0; i < days; i++) {
            DayStats s = stats[i];
            JSObject day = new JSObject();
            day.put("date", iso.format(new Date(dayStart[i])));
            day.put("screenMin", Math.round(s.screenMs / 60_000.0));
            day.put("nightMin", Math.round(s.nightMs / 60_000.0));
            day.put("unlocks", s.unlocks);
            day.put("pickups", s.pickups);
            if (s.firstUseMin >= 0) day.put("firstUseMin", s.firstUseMin);

            List<Map.Entry<String, AppStats>> apps = new ArrayList<>(s.apps.entrySet());
            Collections.sort(apps, (a, b) -> Long.compare(b.getValue().ms, a.getValue().ms));
            JSArray topApps = new JSArray();
            JSObject categories = new JSObject();
            Map<String, Long> catMs = new HashMap<>();
            for (int k = 0; k < apps.size(); k++) {
                String pkg = apps.get(k).getKey();
                AppStats a = apps.get(k).getValue();
                String[] info = labelCache.get(pkg);
                if (info == null) {
                    info = appInfo(pm, pkg);
                    labelCache.put(pkg, info);
                }
                Long prev = catMs.get(info[1]);
                catMs.put(info[1], (prev == null ? 0 : prev) + a.ms);
                long min = Math.round(a.ms / 60_000.0);
                if (k < 10 && min >= 1) {
                    JSObject app = new JSObject();
                    app.put("label", info[0]);
                    app.put("category", info[1]);
                    app.put("min", min);
                    app.put("launches", a.launches);
                    topApps.put(app);
                }
            }
            for (Map.Entry<String, Long> c : catMs.entrySet()) {
                long min = Math.round(c.getValue() / 60_000.0);
                if (min >= 1) categories.put(c.getKey(), min);
            }
            day.put("apps", topApps);
            day.put("categories", categories);
            out.put(day);
        }
        JSObject ret = new JSObject();
        ret.put("days", out);
        call.resolve(ret);
    }

    private static final class AppStats {
        long ms;
        int launches;
    }

    private static final class DayStats {
        long screenMs;
        long nightMs;
        int unlocks;
        int pickups;
        int firstUseMin = -1;
        final Map<String, AppStats> apps = new HashMap<>();

        AppStats app(String pkg) {
            AppStats a = apps.get(pkg);
            if (a == null) {
                a = new AppStats();
                apps.put(pkg, a);
            }
            return a;
        }
    }

    private static int dayIndex(long[] dayStart, long t) {
        for (int i = 0; i < dayStart.length - 1; i++) {
            if (t >= dayStart[i] && t < dayStart[i + 1]) return i;
        }
        return -1;
    }

    // Splits [a, b) across local days. "Night" is 23:00-05:00.
    private static void addScreen(DayStats[] stats, long[] dayStart, long a, long b) {
        for (int i = 0; i < stats.length; i++) {
            long s = Math.max(a, dayStart[i]);
            long e = Math.min(b, dayStart[i + 1]);
            if (e <= s) continue;
            stats[i].screenMs += e - s;
            stats[i].nightMs += overlap(s, e, dayStart[i], dayStart[i] + 5 * 3_600_000L);
            stats[i].nightMs += overlap(s, e, dayStart[i] + 23 * 3_600_000L, dayStart[i + 1]);
        }
    }

    private static void addApp(DayStats[] stats, long[] dayStart, String pkg, long a, long b) {
        for (int i = 0; i < stats.length; i++) {
            long s = Math.max(a, dayStart[i]);
            long e = Math.min(b, dayStart[i + 1]);
            if (e > s) stats[i].app(pkg).ms += e - s;
        }
    }

    private static long overlap(long a, long b, long c, long d) {
        return Math.max(0, Math.min(b, d) - Math.max(a, c));
    }

    // Home screens and system UI aren't "apps you used".
    private Set<String> ignoredPackages() {
        Set<String> out = new HashSet<>();
        out.add("com.android.systemui");
        out.add("android");
        try {
            Intent home = new Intent(Intent.ACTION_MAIN);
            home.addCategory(Intent.CATEGORY_HOME);
            for (ResolveInfo ri : getContext().getPackageManager().queryIntentActivities(home, 0)) {
                if (ri.activityInfo != null) out.add(ri.activityInfo.packageName);
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    // [label, category] for a package. Category comes from the app's own
    // manifest declaration when present, else a short list of well-known apps.
    private static String[] appInfo(PackageManager pm, String pkg) {
        String label = pkg;
        String category = null;
        try {
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            label = String.valueOf(pm.getApplicationLabel(ai));
            switch (ai.category) {
                case ApplicationInfo.CATEGORY_GAME: category = "games"; break;
                case ApplicationInfo.CATEGORY_AUDIO: category = "music"; break;
                case ApplicationInfo.CATEGORY_VIDEO: category = "video"; break;
                case ApplicationInfo.CATEGORY_IMAGE: category = "photos"; break;
                case ApplicationInfo.CATEGORY_SOCIAL: category = "social"; break;
                case ApplicationInfo.CATEGORY_NEWS: category = "news"; break;
                case ApplicationInfo.CATEGORY_MAPS: category = "navigation"; break;
                case ApplicationInfo.CATEGORY_PRODUCTIVITY: category = "productivity"; break;
                default: break;
            }
            if (category == null && (ai.flags & ApplicationInfo.FLAG_IS_GAME) != 0) category = "games";
        } catch (Exception ignored) {
        }
        if (category == null) category = guessCategory(pkg);
        return new String[] { label, category };
    }

    private static String guessCategory(String pkg) {
        String p = pkg.toLowerCase(Locale.US);
        String[][] rules = {
            { "social", "whatsapp", "instagram", "facebook", "snapchat", "com.twitter", "reddit", "telegram", "discord", "linkedin", "musically", "ugc.trill", "threads", "pinterest", "tumblr", "messenger", "com.google.android.apps.messaging", "signal", "sharechat", "moj" },
            { "video", "youtube", "netflix", "amazon.avod", "hotstar", "primevideo", "disney", "jiocinema", "twitch", "mxtech", "sonyliv", "zee5", "vimeo" },
            { "music", "spotify", "music", "gaana", "wynk", "jiosaavn", "soundcloud", "audible", "podcast" },
            { "browsing", "chrome", "firefox", "browser", "opera", "brave", "edge" },
            { "productivity", "docs", "sheets", "slides", "office", "android.gm", "outlook", "calendar", "notion", "slack", "teams", "zoom", "meet", "drive", "keep", "evernote", "todoist" },
            { "shopping", "amazon.mshop", "flipkart", "myntra", "meesho", "swiggy", "zomato", "blinkit", "zepto", "bigbasket" },
            { "games", "game", "pubg", "freefire", "supercell", "king.", "roblox", "mojang" },
        };
        for (String[] rule : rules) {
            for (int i = 1; i < rule.length; i++) {
                if (p.contains(rule[i])) return rule[0];
            }
        }
        return "other";
    }

    private boolean hasUsageAccess() {
        AppOpsManager appOps = (AppOpsManager) getContext().getSystemService(Context.APP_OPS_SERVICE);
        int mode;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            mode = appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getContext().getPackageName());
        } else {
            mode = appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getContext().getPackageName());
        }
        return mode == AppOpsManager.MODE_ALLOWED;
    }
}
