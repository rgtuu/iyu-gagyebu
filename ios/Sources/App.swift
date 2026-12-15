import SwiftUI
import UIKit
import UserNotifications

@main
struct IyuGagyebuApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(AppState.shared)
        }
        .onChange(of: phase) { _, newPhase in
            if newPhase == .active {
                Task {
                    await Reasons.flush()
                    await AppState.shared.reload()
                }
            }
        }
    }
}

@MainActor
final class AppState: ObservableObject {
    static let shared = AppState()
    @Published var openedId: String?
    @Published var logs: [String] = []
    @Published var permission = ""

    func reload() async {
        logs = Log.all()
        permission = await Notifier.permissionText()
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Notifier.register()
        return true
    }

    // 앱을 보고 있을 때도 알림을 배너로 보여 준다.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    // 알림 안에서 이유를 적었거나(FR-N04) 알림을 눌렀을 때(FR-N06). 답장은 앱이 뒤에서 깨어나 처리한다.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard let id = info["id"] as? String else { return }
        if response.actionIdentifier == Notifier.replyAction,
           let input = response as? UNTextInputNotificationResponse {
            let reason = input.userText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !reason.isEmpty else { return }
            let task = await MainActor.run { UIApplication.shared.beginBackgroundTask(expirationHandler: nil) }
            await Reasons.save(id: id, reason: reason)
            await MainActor.run { UIApplication.shared.endBackgroundTask(task) }
        } else if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            await MainActor.run { AppState.shared.openedId = id }
            Log.add("알림을 눌러 앱을 엶: \(id)")
        }
    }
}
