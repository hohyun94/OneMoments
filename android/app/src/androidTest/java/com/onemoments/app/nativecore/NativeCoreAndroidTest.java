package com.onemoments.app.nativecore;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.UUID;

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
}
