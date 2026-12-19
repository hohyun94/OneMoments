package com.onemoments.app.nativecore;

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters;
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.X25519PublicKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.List;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 위치 공유용 네이티브 E2E 암호화.
 *
 * 기존 웹의 v1 정적 봉투(ephemeral X25519 + HKDF + AES-GCM)를 사용한다.
 * ratchet/sender key 없이 모든 시청자 기기에 콘텐츠 키를 포장하므로,
 * 웹 클라이언트의 decryptMessage(v1)와 호환된다. 위치는 1회성 포인트이므로
 * forward secrecy는 포인트마다 새 ephemeral 키로 확보한다.
 */
public final class NativeLocationCipher {
    private static final String LOCATION_PREFIX = "onemoments:location:v1:";
    private static final String HKDF_INFO = "onemoments/v1/wrap";
    private static final int VERSION = 1;
    private static final int KEY_BYTES = 32;
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BITS = 128;

    private NativeLocationCipher() {}

    public static final class Recipient {
        public final String deviceId;
        public final String identityPublicKey;

        public Recipient(String deviceId, String identityPublicKey) {
            this.deviceId = deviceId;
            this.identityPublicKey = identityPublicKey;
        }
    }

    public static final class Location {
        public final double lat;
        public final double lng;
        public final double accuracy;
        public final String at;
        public final String label;

        public Location(double lat, double lng, double accuracy, String at, String label) {
            this.lat = lat;
            this.lng = lng;
            this.accuracy = accuracy;
            this.at = at;
            this.label = label;
        }
    }

    public static String encrypt(
        NativeIdentity sender,
        String conversationId,
        String clientMessageId,
        Location location,
        List<Recipient> recipients
    ) {
        if (recipients.isEmpty()) throw new IllegalArgumentException("No recipients");
        try {
            SecureRandom random = new SecureRandom();
            byte[] contentKey = new byte[KEY_BYTES];
            random.nextBytes(contentKey);
            byte[] nonce = new byte[NONCE_BYTES];
            random.nextBytes(nonce);

            byte[] plaintext = encodeLocation(location).getBytes(StandardCharsets.UTF_8);
            Cipher contentCipher = Cipher.getInstance("AES/GCM/NoPadding");
            contentCipher.init(
                Cipher.ENCRYPT_MODE,
                new SecretKeySpec(contentKey, "AES"),
                new GCMParameterSpec(TAG_BITS, nonce)
            );
            byte[] ciphertext = contentCipher.doFinal(plaintext);
            String ciphertextBase64 = encode(ciphertext);

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            String digestBase64 = encode(digest.digest(ciphertext));
            byte[] signatureMessage = (
                conversationId + "\n" + clientMessageId + "\n" + digestBase64
            ).getBytes(StandardCharsets.UTF_8);
            byte[] signature = sign(sender.signingPrivate, signatureMessage);

            JSONObject payload = new JSONObject();
            payload.put("clientPointId", clientMessageId);
            payload.put("ciphertext", ciphertextBase64);
            payload.put("nonce", encode(nonce));
            payload.put("signature", encode(signature));

            JSONArray keys = new JSONArray();
            for (Recipient recipient : recipients) {
                byte[] ephemeralPrivateRaw = new byte[KEY_BYTES];
                random.nextBytes(ephemeralPrivateRaw);
                X25519PrivateKeyParameters ephemeral =
                    new X25519PrivateKeyParameters(ephemeralPrivateRaw, 0);
                byte[] shared = sharedSecret(
                    ephemeral,
                    new X25519PublicKeyParameters(decode(recipient.identityPublicKey), 0)
                );
                byte[] kek = hkdf(shared);
                byte[] wrapNonce = new byte[NONCE_BYTES];
                random.nextBytes(wrapNonce);
                Cipher wrapCipher = Cipher.getInstance("AES/GCM/NoPadding");
                wrapCipher.init(
                    Cipher.ENCRYPT_MODE,
                    new SecretKeySpec(kek, "AES"),
                    new GCMParameterSpec(TAG_BITS, wrapNonce)
                );
                byte[] wrappedKey = wrapCipher.doFinal(contentKey);
                JSONObject key = new JSONObject();
                key.put("deviceId", recipient.deviceId);
                key.put("version", VERSION);
                key.put("ephemeralPublicKey", encode(ephemeral.generatePublicKey().getEncoded()));
                key.put("wrappedKey", encode(wrappedKey));
                key.put("wrapNonce", encode(wrapNonce));
                keys.put(key);
            }
            payload.put("keys", keys);
            return payload.toString();
        } catch (Exception error) {
            throw new IllegalStateException("Unable to encrypt location", error);
        }
    }

