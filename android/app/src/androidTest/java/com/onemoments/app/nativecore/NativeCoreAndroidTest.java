package com.onemoments.app.nativecore;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.google.firebase.messaging.FirebaseMessaging;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

@RunWith(AndroidJUnit4.class)
public class NativeCoreAndroidTest {
    @Test
    public void generatesKeysAndVerifiesSignedPreKeyOnAndroid() {
        NativeIdentity identity = NativeIdentity.generate();
        assertEquals(20, identity.oneTimePreKeys.size());
        assertTrue(NativeIdentity.verify(
            identity.signingPublicKey,
            NativeIdentity.signedPreKeyMessage(
                identity.signedPreKeyId,
                identity.signedPreKeyPublicKey
            ),
            identity.signedPreKeySignature
        ));
    }

    @Test
    public void secureStoreRoundTripsWithAndroidKeystore() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeSecureStore store = new NativeSecureStore(context);
        String key = "native.test." + UUID.randomUUID();
        store.put(key, "value-123");
        assertEquals("value-123", store.get(key));
        store.remove(key);
        assertNull(store.get(key));
    }

    @Test
    public void buildsCallStyleNotification() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Notification notification = NativeCallNotifications.buildOngoing(
            context,
            "conversation-test",
            "call-test",
            "테스트 발신자",
            false,
            false,
            System.currentTimeMillis()
        );
        assertNotNull(notification);
        assertEquals(Notification.CATEGORY_CALL, notification.category);
    }

    @Test
    public void showsIncomingCallNotification() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            InstrumentationRegistry.getInstrumentation()
                .getUiAutomation()
                .grantRuntimePermission(
                    context.getPackageName(),
                    Manifest.permission.POST_NOTIFICATIONS
                );
        }
        NativeCallNotifications.showIncoming(
            context,
            "conversation-test",
            "call-test",
            "audio",
            "테스트 발신자",
            null
        );
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        boolean found = false;
        for (int attempt = 0; attempt < 20 && !found; attempt += 1) {
            if (manager != null) {
                for (android.service.notification.StatusBarNotification item
                    : manager.getActiveNotifications()) {
                    if (item.getId() == 7201) {
                        found = true;
                        break;
                    }
                }
            }
            if (!found) {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        NativeCallNotifications.cancelIncoming(context, "conversation-test");
        NativeCallRinger.stop();
        assertTrue(found);
    }

    @Test
    public void obtainsFirebaseRegistrationToken() throws Exception {
        CountDownLatch tokenLatch = new CountDownLatch(1);
        AtomicReference<String> tokenValue = new AtomicReference<>();
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (task.isSuccessful()) tokenValue.set(task.getResult());
            tokenLatch.countDown();
        });
        assertTrue(tokenLatch.await(20, TimeUnit.SECONDS));
        assertNotNull(tokenValue.get());
        assertTrue(tokenValue.get().length() > 20);
    }

    @Test
    public void createsNativeWebRtcOffer() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            InstrumentationRegistry.getInstrumentation()
                .getUiAutomation()
                .grantRuntimePermission(
                    context.getPackageName(),
                    Manifest.permission.RECORD_AUDIO
                );
        }
        CountDownLatch offerLatch = new CountDownLatch(1);
        AtomicReference<String> offerSdp = new AtomicReference<>();
        NativeWebRtcEngine engine = new NativeWebRtcEngine(
            context,
            new NativeWebRtcEngine.Listener() {
                @Override
                public void onAnswer(String sdp) {}

                @Override
                public void onOffer(String sdp) {
                    offerSdp.set(sdp);
                    offerLatch.countDown();
                }

                @Override
                public void onIceCandidate(String candidate, String sdpMid, int sdpMLineIndex) {}

                @Override
                public void onConnected() {}

                @Override
                public void onDisconnected() {}

                @Override
                public void onFailed() {}
            }
        );
        assertTrue(engine.start(Collections.emptyList()));
        engine.createOffer();
        assertTrue(offerLatch.await(5, TimeUnit.SECONDS));
        assertNotNull(offerSdp.get());
        assertTrue(offerSdp.get().contains("m=audio"));
        engine.close();
    }

    @Test
    public void launchesIncomingCallScreen() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent intent = new Intent(context, NativeCallActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, "conversation-test")
            .putExtra(NativeCallService.EXTRA_CALL_ID, "call-test")
            .putExtra(NativeCallService.EXTRA_MEDIA, "audio");
        Activity activity = InstrumentationRegistry.getInstrumentation()
            .startActivitySync(intent);
        assertNotNull(activity);
        activity.finish();
    }

    @Test
    public void launchesActiveCallScreen() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent intent = new Intent(context, NativeCallActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(NativeCallService.EXTRA_ACTIVE, true)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, "conversation-test")
            .putExtra(NativeCallService.EXTRA_CALL_ID, "call-test")
            .putExtra(NativeCallService.EXTRA_MEDIA, "audio");
        Activity activity = InstrumentationRegistry.getInstrumentation()
            .startActivitySync(intent);
        assertNotNull(activity);
        activity.finish();
    }

    @Test
    public void inflatesNativeLocationMap() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent intent = new Intent(context, NativeLocationViewerActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Activity activity = InstrumentationRegistry.getInstrumentation()
            .startActivitySync(intent);
        assertNotNull(activity);
        activity.finish();
    }

    @Test
    public void initializesNativeWebRtcAudio() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            InstrumentationRegistry.getInstrumentation()
                .getUiAutomation()
                .grantRuntimePermission(
                    context.getPackageName(),
                    Manifest.permission.RECORD_AUDIO
                );
        }
        NativeWebRtcEngine engine = new NativeWebRtcEngine(
            context,
            new NativeWebRtcEngine.Listener() {
                @Override
                public void onAnswer(String sdp) {}

                @Override
                public void onOffer(String sdp) {}

                @Override
                public void onIceCandidate(String candidate, String sdpMid, int sdpMLineIndex) {}

                @Override
                public void onConnected() {}

                @Override
                public void onDisconnected() {}

                @Override
                public void onFailed() {}
            }
        );
        assertTrue(engine.start(Collections.emptyList()));
        assertTrue(engine.isReady());
        engine.close();
    }
}
