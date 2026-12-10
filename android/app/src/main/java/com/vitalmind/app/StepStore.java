package com.vitalmind.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;

/**
 * On-device step history, built from the phone's hardware step counter
 * (Sensor.TYPE_STEP_COUNTER: a running total since boot, counted by a
 * low-power chip even while the app is closed).
 *
 * Every reading is turned into a delta against the previous one and spread
 * over the 15-minute buckets it covers, so a gap (service killed, phone
 * rebooted) is still attributed to roughly the right hours and days.
 * Active minutes are minutes with a walking cadence (>= 60 steps/min).
 *
 * Phantom-step filter: cheap step-counter chips also count jolts (phone on a
 * vibrating desk, picked up, a bumpy ride). Like fitness apps, steps only
 * count once they form a walking "bout": at least MIN_BOUT_STEPS steps with
 * no pause longer than BOUT_GAP_MS, at a human pace (<= MAX_STEPS_PER_SEC).
 * Shorter bursts are held back and dropped if walking doesn't follow.
 * Steps while Activity Recognition says the phone is in a vehicle are
 * dropped too (road bumps).
 *
 * Also keeps what the motion sensors detected (ActivityReceiver): minutes
 * walking / running / cycling / in a vehicle per day, and sleep segments from
 * Google's Sleep API.
 *
 * Kept for 35 days in SharedPreferences as
 *   { "yyyyMMdd": { "s": [96 step counts], "a": [96 active-minute counts] } }
 * Writes are batched (at most once a minute) because sensor events arrive
 * every few steps while walking.
 */
public final class StepStore {
    public static final int BUCKETS = 96;              // 15-minute buckets per day
    private static final long BUCKET_MS = 15 * 60_000L;
    private static final int KEEP_DAYS = 35;
    private static final long MAX_DELTA = 100_000;     // sanity cap per reading
    private static final int ACTIVE_CADENCE = 60;      // steps per minute
    private static final long FINE_GAP_MS = 2 * 60_000L;
    private static final long PERSIST_EVERY_MS = 60_000L;
    private static final int MIN_BOUT_STEPS = 12;
    private static final long BOUT_GAP_MS = 8_000L;
    private static final double MAX_STEPS_PER_SEC = 4.5;  // faster than sprinting = vibration
    private static final int MIN_COARSE_STEPS = 20;       // smaller totals over a long gap are noise

    private static final String PREFS = "vm_step_store";
    private static final String K_DAYS = "days";
    private static final String K_LAST_COUNTER = "lastCounter";
    private static final String K_LAST_TS = "lastTs";
    private static final String K_LAST_BOOT = "lastBoot";
    public static final String K_TRACKING = "tracking";
    private static final String K_CUR_ACT = "curActivity";
    private static final String K_CUR_SINCE = "curActivitySince";
    private static final String K_SLEEP = "sleepSegments";
    private static final long KEEP_SLEEP_MS = 14L * 86_400_000L;

    private static StepStore instance;

    private final Context ctx;
    private final SharedPreferences prefs;
    private JSONObject days;
    // Last reading. Saved together with `days` in one write, so after a crash
    // the next reading's delta (the counter is cumulative) still covers
    // everything since the last save — no steps are lost.
    private long lastCounter;
    private long lastTs;
    private int lastBoot;
    private long lastPersist = 0;
    private boolean dirty = false;
    // Activity currently detected by Activity Recognition ("walking", "running",
    // "cycling", "vehicle", "still") and since when; null = unknown.
    private String curActivity;
    private long curActivitySince;
    private JSONArray sleepSegments; // [[startMs, endMs, status], ...]

    // Current bout of steps not yet confirmed as walking (memory only).
    private final java.util.ArrayList<long[]> pending = new java.util.ArrayList<>(); // [ts, steps]
    private long pendingSteps = 0;
    private long boutStart = 0;
    private long boutLastTs = 0;
    private boolean boutConfirmed = false;

    // Minute accumulator for active-minute detection (memory only).
    private long curMinute = -1;
    private long curMinuteSteps = 0;

    public static synchronized StepStore get(Context context) {
        if (instance == null) instance = new StepStore(context.getApplicationContext());
        return instance;
    }

