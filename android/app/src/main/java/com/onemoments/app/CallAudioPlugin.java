package com.onemoments.app;

import android.content.Context;
import android.media.AudioManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 음성 통화 오디오 라우팅(수화부 ↔ 스피커).
 *
 * 안드로이드 WebView 의 WebRTC 오디오는 웹 API(setSinkId 등)로 수화부를 고를 수 없다.
 * 네이티브 AudioManager 로 통신 모드(MODE_IN_COMMUNICATION)를 잡고 스피커폰을 끄면
 * 수화부로 재생된다. JS 는 `Capacitor.Plugins.CallAudio` 로 호출한다.
 */
@CapacitorPlugin(name = "CallAudio")
public class CallAudioPlugin extends Plugin {

    @PluginMethod
    public void setSpeakerphone(PluginCall call) {
        AudioManager audio = audioManager();
        if (audio == null) {
            call.reject("AudioManager unavailable");
            return;
        }
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        try {
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            audio.setSpeakerphoneOn(on);
            call.resolve();
        } catch (Exception error) {
            call.reject("Failed to change audio routing", error);
        }
    }

    @PluginMethod
    public void reset(PluginCall call) {
        AudioManager audio = audioManager();
        if (audio == null) {
            call.resolve();
            return;
        }
        try {
            audio.setSpeakerphoneOn(false);
            audio.setMode(AudioManager.MODE_NORMAL);
            call.resolve();
        } catch (Exception error) {
            call.reject("Failed to reset audio routing", error);
        }
    }

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }
}
