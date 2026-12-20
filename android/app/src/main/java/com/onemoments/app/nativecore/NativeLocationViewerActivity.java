package com.onemoments.app.nativecore;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.widget.TextView;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;

import com.onemoments.app.R;

import org.json.JSONArray;
import org.json.JSONObject;
import org.osmdroid.config.Configuration;
import org.osmdroid.tileprovider.tilesource.OnlineTileSourceBase;
import org.osmdroid.tileprovider.tilesource.XYTileSource;
import org.osmdroid.util.GeoPoint;
import org.osmdroid.util.MapTileIndex;
import org.osmdroid.views.MapView;
import org.osmdroid.views.overlay.Marker;
import org.osmdroid.views.overlay.Polyline;

import java.io.File;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 위치 뷰어.
 *
 * 로그인한 계정의 시청 공유에서 최근 포인트를 가져와 E2E 복호화하고,
 * osmdroid MapView 에 표시한다. WebView/지도 SDK 키 없이 타일 서버를 쓴다.
 * 계산기의 비밀 코드로만 열리며, 화면이 열려 있는 동안에만 동기화한다.
 */
public final class NativeLocationViewerActivity extends AppCompatActivity {
    private static final long REFRESH_MS = 10_000L;
    private static final String FALLBACK_TILE_URL = "https://tile.openstreetmap.org";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private MapView mapView;
    private TextView status;
    private TextView addressView;
    private Marker marker;
    private Polyline pathLine;
    private LocationManager locationManager;
    private NativeLocationApi api;
    private NativeIdentity identity;
    private volatile boolean destroyed;
    private boolean firstFix = true;
    private String peerShareId;
    private String lastAddressKey;

    private final Runnable refreshRunnable = this::refresh;


    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        setContentView(R.layout.activity_native_location);

        NativeAuthClient auth = new NativeAuthClient(this);
        if (auth.currentSession() == null || auth.currentIdentity() == null) {
            finish();
            return;
        }
        identity = auth.currentIdentity();
        api = new NativeLocationApi(this);
        locationManager = (LocationManager) getSystemService(LOCATION_SERVICE);

        Configuration.getInstance().load(
            this,
            getSharedPreferences("osmdroid", MODE_PRIVATE)
        );
        Configuration.getInstance().setUserAgentValue(getPackageName());
        Configuration.getInstance().setOsmdroidBasePath(
            new File(getCacheDir(), "osmdroid")
        );
        Configuration.getInstance().setOsmdroidTileCache(
            new File(getCacheDir(), "osmdroid/tiles")
        );

        mapView = findViewById(R.id.native_location_map);
        status = findViewById(R.id.native_location_status);
        addressView = findViewById(R.id.native_location_address);
        mapView.setTileSource(tileSource(FALLBACK_TILE_URL));
        mapView.setMultiTouchControls(true);
        mapView.getController().setZoom(16d);

        executor.execute(this::loadConfiguredTileSource);
        handler.post(refreshRunnable);
        NativeLocationCipher.Location cached = NativeLocationCache.get();
        if (cached != null) {
            render(Collections.singletonList(cached));
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        try {
            startService(new Intent(this, NativeLocationService.class));
        } catch (RuntimeException ignored) {
            // 화면이 보이는 동안만 시도한다. 실패해도 서버의 최근 위치는 볼 수 있다.
        }
    }