    public static String decrypt(
        NativeIdentity recipient,
        String senderSigningPublicKey,
        String conversationId,
        String payloadJson
    ) {
        try {
            JSONObject payload = new JSONObject(payloadJson);
            String clientMessageId = payload.getString("clientPointId");
            String ciphertextBase64 = payload.getString("ciphertext");
            byte[] ciphertext = decode(ciphertextBase64);

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            String digestBase64 = encode(digest.digest(ciphertext));
            byte[] signatureMessage = (
                conversationId + "\n" + clientMessageId + "\n" + digestBase64
            ).getBytes(StandardCharsets.UTF_8);
            if (!verify(
                senderSigningPublicKey,
                signatureMessage,
                payload.getString("signature")
            )) {
                throw new IllegalArgumentException("Invalid location signature");
            }

            JSONArray keys = payload.getJSONArray("keys");
            JSONObject match = null;
            for (int index = 0; index < keys.length(); index += 1) {
                JSONObject key = keys.getJSONObject(index);
                if (recipient.deviceId != null
                    && recipient.deviceId.equals(key.optString("deviceId"))) {
                    match = key;
                    break;
                }
            }
            if (match == null) throw new IllegalArgumentException("No recipient envelope");

            X25519PrivateKeyParameters recipientPrivate =
                new X25519PrivateKeyParameters(decode(recipient.identityPrivate), 0);
            X25519PublicKeyParameters ephemeralPublic = new X25519PublicKeyParameters(
                decode(match.getString("ephemeralPublicKey")),
                0
            );
            byte[] shared = sharedSecret(recipientPrivate, ephemeralPublic);
            byte[] kek = hkdf(shared);
            Cipher wrapCipher = Cipher.getInstance("AES/GCM/NoPadding");
            wrapCipher.init(
                Cipher.DECRYPT_MODE,
                new SecretKeySpec(kek, "AES"),
                new GCMParameterSpec(TAG_BITS, decode(match.getString("wrapNonce")))
            );
            byte[] contentKey = wrapCipher.doFinal(decode(match.getString("wrappedKey")));

            Cipher contentCipher = Cipher.getInstance("AES/GCM/NoPadding");
            contentCipher.init(
                Cipher.DECRYPT_MODE,
                new SecretKeySpec(contentKey, "AES"),
                new GCMParameterSpec(TAG_BITS, decode(payload.getString("nonce")))
            );
            return new String(contentCipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        } catch (Exception error) {
            throw new IllegalArgumentException("Unable to decrypt location", error);
        }
    }

    /** 복호화된 위치 평문을 좌표 객체로 바꾼다. */
    public static Location decodeLocation(String value) {
        if (value == null || !value.startsWith(LOCATION_PREFIX)) {
            throw new IllegalArgumentException("Invalid location payload");
        }
        try {
            byte[] raw = Base64.getDecoder().decode(value.substring(LOCATION_PREFIX.length()));
            JSONObject json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            return new Location(
                json.getDouble("lat"),
                json.getDouble("lng"),
                json.optDouble("accuracy", 0),
                json.optString("at", ""),
                json.optString("label", null)
            );
        } catch (Exception error) {
            throw new IllegalArgumentException("Unable to decode location", error);
        }
    }

    private static String encodeLocation(Location location) throws Exception {
        JSONObject json = new JSONObject();
        json.put("lat", location.lat);
        json.put("lng", location.lng);
        json.put("accuracy", location.accuracy);
        json.put("at", location.at);
        if (location.label != null && !location.label.trim().isEmpty()) {
            json.put("label", location.label);
        }
        return LOCATION_PREFIX + encode(
            json.toString().getBytes(StandardCharsets.UTF_8)
        );
    }

    private static byte[] sign(String privateKeyBase64, byte[] message) {
        Ed25519PrivateKeyParameters privateKey = new Ed25519PrivateKeyParameters(
            decode(privateKeyBase64),
            0
        );
        Ed25519Signer signer = new Ed25519Signer();
        signer.init(true, privateKey);
        signer.update(message, 0, message.length);
        return signer.generateSignature();
    }

    private static boolean verify(String publicKeyBase64, byte[] message, String signatureBase64) {
        Ed25519PublicKeyParameters publicKey = new Ed25519PublicKeyParameters(
            decode(publicKeyBase64),
            0
        );
        Ed25519Signer verifier = new Ed25519Signer();
        verifier.init(false, publicKey);
        verifier.update(message, 0, message.length);
        return verifier.verifySignature(decode(signatureBase64));
    }

    private static byte[] sharedSecret(
        X25519PrivateKeyParameters privateKey,
        X25519PublicKeyParameters publicKey
    ) {
        byte[] shared = new byte[KEY_BYTES];
        privateKey.generateSecret(publicKey, shared, 0);
        return shared;
    }

    /** HKDF-SHA256(salt=empty, info=onemoments/v1/wrap) 32바이트. */
    private static byte[] hkdf(byte[] shared) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(new byte[KEY_BYTES], "HmacSHA256"));
        byte[] prk = mac.doFinal(shared);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        byte[] info = HKDF_INFO.getBytes(StandardCharsets.UTF_8);
        mac.update(info);
        mac.update((byte) 1);
        byte[] result = mac.doFinal();
        byte[] output = new byte[KEY_BYTES];
        System.arraycopy(result, 0, output, 0, KEY_BYTES);
        return output;
    }

    private static String encode(byte[] value) {
        return Base64.getEncoder().encodeToString(value);
    }

    private static byte[] decode(String value) {
        return Base64.getDecoder().decode(value);
    }
}

