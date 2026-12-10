package com.vitalmind.app;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.google.android.gms.location.ActivityRecognition;
import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionRequest;
import com.google.android.gms.location.DetectedActivity;
import com.google.android.gms.location.SleepSegmentRequest;

import java.util.ArrayList;
import java.util.List;

/**
 * Low-power motion & sleep detection from Google Play services, using the
 * phone's sensors (accelerometer, gyroscope, light) via the sensor hub:
 *  - Activity Recognition transitions: walking / running / cycling / in a
 *    vehicle / still — used for the activity breakdown and to drop "steps"
 *    from road bumps while in a vehicle.
 *  - Sleep API: sleep segments (detected from motion + ambient light), used
 *    as the phone's own sleep tracker.
 * Registrations don't survive a reboot or app update, so register() runs
 * whenever tracking starts (app open, BootReceiver).
 */
public final class ActivitySensing {
    private ActivitySensing() {}

    @SuppressLint("MissingPermission") // callers check ACTIVITY_RECOGNITION (StepTrackerService.canRun)
    public static void register(Context ctx) {
        if (!StepTrackerService.canRun(ctx)) return;
        PendingIntent pi = pendingIntent(ctx);
        try {
            List<ActivityTransition> transitions = new ArrayList<>();
            int[] types = {
                DetectedActivity.WALKING, DetectedActivity.RUNNING, DetectedActivity.ON_BICYCLE,
                DetectedActivity.IN_VEHICLE, DetectedActivity.STILL,
            };
            for (int type : types) {
                transitions.add(new ActivityTransition.Builder().setActivityType(type)
                    .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build());
                transitions.add(new ActivityTransition.Builder().setActivityType(type)
                    .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_EXIT).build());
            }
            ActivityRecognition.getClient(ctx).requestActivityTransitionUpdates(new ActivityTransitionRequest(transitions), pi);
        } catch (Exception ignored) {
            // No Play services / permission revoked: step tracking still works without it.
        }
        try {
            ActivityRecognition.getClient(ctx).requestSleepSegmentUpdates(pi, SleepSegmentRequest.getDefaultSleepSegmentRequest());
        } catch (Exception ignored) {
        }
    }

    @SuppressLint("MissingPermission")
    public static void unregister(Context ctx) {
        PendingIntent pi = pendingIntent(ctx);
        try {
            ActivityRecognition.getClient(ctx).removeActivityTransitionUpdates(pi);
            ActivityRecognition.getClient(ctx).removeSleepSegmentUpdates(pi);
        } catch (Exception ignored) {
        }
    }

    private static PendingIntent pendingIntent(Context ctx) {
        Intent intent = new Intent(ctx, ActivityReceiver.class);
        // Play services fills in the results, so the intent must be mutable.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(ctx, 7301, intent, flags);
    }

    static String typeName(int type) {
        switch (type) {
            case DetectedActivity.WALKING: return "walking";
            case DetectedActivity.RUNNING: return "running";
            case DetectedActivity.ON_BICYCLE: return "cycling";
            case DetectedActivity.IN_VEHICLE: return "vehicle";
            case DetectedActivity.STILL: return "still";
            default: return null;
        }
    }
}
