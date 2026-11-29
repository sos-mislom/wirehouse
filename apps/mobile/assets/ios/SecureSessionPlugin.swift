import Foundation
import Security
import Capacitor
import CryptoKit

@objc(WarehouseSecureSessionPlugin)
public final class WarehouseSecureSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WarehouseSecureSessionPlugin"
    public let jsName = "WarehouseSecureSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unseal", returnType: CAPPluginReturnPromise)
    ]
    private static let queue = DispatchQueue(label: "ru.skladkontur.app.secure-session")
    private let fields = Set(["token", "refreshToken", "sessionId", "userId", "expiresAt"])
    private let maxRecordBytes = 32 * 1024 * 1024
    private enum RecordFailure: Error { case locked, owner, unavailable, invalid, corrupt }

    private func recordQuery(_ scope: String) -> [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "ru.skladkontur.app") + ".secure-record.v1." + scope,
                kSecAttrAccount as String: "enclave-key", kSecAttrSynchronizable as String: false]
    }
    private func recordKey(_ scope: String, create: Bool) throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
        guard SecureEnclave.isAvailable else { throw RecordFailure.unavailable }
        var request = recordQuery(scope)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        request[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
        var saved: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &saved)
        if status == errSecInteractionNotAllowed || status == errSecNotAvailable { throw RecordFailure.locked }
        if status == errSecSuccess {
            guard let wrapped = saved as? Data else { throw RecordFailure.corrupt }
            return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: wrapped)
        }
        guard status == errSecItemNotFound && create else { throw RecordFailure.corrupt }
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil) else { throw RecordFailure.unavailable }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
        var item = recordQuery(scope)
        // This is the Secure Enclave's opaque, hardware-bound representation,
        // never a raw/exportable private key or a persisted symmetric key.
        item[kSecValueData as String] = key.dataRepresentation
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw RecordFailure.unavailable }
        return key
    }
    private func recordContext(_ call: CAPPluginCall) throws -> (scope: String, aad: Data) {
        guard let scope = call.getString("scope"), ["cache", "outbox"].contains(scope),
              let owner = call.getString("owner"), !owner.isEmpty, owner.count <= 200, !owner.contains("\0"),
              let key = call.getString("key"), key.range(of: "^[A-Za-z0-9:_-]{8,200}$", options: .regularExpression) != nil else { throw RecordFailure.invalid }
        let sessionId = call.getString("sessionId") ?? ""
        var request = query
        request[kSecReturnData as String] = true; request[kSecMatchLimit as String] = kSecMatchLimitOne
        request[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
        var value: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &value)
        if status == errSecInteractionNotAllowed || status == errSecNotAvailable { throw RecordFailure.locked }
        guard status == errSecSuccess, let data = value as? Data, data.count <= 65536,
              let session = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              Set(session.keys) == fields,
              session["userId"] == owner,
              (scope == "outbox" ? sessionId.isEmpty : session["sessionId"] == sessionId) else { throw RecordFailure.owner }
        let app = Bundle.main.bundleIdentifier ?? "ru.skladkontur.app"
        return (scope, Data((app + ":secure-record:v1\0" + scope + "\0" + owner + "\0" + sessionId + "\0" + key).utf8))
    }
    private func rejectRecord(_ call: CAPPluginCall, _ error: Error, operation: String) {
        if let reason = error as? RecordFailure {
            switch reason {
            case .locked: call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED"); return
            case .owner: call.reject("Войдите в нужный аккаунт", "SECURE_OWNER_MISMATCH"); return
            case .unavailable: call.reject("Обновите приложение для сохранения действий без сети", "SECURE_STORE_UNAVAILABLE"); return
            default: break
            }
        }
        call.reject("Не удалось открыть сохранённые данные", operation)
    }
    @objc public func seal(_ call: CAPPluginCall) {
        Self.queue.async {
            do {
                let context = try self.recordContext(call)
                guard let text = call.getString("data"), let plaintext = text.data(using: .utf8), plaintext.count <= self.maxRecordBytes else { throw RecordFailure.invalid }
                let key = try self.recordKey(context.scope, create: true)
                let ephemeral = P256.KeyAgreement.PrivateKey()
                let shared = try key.sharedSecretFromKeyAgreement(with: ephemeral.publicKey)
                let aes = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("secure-record-v1".utf8), sharedInfo: context.aad, outputByteCount: 32)
                let box = try AES.GCM.seal(plaintext, using: aes, authenticating: context.aad)
                guard let combined = box.combined else { throw RecordFailure.corrupt }
                var envelope = Data([1]); envelope.append(ephemeral.publicKey.x963Representation); envelope.append(combined)
                call.resolve(["sealed": envelope.base64EncodedString()])
            } catch { self.rejectRecord(call, error, operation: "SECURE_RECORD_SEAL_FAILED") }
        }
    }
    @objc public func unseal(_ call: CAPPluginCall) {
        Self.queue.async {
            do {
                let context = try self.recordContext(call)
                guard let encoded = call.getString("sealed"), encoded.utf8.count <= (self.maxRecordBytes + 128) * 4 / 3 + 8,
                      let envelope = Data(base64Encoded: encoded), envelope.count >= 94, envelope.count <= self.maxRecordBytes + 94, envelope.first == 1 else { throw RecordFailure.invalid }
                let key = try self.recordKey(context.scope, create: false)
                let ephemeral = try P256.KeyAgreement.PublicKey(x963Representation: envelope.subdata(in: 1..<66))
                let shared = try key.sharedSecretFromKeyAgreement(with: ephemeral)
                let aes = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("secure-record-v1".utf8), sharedInfo: context.aad, outputByteCount: 32)
                let box = try AES.GCM.SealedBox(combined: envelope.subdata(in: 66..<envelope.count))
                let plaintext = try AES.GCM.open(box, using: aes, authenticating: context.aad)
                guard let text = String(data: plaintext, encoding: .utf8) else { throw RecordFailure.corrupt }
                call.resolve(["data": text])
            } catch { self.rejectRecord(call, error, operation: "SECURE_RECORD_CORRUPT") }
        }
    }

    private var query: [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "ru.skladkontur.app") + ".secure-session.v1",
            kSecAttrAccount as String: "current",
            kSecAttrSynchronizable as String: false
        ]
    }
    private func valid(_ value: JSObject) -> Bool {
        guard Set(value.keys) == fields else { return false }
        return fields.allSatisfy { key in
            guard let text = value[key] as? String else { return false }
            return !text.isEmpty && text.utf16.count <= 16384
        }
    }
    private func reject(_ call: CAPPluginCall, status: OSStatus, operation: String) {
        if status == errSecInteractionNotAllowed || status == errSecNotAvailable {
            call.reject("Разблокируйте устройство", "SECURE_SESSION_LOCKED")
        } else {
            call.reject("Не удалось открыть сохранённый вход. Войдите ещё раз", operation)
        }
    }
    @objc public func read(_ call: CAPPluginCall) {
        Self.queue.async {
            var request = self.query
            request[kSecReturnData as String] = true
            request[kSecMatchLimit as String] = kSecMatchLimitOne
            request[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
            var result: CFTypeRef?
            let status = SecItemCopyMatching(request as CFDictionary, &result)
            if status == errSecItemNotFound { call.resolve(["session": NSNull()]); return }
            guard status == errSecSuccess else { self.reject(call, status: status, operation: "SECURE_SESSION_CORRUPT"); return }
            guard let data = result as? Data, data.count <= 65536,
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: String] else {
                call.reject("Войдите в приложение ещё раз", "SECURE_SESSION_CORRUPT"); return
            }
            var session: JSObject = [:]
            for (key, value) in object { session[key] = value }
            guard self.valid(session) else { call.reject("Войдите в приложение ещё раз", "SECURE_SESSION_CORRUPT"); return }
            call.resolve(["session": session])
        }
    }
    @objc public func write(_ call: CAPPluginCall) {
        guard let session = call.getObject("session"), valid(session),
              let data = try? JSONSerialization.data(withJSONObject: session), data.count <= 65536 else {
            call.reject("Некорректная сессия", "SECURE_SESSION_INVALID"); return
        }
        Self.queue.async {
            let attributes: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            ]
            var status = SecItemUpdate(self.query as CFDictionary, attributes as CFDictionary)
            if status == errSecItemNotFound {
                var item = self.query
                for (key, value) in attributes { item[key] = value }
                status = SecItemAdd(item as CFDictionary, nil)
            }
            guard status == errSecSuccess else { self.reject(call, status: status, operation: "SECURE_SESSION_WRITE_FAILED"); return }
            call.resolve()
        }
    }
    @objc public func clear(_ call: CAPPluginCall) {
        Self.queue.async {
            let status = SecItemDelete(self.query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                self.reject(call, status: status, operation: "SECURE_SESSION_CLEAR_FAILED"); return
            }
            call.resolve()
        }
    }
}

public final class WarehouseBridgeViewController: CAPBridgeViewController {
    public override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(WarehouseSecureSessionPlugin())
    }
}
