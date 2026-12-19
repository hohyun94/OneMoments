package com.onemoments.app.nativecore;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Collections;

public class NativeLocationCipherTest {
    @Test
    public void encryptsAndDecryptsLocationWithV1Envelope() throws Exception {
        NativeIdentity sender = NativeIdentity.generate();
        NativeIdentity recipient = NativeIdentity.generate();
        recipient.deviceId = "recipient-device-id";

        String payload = NativeLocationCipher.encrypt(
            sender,
            "share-id",
            "point-id",
            new NativeLocationCipher.Location(
                37.5665,
                126.9780,
                12.5,
                "2026-12-19T15:00:00.000Z",
                "집"
            ),
            Collections.singletonList(new NativeLocationCipher.Recipient(
                recipient.deviceId,
                recipient.identityPublicKey
            ))
        );

        JSONObject envelope = new JSONObject(payload);
        assertEquals("point-id", envelope.getString("clientPointId"));
        assertEquals(1, envelope.getJSONArray("keys").length());
        assertEquals(1, envelope.getJSONArray("keys").getJSONObject(0).getInt("version"));

        String plaintext = NativeLocationCipher.decrypt(
            recipient,
            sender.signingPublicKey,
            "share-id",
            payload
        );
        assertTrue(plaintext.startsWith("onemoments:location:v1:"));
        String json = new String(
            Base64.getDecoder().decode(
                plaintext.substring("onemoments:location:v1:".length())
            ),
            StandardCharsets.UTF_8
        );
        JSONObject location = new JSONObject(json);
        assertEquals(37.5665, location.getDouble("lat"), 0.000001);
        assertEquals(126.9780, location.getDouble("lng"), 0.000001);
        assertEquals("집", location.getString("label"));
    }
}
