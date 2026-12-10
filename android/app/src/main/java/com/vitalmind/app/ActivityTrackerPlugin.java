package com.vitalmind.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * VitalMind's own step / activity tracker (no Google Fit or Health Connect
 * needed). Exposes the on-device history kept by StepStore and controls the
 * background StepTrackerService.
 */
@CapacitorPlugin(
    name = "ActivityTracker",
    permissions = {
        @Permission(alias = "activity", strings = { Manifest.permission.ACTIVITY_RECOGNITION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    }
)
public class ActivityTrackerPlugin extends Plugin {

    @Override
    public void load() {
        // Re-arm the service whenever the app starts (it may have been killed
        // by the system or a battery saver since the last run).
        StepTrackerService.start(getContext());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        if (!hasStepSensor()) {
            call.reject("This phone has no step counter sensor");
            return;
        }
        List<String> needed = new ArrayList<>();
        if (!activityGranted()) needed.add("activity");
        if (!notificationsGranted() && !call.getBoolean("skipNotifications", false)) needed.add("notifications");
        if (!needed.isEmpty()) {
            requestPermissionForAliases(needed.toArray(new String[0]), call, "afterPermissions");
            return;
        }
        enableAndStart(call);
    }

    @PermissionCallback
    private void afterPermissions(PluginCall call) {
        if (!activityGranted()) {
            JSObject ret = statusObject();
            ret.put("denied", true);
            call.resolve(ret);
            return;
        }
        enableAndStart(call);
    }

    private void enableAndStart(PluginCall call) {
        StepStore store = StepStore.get(getContext());
        store.setTrackingEnabled(true);
        // Take a baseline reading right away so counting starts now.
        readCounterNow();
        StepTrackerService.start(getContext());
        call.resolve(statusObject());
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        StepStore store = StepStore.get(getContext());
        store.setTrackingEnabled(false);
        store.maybePersist(true);
        StepTrackerService.stop(getContext());
        ActivitySensing.unregister(getContext());
        call.resolve(statusObject());
    }

    /** { days: [{ date, steps, activeMinutes, quarters: [96] }] }, oldest first. Takes a fresh sensor reading first. */
    @PluginMethod
    public void getHistory(PluginCall call) {
        int days = Math.max(1, Math.min(35, call.getInt("days", 7)));
        StepStore store = StepStore.get(getContext());
        if (store.isTrackingEnabled() && activityGranted()) {
            readCounterNow();
            StepTrackerService.start(getContext());
        }
        store.maybePersist(true);
        JSONArray history = store.history(days);
        JSObject ret = new JSObject();
        try {
            ret.put("days", new JSArray(history.toString()));
            ret.put("sleepSegments", new JSArray(store.sleepSegments().toString()));
        } catch (Exception e) {
            ret.put("days", new JSArray());
            ret.put("sleepSegments", new JSArray());
        }
        ret.put("currentActivity", store.currentActivity());
        call.resolve(ret);
    }

    /** Background upload settings: { url, token, userId, screenTime }. */
    @PluginMethod
    public void setSyncConfig(PluginCall call) {
        String url = call.getString("url");
        String token = call.getString("token");
        String userId = call.getString("userId");
        if (url == null || token == null || userId == null) {
            call.reject("url, token and userId are required");
            return;
        }
        BackgroundSync.configure(getContext(), url, token, userId, call.getBoolean("screenTime", false));
        BackgroundSync.runAsync(getContext(), true);
        call.resolve();
    }

    @PluginMethod
    public void setSyncScreenTime(PluginCall call) {
        BackgroundSync.setScreenTime(getContext(), call.getBoolean("on", false));
        call.resolve();
    }

    @PluginMethod
    public void getSyncConfig(PluginCall call) {
        android.content.SharedPreferences p = BackgroundSync.prefs(getContext());
        JSObject ret = new JSObject();
        ret.put("userId", p.getString("userId", null));
        ret.put("configured", p.getString("token", null) != null);
        ret.put("screenTime", p.getBoolean("screenTime", false));
        ret.put("lastSync", p.getLong("lastSync", 0));
        call.resolve(ret);
    }

    @PluginMethod
    public void clearSyncConfig(PluginCall call) {
        BackgroundSync.clear(getContext());
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    /** Opens the system battery-optimisation list so the user can let tracking run unrestricted. */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (Exception e) {
            Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            fallback.setData(Uri.parse("package:" + getContext().getPackageName()));
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(fallback);
        }
        call.resolve();
    }

    private JSObject statusObject() {
        JSObject ret = new JSObject();
        ret.put("supported", hasStepSensor());
        ret.put("permission", activityGranted() ? "granted" : "prompt");
        ret.put("notifications", notificationsGranted());
        ret.put("tracking", StepStore.get(getContext()).isTrackingEnabled() && activityGranted());
        ret.put("batteryUnrestricted", ignoringBatteryOptimizations());
        ret.put("todaySteps", StepStore.get(getContext()).todaySteps());
        return ret;
    }

    private boolean hasStepSensor() {
        SensorManager sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        return sm != null && sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null;
    }

    private boolean activityGranted() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean notificationsGranted() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean ignoringBatteryOptimizations() {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    /** One-shot read of the step counter (waits up to 2s for the sensor), recorded into StepStore. */
    private void readCounterNow() {
        SensorManager sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        if (sm == null || !activityGranted()) return;
        Sensor sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
        if (sensor == null) return;

        HandlerThread thread = new HandlerThread("vm-step-read");
        thread.start();
        CountDownLatch latch = new CountDownLatch(1);
        final Context ctx = getContext();
        SensorEventListener listener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent event) {
                if (latch.getCount() == 0) return;
                long ageMs = (SystemClock.elapsedRealtimeNanos() - event.timestamp) / 1_000_000L;
                long ts = System.currentTimeMillis() - Math.max(0, ageMs);
                StepStore.get(ctx).record((long) event.values[0], ts);
                latch.countDown();
            }

            @Override
            public void onAccuracyChanged(Sensor s, int accuracy) {}
        };
        sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_FASTEST, 0, new Handler(thread.getLooper()));
        try {
            latch.await(2, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
        } finally {
            sm.unregisterListener(listener);
            thread.quitSafely();
        }
    }
}
