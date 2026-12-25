package com.onemoments.app.nativecore;

import android.content.Context;

import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import java.util.concurrent.TimeUnit;

/** 앱 포그라운드 진입 시 즉시 1회 + 시간당 위치 폴링 WorkManager 예약. 알림을 만들지 않는다. */
public final class LocationPollScheduler {
    private static final String WORK_NAME = "onemoments_location_poll";
    private static final String WORK_NOW = "onemoments_location_poll_now";

    private LocationPollScheduler() {}

    public static void schedule(Context context) {
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        Data foregroundInput = new Data.Builder()
            .putBoolean(LocationPollWorker.KEY_FOREGROUND, true)
            .build();
        OneTimeWorkRequest now = new OneTimeWorkRequest.Builder(LocationPollWorker.class)
            .setConstraints(constraints)
            .setInputData(foregroundInput)
            .build();
        WorkManager.getInstance(context)
            .enqueueUniqueWork(WORK_NOW, ExistingWorkPolicy.REPLACE, now);

        PeriodicWorkRequest request =
            new PeriodicWorkRequest.Builder(LocationPollWorker.class, 1, TimeUnit.HOURS)
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                .build();
        WorkManager.getInstance(context)
            .enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request
            );
    }

    public static void cancel(Context context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME);
    }
}
