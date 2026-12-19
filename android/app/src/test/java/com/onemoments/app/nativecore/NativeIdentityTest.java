package com.onemoments.app.nativecore;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Base64;

public class NativeIdentityTest {
    @Test
    public void generatesServerCompatibleDeviceKeysAndVerifiableSignedPreKey() {
        NativeIdentity identity = NativeIdentity.generate();

        assertEquals(32, Base64.getDecoder().decode(identity.identityPublicKey).length);
        assertEquals(32, Base64.getDecoder().decode(identity.signingPublicKey).length);
        assertEquals(32, Base64.getDecoder().decode(identity.signedPreKeyPublicKey).length);
        assertEquals(64, Base64.getDecoder().decode(identity.signedPreKeySignature).length);
        assertEquals(NativeIdentity.ONE_TIME_PREKEY_COUNT, identity.oneTimePreKeys.size());
        assertEquals(
            32,
            Base64.getDecoder().decode(identity.oneTimePreKeys.get(0).publicKey).length
        );

        assertTrue(NativeIdentity.verify(
            identity.signingPublicKey,
            NativeIdentity.signedPreKeyMessage(
                identity.signedPreKeyId,
                identity.signedPreKeyPublicKey
            ),
            identity.signedPreKeySignature
        ));

        NativeIdentity restored = NativeIdentity.fromJson(identity.toJson());
        assertNotNull(restored);
        assertEquals(identity.identityPublicKey, restored.identityPublicKey);
        assertEquals(identity.signingPublicKey, restored.signingPublicKey);
        assertEquals(identity.signedPreKeySignature, restored.signedPreKeySignature);
        assertEquals(NativeIdentity.ONE_TIME_PREKEY_COUNT, restored.oneTimePreKeys.size());
        assertTrue(NativeIdentity.verify(
            restored.signingPublicKey,
            NativeIdentity.signedPreKeyMessage(
                restored.signedPreKeyId,
                restored.signedPreKeyPublicKey
            ),
            restored.signedPreKeySignature
        ));
    }
}
