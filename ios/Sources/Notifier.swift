import Foundation
import UserNotifications

/// 아이폰 안에서 띄우는 알림. 무료 계정은 원격 푸시가 안 되므로 단축어나 앱이 직접 띄운다.
enum Notifier {
    static let category = "REASON"
    static let replyAction = "REASON_REPLY"
    /// FR-I13에서 정한 문장 그대로 (FR-N10).
    static let paymentText = "작성이 필요한 지출이 있습니다."

    /// 알림을 길게 누르거나 내리면 입력 칸이 나온다 (FR-N04). 안내 문구는 비워 둔다.
    static func register() {
        let reply = UNTextInputNotificationAction(
            identifier: replyAction,
            title: "이유 적기",
            options: [],
            textInputButtonTitle: "저장",
            textInputPlaceholder: ""
        )
        let reasonCategory = UNNotificationCategory(identifier: Notifier.category, actions: [reply], intentIdentifiers: [], options: [])
        UNUserNotificationCenter.current().setNotificationCategories([reasonCategory])
    }

    static func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    static func permissionText() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "허용됨"
        case .denied: return "거부됨 (설정 앱에서 켜야 합니다)"
        default: return "아직 묻지 않음"
        }
    }

    static func showPayment(id: String, merchant: String, amount: Int?) async throws {
        register()
        let content = UNMutableNotificationContent()
        content.body = paymentText
        content.sound = .default
        content.categoryIdentifier = category
        content.threadIdentifier = "payment"
        content.userInfo = ["id": id, "merchant": merchant, "amount": amount ?? 0]
        let request = UNNotificationRequest(identifier: "pay-" + id, content: content, trigger: nil)
        try await UNUserNotificationCenter.current().add(request)
    }

    static func showNote(_ text: String, id: String) async {
        let content = UNMutableNotificationContent()
        content.body = text
        content.sound = .default
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}

/// 알림에서 적은 이유를 서버에 저장한다. 실패하면 앱에 보관하고 다음에 앱을 열 때 다시 보낸다 (FR-N05).
enum Reasons {
    static func save(id: String, reason: String) async {
        if id.hasPrefix("TEST-") {
            Log.add("시험 알림 답장 받음: 「\(reason)」 (서버에는 저장하지 않음)")
            return
        }
        do {
            _ = try await API.call("update", ["id": id, "reason": reason])
            Queue.remove(id: id)
            Log.add("이유 저장됨: 「\(reason)」")
        } catch {
            Queue.add(id: id, reason: reason)
            Log.add("이유 저장 실패, 보관함: \(error.localizedDescription)")
            await Notifier.showNote("이유를 저장하지 못했습니다. 앱을 열면 다시 보냅니다.", id: "fail-" + id)
        }
    }

    static func flush() async {
        for item in Queue.all() {
            guard let id = item["id"], let reason = item["reason"] else { continue }
            do {
                _ = try await API.call("update", ["id": id, "reason": reason])
                Queue.remove(id: id)
                Log.add("보관했던 이유 저장됨: 「\(reason)」")
            } catch {
                Log.add("보관한 이유 다시 보내기 실패: \(error.localizedDescription)")
                return
            }
        }
    }
}
