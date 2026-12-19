package com.onemoments.app.nativecore;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

import okhttp3.Cookie;
import okhttp3.CookieJar;
import okhttp3.HttpUrl;

/** 세션 쿠키를 Keystore 암호화 저장소에 보관하는 OkHttp CookieJar. */
public final class NativeCookieJar implements CookieJar {
    private static final String STORE_KEY = "native.cookies";
    private final NativeSecureStore store;
    private final List<String> entries = new ArrayList<>();

    public NativeCookieJar(NativeSecureStore store) {
        this.store = store;
        load();
    }

    @Override
    public synchronized void saveFromResponse(HttpUrl url, List<Cookie> cookies) {
        for (Cookie cookie : cookies) {
            removeCookie(cookie);
            entries.add(url.toString() + "|" + cookie.toString());
        }
        persist();
    }

    @Override
    public synchronized List<Cookie> loadForRequest(HttpUrl url) {
        long now = System.currentTimeMillis();
        List<Cookie> result = new ArrayList<>();
        Iterator<String> iterator = entries.iterator();
        while (iterator.hasNext()) {
            String entry = iterator.next();
            int split = entry.indexOf('|');
            if (split <= 0) {
                iterator.remove();
                continue;
            }
            try {
                HttpUrl source = HttpUrl.get(entry.substring(0, split));
                Cookie cookie = Cookie.parse(source, entry.substring(split + 1));
                if (cookie == null) {
                    iterator.remove();
                } else if (cookie.expiresAt() < now) {
                    iterator.remove();
                } else if (cookie.matches(url)) {
                    result.add(cookie);
                }
            } catch (Exception error) {
                iterator.remove();
            }
        }
        persist();
        return result;
    }

    public synchronized void clear() {
        entries.clear();
        persist();
    }

    private void removeCookie(Cookie cookie) {
        Iterator<String> iterator = entries.iterator();
        while (iterator.hasNext()) {
            String entry = iterator.next();
            int split = entry.indexOf('|');
            if (split <= 0) continue;
            try {
                Cookie existing = Cookie.parse(
                    HttpUrl.get(entry.substring(0, split)),
                    entry.substring(split + 1)
                );
                if (existing != null
                    && existing.name().equals(cookie.name())
                    && existing.domain().equals(cookie.domain())
                    && existing.path().equals(cookie.path())) {
                    iterator.remove();
                }
            } catch (Exception ignored) {
                iterator.remove();
            }
        }
    }

    private void load() {
        String encoded = store.get(STORE_KEY);
        if (encoded == null) return;
        try {
            JSONArray array = new JSONArray(encoded);
            for (int index = 0; index < array.length(); index += 1) {
                String entry = array.optString(index, null);
                if (entry != null) entries.add(entry);
            }
        } catch (Exception ignored) {
            entries.clear();
        }
    }

    private void persist() {
        JSONArray array = new JSONArray();
        for (String entry : entries) array.put(entry);
        store.put(STORE_KEY, array.toString());
    }
}
