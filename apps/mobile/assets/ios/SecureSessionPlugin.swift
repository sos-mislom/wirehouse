import Foundation
import Security
import Capacitor

@objc(WarehouseSecureSessionPlugin)
public final class WarehouseSecureSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WarehouseSecureSessionPlugin"
    public let jsName = "WarehouseSecureSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]
    private static let queue = DispatchQueue(label: "ru.skladkontur.app.secure-session")
    private let fields = Set(["token", "refreshToken", "sessionId", "userId", "expiresAt"])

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
