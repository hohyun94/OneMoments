package com.onemoments.app.nativecore;

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters;
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.UUID;

/**
 * 네이티브 기기 신원.
 *
 * 웹 클라이언트의 noble 백엔드와 같은 raw 32바이트 X25519/Ed25519 키를 사용한다.
 * 개인키는 NativeSecureStore(Android Keystore)에만 저장한다.
 */
public final class NativeIdentity {
    public static final int ONE_TIME_PREKEY_COUNT = 20;

    public String identityPrivate;
    public String signingPrivate;
    public String identityPublicKey;
    public String signingPublicKey;
    public String signedPreKeyId;
    public String signedPreKeyPrivate;
    public String signedPreKeyPublicKey;
    public String signedPreKeySignature;
    public final List<OneTimePreKey> oneTimePreKeys = new ArrayList<>();
    public String username = "";
    public String userId;
    public String deviceId;

    public static final class OneTimePreKey {
        public final String id;
        public final String privateKey;
        public final String publicKey;

        public OneTimePreKey(String id, String privateKey, String publicKey) {
            this.id = id;
            this.privateKey = privateKey;
            this.publicKey = publicKey;
        }
    }

    private NativeIdentity() {}

    public static NativeIdentity generate() {
        SecureRandom random = new SecureRandom();
        NativeIdentity identity = new NativeIdentity();

        X25519PrivateKeyParameters identityPrivate =
            new X25519PrivateKeyParameters(random);
        Ed25519PrivateKeyParameters signingPrivate =
            new Ed25519PrivateKeyParameters(random);
        identity.identityPrivate = encode(identityPrivate.getEncoded());
        identity.identityPublicKey = encode(identityPrivate.generatePublicKey().getEncoded());
        identity.signingPrivate = encode(signingPrivate.getEncoded());
        identity.signingPublicKey = encode(signingPrivate.generatePublicKey().getEncoded());

        X25519PrivateKeyParameters signedPreKeyPrivate =
            new X25519PrivateKeyParameters(random);
        identity.signedPreKeyId = UUID.randomUUID().toString();
        identity.signedPreKeyPrivate = encode(signedPreKeyPrivate.getEncoded());
        identity.signedPreKeyPublicKey = encode(
            signedPreKeyPrivate.generatePublicKey().getEncoded()
        );
        identity.signedPreKeySignature = encode(sign(
            signingPrivate,
            signedPreKeyMessage(identity.signedPreKeyId, identity.signedPreKeyPublicKey)
        ));

        for (int index = 0; index < ONE_TIME_PREKEY_COUNT; index += 1) {
            X25519PrivateKeyParameters oneTime = new X25519PrivateKeyParameters(random);
            identity.oneTimePreKeys.add(new OneTimePreKey(
                UUID.randomUUID().toString(),
                encode(oneTime.getEncoded()),
                encode(oneTime.generatePublicKey().getEncoded())
            ));
        }
        return identity;
    }

    public static byte[] signedPreKeyMessage(String id, String publicKey) {
        return ("onemoments-signed-prekey:" + id + ":" + publicKey)
            .getBytes(StandardCharsets.UTF_8);
    }

    public static byte[] sign(Ed25519PrivateKeyParameters privateKey, byte[] message) {
        Ed25519Signer signer = new Ed25519Signer();
        signer.init(true, privateKey);
        signer.update(message, 0, message.length);
        return signer.generateSignature();
    }

    public static boolean verify(String publicKeyBase64, byte[] message, String signatureBase64) {
        Ed25519PublicKeyParameters publicKey = new Ed25519PublicKeyParameters(
            decode(publicKeyBase64),
            0
        );
        Ed25519Signer verifier = new Ed25519Signer();
        verifier.init(false, publicKey);
        verifier.update(message, 0, message.length);
        return verifier.verifySignature(decode(signatureBase64));
    }

    public String toJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("identityPrivate", identityPrivate);
            root.put("signingPrivate", signingPrivate);
            root.put("identityPublicKey", identityPublicKey);
            root.put("signingPublicKey", signingPublicKey);
            root.put("signedPreKeyId", signedPreKeyId);
            root.put("signedPreKeyPrivate", signedPreKeyPrivate);
            root.put("signedPreKeyPublicKey", signedPreKeyPublicKey);
            root.put("signedPreKeySignature", signedPreKeySignature);
            root.put("username", username == null ? "" : username);
            if (userId != null) root.put("userId", userId);
            if (deviceId != null) root.put("deviceId", deviceId);
            JSONArray preKeys = new JSONArray();
            for (OneTimePreKey key : oneTimePreKeys) {
                JSONObject item = new JSONObject();
                item.put("id", key.id);
                item.put("privateKey", key.privateKey);
                item.put("publicKey", key.publicKey);
                preKeys.put(item);
            }
            root.put("oneTimePreKeys", preKeys);
            return root.toString();
        } catch (Exception error) {
            throw new IllegalStateException("Unable to serialize native identity", error);
        }
    }

    public static NativeIdentity fromJson(String json) {
        try {
            JSONObject root = new JSONObject(json);
            NativeIdentity identity = new NativeIdentity();
            identity.identityPrivate = root.getString("identityPrivate");
            identity.signingPrivate = root.getString("signingPrivate");
            identity.identityPublicKey = root.getString("identityPublicKey");
            identity.signingPublicKey = root.getString("signingPublicKey");
            identity.signedPreKeyId = root.getString("signedPreKeyId");
            identity.signedPreKeyPrivate = root.getString("signedPreKeyPrivate");
            identity.signedPreKeyPublicKey = root.getString("signedPreKeyPublicKey");
            identity.signedPreKeySignature = root.getString("signedPreKeySignature");
            identity.username = root.optString("username", "");
            identity.userId = root.optString("userId", null);
            identity.deviceId = root.optString("deviceId", null);
            JSONArray preKeys = root.optJSONArray("oneTimePreKeys");
            if (preKeys != null) {
                for (int index = 0; index < preKeys.length(); index += 1) {
                    JSONObject item = preKeys.getJSONObject(index);
                    identity.oneTimePreKeys.add(new OneTimePreKey(
                        item.getString("id"),
                        item.getString("privateKey"),
                        item.getString("publicKey")
                    ));
                }
            }
            return identity;
        } catch (Exception error) {
            throw new IllegalArgumentException("Invalid native identity", error);
        }
    }

    public String oneTimePreKeysJson() {
        try {
            JSONArray keys = new JSONArray();
            for (OneTimePreKey key : oneTimePreKeys) {
                JSONObject item = new JSONObject();
                item.put("id", key.id);
                item.put("publicKey", key.publicKey);
                keys.put(item);
            }
            return keys.toString();
        } catch (Exception error) {
            throw new IllegalStateException("Unable to serialize one-time prekeys", error);
        }
    }

    private static String encode(byte[] value) {
        return Base64.getEncoder().encodeToString(value);
    }

    private static byte[] decode(String value) {
        return Base64.getDecoder().decode(value);
    }
}
