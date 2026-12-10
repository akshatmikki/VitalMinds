package com.vitalmind.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;

import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.ActivityTransitionResult;
import com.google.android.gms.location.SleepSegmentEvent;

/** Receives Activity Recognition transitions and Sleep API segments (see ActivitySensing). */
public class ActivityReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        StepStore store = StepStore.get(context);
        if (ActivityTransitionResult.hasResult(intent)) {
            ActivityTransitionResult result = ActivityTransitionResult.extractResult(intent);
            if (result != null) {
                for (ActivityTransitionEvent e : result.getTransitionEvents()) {
                    String type = ActivitySensing.typeName(e.getActivityType());
                    if (type == null) continue;
                    // Event time is nanoseconds since boot; convert to wall-clock.
                    long ageMs = (SystemClock.elapsedRealtimeNanos() - e.getElapsedRealTimeNanos()) / 1_000_000L;
                    long ts = System.currentTimeMillis() - Math.max(0, ageMs);
                    store.onActivity(type, e.getTransitionType() == ActivityTransition.ACTIVITY_TRANSITION_ENTER, ts);
                }
            }
        }
        if (SleepSegmentEvent.hasEvents(intent)) {
            for (SleepSegmentEvent seg : SleepSegmentEvent.extractEvents(intent)) {
                store.addSleepSegment(seg.getStartTimeMillis(), seg.getEndTimeMillis(), seg.getStatus());
            }
        }
    }
}