    private StepStore(Context ctx) {
        this.ctx = ctx;
        this.prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject parsed;
        try {
            parsed = new JSONObject(prefs.getString(K_DAYS, "{}"));
        } catch (Exception e) {
            parsed = new JSONObject();
        }
        this.days = parsed;
        this.lastCounter = prefs.getLong(K_LAST_COUNTER, -1);
        this.lastTs = prefs.getLong(K_LAST_TS, 0);
        this.lastBoot = prefs.getInt(K_LAST_BOOT, Integer.MIN_VALUE);
        this.curActivity = prefs.getString(K_CUR_ACT, null);
        this.curActivitySince = prefs.getLong(K_CUR_SINCE, 0);
        JSONArray sleep;
        try {
            sleep = new JSONArray(prefs.getString(K_SLEEP, "[]"));
        } catch (Exception e) {
            sleep = new JSONArray();
        }
        this.sleepSegments = sleep;
    }

    public boolean isTrackingEnabled() {
        return prefs.getBoolean(K_TRACKING, false);
    }

    public void setTrackingEnabled(boolean on) {
        prefs.edit().putBoolean(K_TRACKING, on).apply();
    }

    /** Feed one step-counter reading taken at wall-clock time tsMs. */
    public synchronized void record(long counter, long tsMs) {
        int boot = bootCount();
        // A fresh listener's first event can carry the time of the last step
        // taken (possibly hours ago); never move time backwards.
        if (tsMs < lastTs) tsMs = lastTs;

        if (lastCounter >= 0) {
            long delta;
            long from = lastTs;
            long bootTime = System.currentTimeMillis() - SystemClock.elapsedRealtime();
            // Only call it a reboot when the counter went backwards, or the boot
            // count changed AND the phone booted after the last reading — a
            // misread boot count must not re-add the whole since-boot total.
            boolean rebooted = counter < lastCounter
                || (boot != -1 && lastBoot != Integer.MIN_VALUE && boot != lastBoot && bootTime > lastTs);
            if (rebooted) {
                // The counter restarted at 0, so everything it holds was walked since boot.
                delta = counter;
                from = Math.max(lastTs, bootTime);
            } else {
                delta = counter - lastCounter;
            }
            if (delta > 0 && delta < MAX_DELTA) add(delta, from, tsMs);
        }

        boolean firstReading = lastCounter < 0;
        lastCounter = counter;
        lastTs = tsMs;
        lastBoot = boot;
        dirty = true;
        maybePersist(firstReading);
    }

    private void add(long delta, long from, long to) {
        long gap = to - from;
        if (gap <= FINE_GAP_MS) {
            addFine(delta, to);
            return;
        }
        closeBout();
        if (delta < MIN_COARSE_STEPS) return;
        // Coarse gap (service wasn't running): we only know the total, so
        // spread it over the gap — weighted towards daytime, since nobody
        // walks much between 23:00 and 06:00 while the phone sits still.
        // Credit active minutes only for clearly sustained walking (~100 steps/min).
        long activeMinutes = delta >= 1000 ? Math.min(delta / 100, gap / 60_000L) : 0;
        java.util.ArrayList<long[]> segs = new java.util.ArrayList<>(); // [start, end]
        double totalWeight = 0;
        long t = from;
        while (t < to) {
            long segEnd = Math.min((t / BUCKET_MS + 1) * BUCKET_MS, to);
            segs.add(new long[] { t, segEnd });
            totalWeight += (segEnd - t) * weight(t);
            t = segEnd;
        }
        long stepsLeft = delta;
        long activeLeft = activeMinutes;
        for (int i = 0; i < segs.size(); i++) {
            long[] seg = segs.get(i);
            boolean last = i == segs.size() - 1;
            double share = totalWeight > 0 ? (seg[1] - seg[0]) * weight(seg[0]) / totalWeight : 0;
            long st = last ? stepsLeft : Math.min(stepsLeft, Math.round(delta * share));
            long a = last ? activeLeft : Math.min(activeLeft, Math.round(activeMinutes * share));
            if (st > 0 || a > 0) addToBucket(seg[0], st, a);
            stepsLeft -= st;
            activeLeft -= a;
        }
    }

