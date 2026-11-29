package ru.skladkontur.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** One authenticated, atomic token pair. Neither keys nor plaintext enter backups. */
@CapacitorPlugin(name = "WarehouseSecureSession")
public class SecureSessionPlugin extends Plugin {
    private static final Object LOCK = new Object();
    private static final String[] FIELDS = {"token", "refreshToken", "sessionId", "userId", "expiresAt"};
    private static final int MAX_BYTES = 65536;

    private AtomicFile store() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "secure-session-v1.bin"));
    }

    private String alias() {
        return getContext().getPackageName() + ".secure-session.v1";
    }

    private byte[] aad() {
        return (getContext().getPackageName() + ":secure-session:v1").getBytes(StandardCharsets.UTF_8);
    }

    private boolean locked() {
        KeyguardManager guard = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        return guard == null || guard.isDeviceLocked();
    }

    private KeyStore keyStore() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore keys = keyStore();
        if (keys.containsAlias(alias())) return (SecretKey) keys.getKey(alias(), null);
        if (!create) throw new SecurityException("Missing session key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
            alias(), KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(false);
        // Android 15 fixes earlier platform issues with unlocked-device keys.
        // Older versions still gate every read/write on the current lock state.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) builder.setUnlockedDeviceRequired(true);
        generator.init(builder.build());
        return generator.generateKey();
    }

    private boolean valid(JSONObject value) {
        if (value == null || value.length() != FIELDS.length) return false;
        Set<String> names = new HashSet<>(Arrays.asList(FIELDS));
        for (Iterator<String> iterator = value.keys(); iterator.hasNext();) if (!names.contains(iterator.next())) return false;
        for (String field : FIELDS) {
            Object item = value.opt(field);
            if (!(item instanceof String) || ((String) item).isEmpty() || ((String) item).length() > 16384) return false;
        }
        return value.toString().getBytes(StandardCharsets.UTF_8).length <= MAX_BYTES;
    }

    @PluginMethod
    public void read(PluginCall call) {
        synchronized (LOCK) {
            if (locked()) { call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED"); return; }
            AtomicFile file = store();
            if (!file.getBaseFile().exists() && !new File(file.getBaseFile().getPath() + ".bak").exists()) {
                JSObject result = new JSObject(); result.put("session", JSONObject.NULL); call.resolve(result); return;
            }
            byte[] plaintext = null;
            try (FileInputStream input = file.openRead(); ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[4096];
                int count;
                while ((count = input.read(chunk)) != -1) {
                    buffer.write(chunk, 0, count);
                    if (buffer.size() > MAX_BYTES + 64) throw new SecurityException("Oversized session");
                }
                byte[] blob = buffer.toByteArray();
                if (blob.length < 29 || blob[0] != 1) throw new SecurityException("Invalid session envelope");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOfRange(blob, 1, 13)));
                cipher.updateAAD(aad());
                plaintext = cipher.doFinal(blob, 13, blob.length - 13);
                JSObject value = new JSObject(new String(plaintext, StandardCharsets.UTF_8));
                if (!valid(value)) throw new SecurityException("Invalid session record");
                JSObject result = new JSObject(); result.put("session", value); call.resolve(result);
            } catch (Exception ignored) {
                // No native exception text, token or file contents are logged.
                call.reject("Войдите в приложение ещё раз", "SECURE_SESSION_CORRUPT");
            } finally {
                if (plaintext != null) Arrays.fill(plaintext, (byte) 0);
            }
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        synchronized (LOCK) {
            if (locked()) { call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED"); return; }
            JSObject value = call.getObject("session");
            if (!valid(value)) { call.reject("Некорректная сессия", "SECURE_SESSION_INVALID"); return; }
            byte[] plaintext = value.toString().getBytes(StandardCharsets.UTF_8);
            AtomicFile file = store();
            FileOutputStream output = null;
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key(true));
                cipher.updateAAD(aad());
                byte[] iv = cipher.getIV();
                if (iv.length != 12) throw new SecurityException("Unexpected GCM nonce");
                byte[] ciphertext = cipher.doFinal(plaintext);
                output = file.startWrite();
                output.write(1); output.write(iv); output.write(ciphertext);
                output.flush(); output.getFD().sync();
                file.finishWrite(output); output = null;
                call.resolve();
            } catch (Exception ignored) {
                if (output != null) file.failWrite(output);
                call.reject("Не удалось сохранить вход. Повторите попытку", "SECURE_SESSION_WRITE_FAILED");
            } finally {
                Arrays.fill(plaintext, (byte) 0);
            }
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (LOCK) {
            try {
                AtomicFile file = store();
                file.delete();
                keyStore().deleteEntry(alias());
                if (file.getBaseFile().exists() || new File(file.getBaseFile().getPath() + ".bak").exists()) throw new SecurityException("Session removal failed");
                call.resolve();
            } catch (Exception ignored) {
                call.reject("Не удалось удалить сохранённый вход", "SECURE_SESSION_CLEAR_FAILED");
            }
        }
    }
}
