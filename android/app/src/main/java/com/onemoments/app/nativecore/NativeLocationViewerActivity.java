package com.onemoments.app.nativecore;

import android.content.Intent;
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

import java.io.File;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 위치 뷰어.
 *
 * 로그인한 계정의 시청 공유에서 최근 포인트를 가져와 E2E 복호화하고,
 * osmdroid MapView 에 표시한다. WebView/지도 SDK 키 없이 타일 서버를 쓴다.
 * 계산기 디스플레이를 길게 누르면 열린다.
 */
public final class NativeLocationViewerActivity extends AppCompatActivity {
    private static final long REFRESH_MS = 10_000L;
    private static final String FALLBACK_TILE_URL = "https://tile.openstreetmap.org";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private MapView mapView;
    private TextView status;
    private Marker marker;
    private NativeLocationApi api;
    private NativeIdentity identity;
    private volatile boolean destroyed;
    private String peerShareId;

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
        mapView.setTileSource(tileSource(FALLBACK_TILE_URL));
        mapView.setMultiTouchControls(true);
        mapView.getController().setZoom(16d);

        executor.execute(this::loadConfiguredTileSource);
        handler.post(refreshRunnable);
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
                    setStatus("위치 대기 중");
                    return;
                }
                NativeLocationCipher.Location location = latestLocation(shareId);
                if (location == null) {
                    setStatus("위치 대기 중");
                    return;
                }
                render(location);
            } catch (Exception error) {
                peerShareId = null;
                setStatus("위치 동기화 오류");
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

    private NativeLocationCipher.Location latestLocation(String shareId) throws Exception {
        JSONArray points = api.points(shareId);
        JSONObject point = points.optJSONObject(0);
        if (point == null) return null;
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
        return NativeLocationCipher.decodeLocation(plaintext);
    }

    private void render(NativeLocationCipher.Location location) {
        runOnUiThread(() -> {
            if (destroyed || mapView == null) return;
            GeoPoint point = new GeoPoint(location.lat, location.lng);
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
            marker.setPosition(point);
            mapView.getController().animateTo(point);
            mapView.invalidate();
            status.setText("동기화 중");
        });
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

