package ru.skladkontur.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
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
    private static final int MAX_RECORD_BYTES = 32 * 1024 * 1024;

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

    private JSObject storedSession() throws Exception {
        AtomicFile file = store();
        if (!file.getBaseFile().exists() && !new File(file.getBaseFile().getPath() + ".bak").exists()) return null;
        byte[] plaintext = null;
        try (FileInputStream input = file.openRead(); ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096]; int count;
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
            return value;
        } finally { if (plaintext != null) Arrays.fill(plaintext, (byte) 0); }
    }

    private SecretKey recordKey(String scope, boolean create) throws Exception {
        String name = getContext().getPackageName() + ".secure-record.v1." + scope;
        KeyStore keys = keyStore();
        if (keys.containsAlias(name)) return (SecretKey) keys.getKey(name, null);
        if (!create) throw new SecurityException("Missing record key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setRandomizedEncryptionRequired(true).setUserAuthenticationRequired(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) builder.setUnlockedDeviceRequired(true);
        generator.init(builder.build());
        return generator.generateKey();
    }

    private byte[] recordContext(PluginCall call) throws Exception {
        String scope = call.getString("scope"), owner = call.getString("owner"), session = call.getString("sessionId", ""), record = call.getString("key");
        if (!("cache".equals(scope) || "outbox".equals(scope)) || owner == null || owner.isEmpty() || owner.length() > 200 || owner.indexOf('\0') >= 0 || record == null || !record.matches("[A-Za-z0-9:_-]{8,200}")) throw new IllegalArgumentException("Invalid context");
        JSObject current = storedSession();
        if (current == null || !owner.equals(current.getString("userId")) || ("cache".equals(scope) && !session.equals(current.getString("sessionId"))) || ("outbox".equals(scope) && !session.isEmpty())) throw new SecurityException("Record owner mismatch");
        return (getContext().getPackageName() + ":secure-record:v1\0" + scope + "\0" + owner + "\0" + session + "\0" + record).getBytes(StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void seal(PluginCall call) {
        synchronized (LOCK) {
            if (locked()) { call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED"); return; }
            byte[] plaintext = null;
            try {
                byte[] context = recordContext(call);
                String data = call.getString("data");
                if (data == null || data.length() > MAX_RECORD_BYTES) throw new IllegalArgumentException("Oversized record");
                plaintext = data.getBytes(StandardCharsets.UTF_8);
                if (plaintext.length > MAX_RECORD_BYTES) throw new IllegalArgumentException("Oversized record");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, recordKey(call.getString("scope"), true)); cipher.updateAAD(context);
                byte[] iv = cipher.getIV();
                if (iv.length != 12) throw new SecurityException("Unexpected GCM nonce");
                byte[] ciphertext = cipher.doFinal(plaintext);
                ByteArrayOutputStream output = new ByteArrayOutputStream(); output.write(1); output.write(iv); output.write(ciphertext);
                JSObject result = new JSObject(); result.put("sealed", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)); call.resolve(result);
            } catch (SecurityException ignored) { call.reject("Войдите в нужный аккаунт", "SECURE_OWNER_MISMATCH"); }
              catch (Exception ignored) { call.reject("Не удалось сохранить действие на устройстве", "SECURE_RECORD_SEAL_FAILED"); }
            finally { if (plaintext != null) Arrays.fill(plaintext, (byte) 0); }
        }
    }

    @PluginMethod
    public void unseal(PluginCall call) {
        synchronized (LOCK) {
            if (locked()) { call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED"); return; }
            byte[] plaintext = null;
            try {
                byte[] context = recordContext(call);
                String encoded = call.getString("sealed");
                if (encoded == null || encoded.length() > (MAX_RECORD_BYTES + 64L) * 4 / 3 + 8) throw new IllegalArgumentException("Oversized record");
                byte[] blob = Base64.decode(encoded, Base64.NO_WRAP);
                if (blob.length < 29 || blob[0] != 1 || blob.length > MAX_RECORD_BYTES + 29) throw new IllegalArgumentException("Invalid record envelope");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, recordKey(call.getString("scope"), false), new GCMParameterSpec(128, Arrays.copyOfRange(blob, 1, 13))); cipher.updateAAD(context);
                plaintext = cipher.doFinal(blob, 13, blob.length - 13);
                JSObject result = new JSObject(); result.put("data", new String(plaintext, StandardCharsets.UTF_8)); call.resolve(result);
            } catch (SecurityException ignored) { call.reject("Войдите в нужный аккаунт", "SECURE_OWNER_MISMATCH"); }
              catch (Exception ignored) { call.reject("Не удалось открыть сохранённое действие", "SECURE_RECORD_CORRUPT"); }
            finally { if (plaintext != null) Arrays.fill(plaintext, (byte) 0); }
        }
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
