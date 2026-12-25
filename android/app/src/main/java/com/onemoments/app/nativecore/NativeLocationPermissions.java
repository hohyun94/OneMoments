package com.onemoments.app.nativecore;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

/** 위치 권한 확인·요청·앱 설정 이동을 한곳에서 처리한다. */
public final class NativeLocationPermissions {
    public static final int REQUEST_FOREGROUND = 8201;
    public static final int REQUEST_BACKGROUND = 8202;

    private NativeLocationPermissions() {}

    public static boolean hasForeground(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean hasBackground(Context context) {
        if (!hasForeground(context)) return false;
        if (Build.VERSION.SDK_INT < 29) return true;
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_BACKGROUND_LOCATION
        ) == PackageManager.PERMISSION_GRANTED;
    }

    public static void requestForeground(Activity activity) {
        ActivityCompat.requestPermissions(
            activity,
            new String[] {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            },
            REQUEST_FOREGROUND
        );
    }

    public static void requestBackground(Activity activity) {
        if (Build.VERSION.SDK_INT < 29 || hasBackground(activity)) return;
        ActivityCompat.requestPermissions(
            activity,
            new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION },
            REQUEST_BACKGROUND
        );
    }

    /** Android 11+에서 “항상 허용”을 직접 선택해야 할 때 앱 권한 설정을 연다. */
    public static void openAppSettings(Activity activity) {
        Intent intent = new Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:" + activity.getPackageName())
        );
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity.startActivity(intent);
    }
}