    @Override
    protected void onStop() {
        try {
            stopService(new Intent(this, NativeLocationService.class));
        } catch (RuntimeException ignored) {
            // 서비스가 이미 내려간 경우.
        }
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mapView != null) mapView.onResume();
    }

    @Override
    protected void onPause() {
        if (mapView != null) mapView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        handler.removeCallbacksAndMessages(null);
        executor.shutdownNow();
        try {
            stopService(new Intent(this, NativeLocationService.class));
        } catch (RuntimeException ignored) {
            // 서비스가 이미 내려간 경우.
        }
        if (mapView != null) mapView.onDetach();
        super.onDestroy();
    }

    private void loadConfiguredTileSource() {
        try {
            String template = api.mapTileUrl();
            if (template == null || template.isEmpty()) return;
            OnlineTileSourceBase source = tileSource(template);
            runOnUiThread(() -> {
                if (!destroyed && mapView != null) mapView.setTileSource(source);
            });
        } catch (Exception ignored) {
            // 공개 설정을 못 읽으면 OSM 기본 타일을 유지한다.
        }
    }

    private OnlineTileSourceBase tileSource(String template) {
        if (template.contains("{z}") || template.contains("{x}") || template.contains("{y}")) {
            return new OnlineTileSourceBase(
                "onemoments",
                0,
                19,
                256,
                "",
                new String[] { template },
                "© OpenStreetMap"
            ) {
                @Override
                public String getTileURLString(long tileIndex) {
                    return template
                        .replace("{z}", String.valueOf(MapTileIndex.getZoom(tileIndex)))
                        .replace("{x}", String.valueOf(MapTileIndex.getX(tileIndex)))
                        .replace("{y}", String.valueOf(MapTileIndex.getY(tileIndex)));
                }
            };
        }
        return new XYTileSource(
            "onemoments",
            0,
            19,
            256,
            ".png",
            new String[] { template },
            "© OpenStreetMap"
        );
    }

    private void refresh() {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                String shareId = findPeerShareId();
                if (shareId == null) {
                    setStatus(getString(R.string.native_sync_waiting));
                    return;
                }
                List<NativeLocationCipher.Location> locations = latestLocations(shareId);
                if (locations.isEmpty()) {
                    setStatus(getString(R.string.native_sync_waiting));
                    return;
                }
                render(locations);
            } catch (Exception error) {
                peerShareId = null;
                setStatus(getString(R.string.native_sync_error));
            } finally {
                if (!destroyed) handler.postDelayed(refreshRunnable, REFRESH_MS);
            }
        });
    }


    /** 내가 시청자로 참여한 공유 중 최근 포인트가 있는 것을 고른다. */
    private String findPeerShareId() throws Exception {
        if (peerShareId != null) return peerShareId;
        JSONArray shares = api.shares();
        long now = System.currentTimeMillis();
        String selected = null;
        long selectedAt = 0;
        for (int index = 0; index < shares.length(); index += 1) {
            JSONObject share = shares.optJSONObject(index);
            if (share == null || share.optBoolean("isOwner")) continue;
            String lastPointAt = share.optString("lastPointAt", "");
            if (lastPointAt.isEmpty()) continue;
            long expiresAt = parseTime(share.optString("expiresAt", ""));
            if (expiresAt > 0 && expiresAt <= now) continue;
            long pointAt = parseTime(lastPointAt);
            if (pointAt >= selectedAt) {
                selectedAt = pointAt;
                selected = share.optString("id", null);
            }
        }
        peerShareId = selected;
        return selected;
    }

    private List<NativeLocationCipher.Location> latestLocations(String shareId) throws Exception {
        JSONArray points = api.points(shareId, 200);
        List<NativeLocationCipher.Location> result = new ArrayList<>();
        for (int index = 0; index < points.length(); index += 1) {
            JSONObject point = points.optJSONObject(index);
            if (point == null) continue;
            try {
                JSONObject payload = new JSONObject();
                payload.put("clientPointId", point.optString("clientPointId"));
                payload.put("ciphertext", point.optString("ciphertext"));
                payload.put("nonce", point.optString("nonce"));
                payload.put("signature", point.optString("signature"));
                payload.put("keys", point.optJSONArray("keys"));
                String plaintext = NativeLocationCipher.decrypt(
                    identity,
                    point.optString("authorSigningPublicKey"),
                    shareId,
                    payload.toString()
                );
                result.add(NativeLocationCipher.decodeLocation(plaintext));
            } catch (RuntimeException ignored) {
                // 이 기기 봉투가 없거나 서명이 잘못된 포인트는 건너뛴다.
            }
        }
        Collections.reverse(result);
        return result;
    }

    private void render(List<NativeLocationCipher.Location> locations) {
        if (locations.isEmpty()) return;
        NativeLocationCipher.Location latest = locations.get(locations.size() - 1);
        List<GeoPoint> points = new ArrayList<>();
        for (NativeLocationCipher.Location location : locations) {
            points.add(new GeoPoint(location.lat, location.lng));
        }
        double pathMeters = pathDistance(locations);
        double selfMeters = distanceFromSelf(latest);
        runOnUiThread(() -> {
            if (destroyed || mapView == null) return;
            if (pathLine == null) {
                pathLine = new Polyline(mapView);
                pathLine.setColor(0xCCE53935);
                pathLine.setWidth(6f);
                mapView.getOverlays().add(pathLine);
            }
            pathLine.setPoints(points);
            if (marker == null) {
                marker = new Marker(mapView);
                marker.setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM);
                marker.setIcon(
                    ContextCompat.getDrawable(
                        NativeLocationViewerActivity.this,
                        android.R.drawable.ic_menu_mylocation
                    )
                );
                mapView.getOverlays().add(marker);
            }
            GeoPoint last = new GeoPoint(latest.lat, latest.lng);
            marker.setPosition(last);
            if (firstFix) {
                firstFix = false;
                mapView.getController().setZoom(16d);
                mapView.getController().animateTo(last);
            }
            StringBuilder text = new StringBuilder();
            text.append(formatDistance(pathMeters)).append(" 경로");
            if (selfMeters >= 0) {
                text.append(" · 상대까지 ").append(formatDistance(selfMeters));
            }
            status.setText(text.toString());
            updateAddress(latest.lat, latest.lng);
            mapView.invalidate();
        });
    }

    /** Android Geocoder 로 좌표를 도로명/동 주소로 바꾼다. 실패하면 좌표만 유지한다. */
    private void updateAddress(double lat, double lng) {
        String key = String.format(Locale.US, "%.4f,%.4f", lat, lng);
        if (key.equals(lastAddressKey)) return;
        lastAddressKey = key;
        runOnUiThread(() -> {
            if (!destroyed && addressView != null) {
                addressView.setText(R.string.native_location_address_loading);
            }
        });
        executor.execute(() -> {
            String label = null;
            try {
                if (Geocoder.isPresent()) {
                    Geocoder geocoder = new Geocoder(this, Locale.KOREAN);
                    List<Address> addresses = geocoder.getFromLocation(lat, lng, 1);
                    if (addresses != null && !addresses.isEmpty()) {
                        label = formatAddress(addresses.get(0));
                    }
                }
            } catch (IOException | RuntimeException ignored) {
                // 네트워크/지오코더가 없으면 좌표만 표시한다.
            }
            String resolved = label;
            runOnUiThread(() -> {
                if (destroyed || addressView == null) return;
                addressView.setText(
                    resolved == null
                        ? getString(R.string.native_location_address_unavailable)
                        : resolved
                );
            });
        });
    }

    private String formatAddress(Address address) {
        String line = address.getAddressLine(0);
        if (line != null && !line.trim().isEmpty()) return line.trim();
        LinkedHashSet<String> parts = new LinkedHashSet<>();
        addPart(parts, address.getAdminArea());
        addPart(parts, address.getLocality());
        addPart(parts, address.getSubAdminArea());
        addPart(parts, address.getSubLocality());
        addPart(parts, address.getThoroughfare());
        addPart(parts, address.getSubThoroughfare());
        return String.join(" ", parts);
    }

    private void addPart(LinkedHashSet<String> parts, String value) {
        if (value != null && !value.trim().isEmpty()) parts.add(value.trim());
    }

    private double pathDistance(List<NativeLocationCipher.Location> locations) {
        if (locations.size() < 2) return 0;
        double meters = 0;
        for (int index = 1; index < locations.size(); index += 1) {
            NativeLocationCipher.Location from = locations.get(index - 1);
            NativeLocationCipher.Location to = locations.get(index);
            meters += haversine(from.lat, from.lng, to.lat, to.lng);
        }
        return meters;
    }

    private double distanceFromSelf(NativeLocationCipher.Location latest) {
        if (locationManager == null) return -1;
        boolean fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) return -1;
        Location best = null;
        for (String provider : new String[] {
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            LocationManager.PASSIVE_PROVIDER
        }) {
            try {
                Location candidate = locationManager.getLastKnownLocation(provider);
                if (candidate != null && (best == null || candidate.getTime() > best.getTime())) {
                    best = candidate;
                }
            } catch (RuntimeException ignored) {
                // 권한/프로바이더가 사라진 경우.
            }
        }
        if (best == null) return -1;
        return haversine(best.getLatitude(), best.getLongitude(), latest.lat, latest.lng);
    }

    private double haversine(double lat1, double lng1, double lat2, double lng2) {
        double earth = 6_371_000;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
            + Math.cos(Math.toRadians(lat1))
            * Math.cos(Math.toRadians(lat2))
            * Math.sin(dLng / 2)
            * Math.sin(dLng / 2);
        return earth * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    private String formatDistance(double meters) {
        if (meters < 1_000) return Math.max(0, Math.round(meters)) + "m";
        return String.format(java.util.Locale.US, "%.1fkm", meters / 1_000);
    }

    private void setStatus(String text) {
        runOnUiThread(() -> {
            if (!destroyed && status != null) status.setText(text);
        });
    }

    private long parseTime(String value) {
        try {
            return Instant.parse(value).toEpochMilli();
        } catch (Exception error) {
            return 0;
        }
    }
}

