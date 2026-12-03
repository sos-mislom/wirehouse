// Compiled only into the disposable CI simulator project.
#if targetEnvironment(simulator)
import WebKit

extension WarehouseBridgeViewController {
    @MainActor func runKeychainSmokeProbe() {
        guard #available(iOS 15.0, *), let id = ProcessInfo.processInfo.environment["BYTRIX_KEYCHAIN_PROBE"],
              UUID(uuidString: id) != nil, let web = webView,
              let bundle = Bundle.main.bundleIdentifier else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: bundle + ".secure-session.v1",
            kSecAttrAccount as String: "current",
            kSecAttrSynchronizable as String: false,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        let destination = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ci-keychain-\(id).json")
        Task { @MainActor in
            var proof: [String: Any] = ["probe": id, "passed": false]
            func inspect() -> (OSStatus, NSDictionary?) {
                var item: CFTypeRef?
                let status = SecItemCopyMatching(query as CFDictionary, &item)
                return (status, item as? NSDictionary)
            }
            do {
                proof["initialOSStatus"] = Int(inspect().0)
                let ready = "!!(document.querySelector('.login-card form input[type=tel]') && document.querySelector('.login-card button[type=submit]'))"
                let deadline = Date().addingTimeInterval(45)
                var formVisible = false
                while Date() < deadline {
                    if (try? await web.evaluateJavaScript(ready)) as? Bool == true {
                        formVisible = true
                        break
                    }
                    try await Task.sleep(nanoseconds: 200_000_000)
                }
                guard formVisible else { throw ProbeFailure.loginMissing }
                try await Task.sleep(nanoseconds: 750_000_000)
                let clean = try await web.evaluateJavaScript("!document.querySelector('.login-card [role=alert]')")
                proof["cleanLogin"] = clean as? Bool == true
                guard proof["cleanLogin"] as? Bool == true else { throw ProbeFailure.loginAlert }

                let matched = try await web.callAsyncJavaScript("""
                    const run = (method, opts = {}) => window.Capacitor.nativePromise("WarehouseSecureSession", method, opts);
                    if ((await run("read")).session !== null) throw Error('Expected fresh Keychain');
                    const fixture = {token:nonce, refreshToken:nonce, userId:nonce, sessionId:nonce, expiresAt:'2099-01-01T00:00:00Z'};
                    await run("write", {session:fixture});
                    const first = (await run("read")).session;
                    if (!Object.keys(fixture).every(k => first[k] === fixture[k])) throw Error('Read mismatch');
                    fixture.token += '-second';
                    await run("write", {session:fixture});
                    const second = (await run("read")).session;
                    return Object.keys(fixture).every(k => second[k] === fixture[k]);
                    """, arguments: ["nonce": id], in: nil, contentWorld: .page)
                let (status, attributes) = inspect()
                proof["storedOSStatus"] = Int(status)
                proof["nativeBridgeReadWriteUpdate"] = matched as? Bool == true
                let protection = attributes?[kSecAttrAccessible as String] as? String
                let group = attributes?[kSecAttrAccessGroup as String] as? String
                proof["deviceOnlyWhenUnlocked"] = protection == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String
                proof["expectedAccessGroup"] = group == "BYTRIXCI00." + bundle
                guard proof["nativeBridgeReadWriteUpdate"] as? Bool == true, status == errSecSuccess,
                      proof["deviceOnlyWhenUnlocked"] as? Bool == true,
                      proof["expectedAccessGroup"] as? Bool == true else { throw ProbeFailure.keychainAttributes }
                let cleared = try await web.callAsyncJavaScript("""
                    await window.Capacitor.nativePromise("WarehouseSecureSession", "clear", {});
                    return (await window.Capacitor.nativePromise("WarehouseSecureSession", "read", {})).session === null;
                    """, arguments: [:], in: nil, contentWorld: .page)
                proof["finalOSStatus"] = Int(inspect().0)
                guard cleared as? Bool == true, proof["finalOSStatus"] as? Int == Int(errSecItemNotFound),
                      proof["initialOSStatus"] as? Int == Int(errSecItemNotFound) else { throw ProbeFailure.clear }
                proof["passed"] = true
            } catch {
                proof["failure"] = String(describing: error)
            }
            if let data = try? JSONSerialization.data(withJSONObject: proof, options: [.prettyPrinted, .sortedKeys]) {
                try? data.write(to: destination, options: .atomic)
            }
        }
    }

    private enum ProbeFailure: Error { case loginMissing, loginAlert, keychainAttributes, clear }
}
#endif
