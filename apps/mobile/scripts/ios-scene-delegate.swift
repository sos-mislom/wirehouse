import UIKit
import Capacitor
import UserNotifications

// UIKit attaches Main.storyboard to this scene before willConnectTo.
final class WarehouseSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        (UIApplication.shared.delegate as? AppDelegate)?.window = window
        self.scene(scene, openURLContexts: connectionOptions.urlContexts)
        for activity in connectionOptions.userActivities {
            self.scene(scene, continue: activity)
        }
        if let response = connectionOptions.notificationResponse {
            // Ensure the storyboard controller has registered the Capacitor notification router.
            window?.rootViewController?.loadViewIfNeeded()
            let center = UNUserNotificationCenter.current()
            center.delegate?.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {})
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        for context in contexts {
            var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
            if let source = context.options.sourceApplication {
                options[.sourceApplication] = source
            }
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: context.url, options: options)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }
}