    private static double weight(long ts) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ts);
        int h = c.get(Calendar.HOUR_OF_DAY);
        return (h >= 23 || h < 6) ? 0.05 : 1.0;
    }

    // Steps with precise timing (service running): only kept once they form a walking bout.
    private void addFine(long delta, long ts) {
        if ("vehicle".equals(curActivity)) {
            closeBout();
            return;
        }
        if (!pending.isEmpty() || boutConfirmed) {
            if (ts - boutLastTs > BOUT_GAP_MS) closeBout();
        }
        if (pending.isEmpty() && !boutConfirmed) boutStart = ts;
        boutLastTs = ts;

        if (boutConfirmed) {
            commit(delta, ts);
            return;
        }
        pending.add(new long[] { ts, delta });
        pendingSteps += delta;
        if (pendingSteps >= MIN_BOUT_STEPS) {
            double seconds = Math.max(1.0, (ts - boutStart) / 1000.0);
            // A sudden big jump at an impossible pace is vibration, not walking —
            // except a single batched event, which carries several steps at once.
            if (pending.size() > 1 && pendingSteps / seconds > MAX_STEPS_PER_SEC) {
                pending.clear();
                pendingSteps = 0;
                return;
            }
            boutConfirmed = true;
            for (long[] p : pending) commit(p[1], p[0]);
            pending.clear();
            pendingSteps = 0;
        }
    }

    /** Ends the current bout; an unconfirmed one was noise and is dropped. */
    private void closeBout() {
        pending.clear();
        pendingSteps = 0;
        boutConfirmed = false;
    }

    private void commit(long steps, long ts) {
        addToBucket(ts, steps, 0);
        trackCadence(steps, ts);
    }

    private void trackCadence(long delta, long ts) {
        long minute = ts / 60_000L;
        if (minute == curMinute) {
            curMinuteSteps += delta;
            return;
        }
        if (curMinute >= 0 && curMinuteSteps >= ACTIVE_CADENCE) addToBucket(curMinute * 60_000L, 0, 1);
        curMinute = minute;
        curMinuteSteps = delta;
    }

    private void addToBucket(long ts, long steps, long active) {
        try {
            JSONObject day = dayObject(ts);
            int idx = bucketIndex(ts);
            JSONArray s = day.getJSONArray("s");
            JSONArray a = day.getJSONArray("a");
            s.put(idx, s.getLong(idx) + steps);
            a.put(idx, Math.min(15, a.getLong(idx) + active));
            dirty = true;
        } catch (Exception ignored) {
        }
    }

    /** Write pending changes now (force) or if the last write was over a minute ago. */
    public synchronized void maybePersist(boolean force) {
        long now = System.currentTimeMillis();
        if (!dirty || (!force && now - lastPersist < PERSIST_EVERY_MS)) return;
        prune();
        prefs.edit()
            .putString(K_DAYS, days.toString())
            .putString(K_CUR_ACT, curActivity)
            .putLong(K_CUR_SINCE, curActivitySince)
            .putString(K_SLEEP, sleepSegments.toString())
            .putLong(K_LAST_COUNTER, lastCounter)
            .putLong(K_LAST_TS, lastTs)
            .putInt(K_LAST_BOOT, lastBoot)
            .apply();
        lastPersist = now;
        dirty = false;
    }

    /** Steps counted so far today (local time). */
    public synchronized long todaySteps() {
        JSONObject day = days.optJSONObject(dayKey(System.currentTimeMillis()));
        return day == null ? 0 : sum(day.optJSONArray("s"));
    }

    public synchronized long todayActiveMinutes() {
        JSONObject day = days.optJSONObject(dayKey(System.currentTimeMillis()));
        return day == null ? 0 : sum(day.optJSONArray("a"));
    }

    /** The last `count` local days, oldest first: { date: "yyyy-MM-dd", steps, activeMinutes, quarters: [96] }. */
    public synchronized JSONArray history(int count) {
        maybePersist(false);
        JSONArray out = new JSONArray();
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.DAY_OF_YEAR, -(count - 1));
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        for (int i = 0; i < count; i++) {
            long ts = cal.getTimeInMillis();
            JSONObject day = days.optJSONObject(dayKey(ts));
            if (day != null) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("date", iso.format(new Date(ts)));
                    o.put("steps", sum(day.optJSONArray("s")));
                    o.put("activeMinutes", sum(day.optJSONArray("a")));
                    o.put("quarters", day.optJSONArray("s"));
                    o.put("activities", activitiesFor(day, ts));
                    out.put(o);
                } catch (Exception ignored) {
                }
            }
            cal.add(Calendar.DAY_OF_YEAR, 1);
        }
        return out;
    }

    /** Activity Recognition transition. type: walking / running / cycling / vehicle / still. */
    public synchronized void onActivity(String type, boolean enter, long ts) {
        if (enter) {
            closeActivity(ts);
            curActivity = type;
            curActivitySince = ts;
        } else if (type.equals(curActivity)) {
            closeActivity(ts);
            curActivity = null;
        }
        dirty = true;
        maybePersist(true);
    }

    public synchronized String currentActivity() {
        return curActivity;
    }

    private void closeActivity(long ts) {
        if (curActivity == null || "still".equals(curActivity) || ts <= curActivitySince) return;
        // Ignore implausibly long stretches (missed exit event).
        long from = Math.max(curActivitySince, ts - 6 * 3_600_000L);
        addActivityMs(curActivity, from, ts);
    }

    private void addActivityMs(String type, long from, long to) {
        long t = from;
        while (t < to) {
            Calendar c = Calendar.getInstance();
            c.setTimeInMillis(t);
            c.set(Calendar.HOUR_OF_DAY, 0);
            c.set(Calendar.MINUTE, 0);
            c.set(Calendar.SECOND, 0);
            c.set(Calendar.MILLISECOND, 0);
            c.add(Calendar.DAY_OF_YEAR, 1);
            long end = Math.min(to, c.getTimeInMillis());
            try {
                JSONObject day = dayObject(t);
                JSONObject act = day.optJSONObject("act");
                if (act == null) {
                    act = new JSONObject();
                    day.put("act", act);
                }
                act.put(type, act.optLong(type) + (end - t));
            } catch (Exception ignored) {
            }
            t = end;
        }
        dirty = true;
    }

    // Minutes per activity for one day, including the activity still in progress.
    private JSONObject activitiesFor(JSONObject day, long dayTs) {
        JSONObject out = new JSONObject();
        JSONObject act = day.optJSONObject("act");
        String[] types = { "walking", "running", "cycling", "vehicle" };
        long now = System.currentTimeMillis();
        for (String type : types) {
            long ms = act == null ? 0 : act.optLong(type);
            if (type.equals(curActivity) && dayKey(now).equals(dayKey(dayTs))) {
                Calendar c = Calendar.getInstance();
                c.set(Calendar.HOUR_OF_DAY, 0);
                c.set(Calendar.MINUTE, 0);
                c.set(Calendar.SECOND, 0);
                c.set(Calendar.MILLISECOND, 0);
                long from = Math.max(Math.max(curActivitySince, c.getTimeInMillis()), now - 6 * 3_600_000L);
                if (now > from) ms += now - from;
            }
            try {
                if (ms >= 60_000L) out.put(type, Math.round(ms / 60_000.0));
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    /** A sleep segment from Google's Sleep API (status: 0 = successful, others = missing/partial data). */
    public synchronized void addSleepSegment(long start, long end, int status) {
        try {
            long cutoff = System.currentTimeMillis() - KEEP_SLEEP_MS;
            JSONArray next = new JSONArray();
            for (int i = 0; i < sleepSegments.length(); i++) {
                JSONArray seg = sleepSegments.getJSONArray(i);
                if (seg.getLong(1) < cutoff || seg.getLong(0) == start) continue;
                next.put(seg);
            }
            JSONArray seg = new JSONArray();
            seg.put(start);
            seg.put(end);
            seg.put(status);
            next.put(seg);
            sleepSegments = next;
            dirty = true;
            maybePersist(true);
        } catch (Exception ignored) {
        }
    }

    /** [[startMs, endMs, status], ...] */
    public synchronized JSONArray sleepSegments() {
        try {
            return new JSONArray(sleepSegments.toString());
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private JSONObject dayObject(long ts) throws Exception {
        String key = dayKey(ts);
        JSONObject day = days.optJSONObject(key);
        if (day == null) {
            day = new JSONObject();
            day.put("s", zeros());
            day.put("a", zeros());
            days.put(key, day);
        }
        return day;
    }

    private void prune() {
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.DAY_OF_YEAR, -KEEP_DAYS);
        String cutoff = dayKey(cal.getTimeInMillis());
        Iterator<String> it = days.keys();
        java.util.List<String> drop = new java.util.ArrayList<>();
        while (it.hasNext()) {
            String k = it.next();
            if (k.compareTo(cutoff) < 0) drop.add(k);
        }
        for (String k : drop) days.remove(k);
    }

    private int bootCount() {
        try {
            return Settings.Global.getInt(ctx.getContentResolver(), Settings.Global.BOOT_COUNT);
        } catch (Exception e) {
            return -1;
        }
    }

    private static String dayKey(long ts) {
        return new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date(ts));
    }

    private static int bucketIndex(long ts) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ts);
        int idx = (c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE)) / 15;
        return Math.max(0, Math.min(BUCKETS - 1, idx));
    }

    private static JSONArray zeros() {
        JSONArray a = new JSONArray();
        for (int i = 0; i < BUCKETS; i++) a.put(0);
        return a;
    }

    private static long sum(JSONArray a) {
        if (a == null) return 0;
        long t = 0;
        for (int i = 0; i < a.length(); i++) t += a.optLong(i);
        return t;
    }
}
