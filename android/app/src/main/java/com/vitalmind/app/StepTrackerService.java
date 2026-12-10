package com.vitalmind.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.text.NumberFormat;

/**
 * Background step tracking, like a fitness app's pedometer: keeps a listener
 * on the hardware step counter so steps are timestamped as they happen (for
 * hourly activity and active minutes) and shows today's count in a quiet,
 * ongoing notification. Sensor events are batched by the chip (up to a
 * minute) so the CPU sleeps between them.
 *
 * Started from the app (ActivityTrackerPlugin.startTracking) and again after a
 * reboot or app update (BootReceiver) while tracking is switched on.
 */
public class StepTrackerService extends Service implements SensorEventListener {
    private static final String CHANNEL_ID = "step_tracking";
    private static final int NOTIFICATION_ID = 4201;
    private static final int MAX_REPORT_LATENCY_US = 60_000_000;
    private static final long NOTIFY_EVERY_MS = 60_000L;
    private static final long SYNC_EVERY_MS = 30 * 60_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable syncTick = new Runnable() {
        @Override
        public void run() {
            StepStore.get(StepTrackerService.this).maybePersist(true);
            BackgroundSync.runAsync(StepTrackerService.this, false);
            handler.postDelayed(this, SYNC_EVERY_MS);
        }
    };

    private SensorManager sensorManager;
    private long lastNotify = 0;
    private long lastNotifiedSteps = -1;

    public static boolean canRun(Context ctx) {
        SensorManager sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sm == null || sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) == null) return false;
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Starts the service if tracking is on and permitted. Safe to call repeatedly. */
    public static boolean start(Context ctx) {
        if (!StepStore.get(ctx).isTrackingEnabled() || !canRun(ctx)) return false;
        try {
            ContextCompat.startForegroundService(ctx, new Intent(ctx, StepTrackerService.class));
            return true;
        } catch (Exception e) {
            // Background-start restrictions (Android 12+) — the app will retry next time it opens.
            return false;
        }
    }

    public static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, StepTrackerService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!StepStore.get(this).isTrackingEnabled() || !canRun(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            Notification n = buildNotification(StepStore.get(this).todaySteps());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        Sensor counter = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
        sensorManager.unregisterListener(this);
        sensorManager.registerListener(this, counter, SensorManager.SENSOR_DELAY_NORMAL, MAX_REPORT_LATENCY_US);
        // Walking / vehicle / still detection + Sleep API (lost on reboot, so re-register here).
        ActivitySensing.register(this);
        // Upload wellbeing data every 30 min even while the app is closed.
        handler.removeCallbacks(syncTick);
        handler.postDelayed(syncTick, 60_000L);
        return START_STICKY;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() != Sensor.TYPE_STEP_COUNTER) return;
        // event.timestamp is nanoseconds since boot; convert to wall-clock time
        // so batched events land in the minute they were actually walked.
        long ageMs = (SystemClock.elapsedRealtimeNanos() - event.timestamp) / 1_000_000L;
        long ts = System.currentTimeMillis() - Math.max(0, ageMs);
        StepStore store = StepStore.get(this);
        store.record((long) event.values[0], ts);

        long now = System.currentTimeMillis();
        if (now - lastNotify >= NOTIFY_EVERY_MS) {
            long steps = store.todaySteps();
            if (steps != lastNotifiedSteps) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.notify(NOTIFICATION_ID, buildNotification(steps));
                lastNotifiedSteps = steps;
            }
            lastNotify = now;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    public void onDestroy() {
        if (sensorManager != null) sensorManager.unregisterListener(this);
        handler.removeCallbacks(syncTick);
        StepStore.get(this).maybePersist(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification buildNotification(long steps) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Step tracking", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shows today's steps while VitalMind counts them in the background");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent tap = open == null ? null : PendingIntent.getActivity(
            this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        long active = StepStore.get(this).todayActiveMinutes();
        String title = NumberFormat.getIntegerInstance().format(steps) + " steps today";
        String text = active > 0 ? active + " active min · VitalMind is tracking your activity" : "VitalMind is tracking your activity";

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_walk)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(tap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }
}
