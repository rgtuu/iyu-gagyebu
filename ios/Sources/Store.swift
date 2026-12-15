import Foundation
import Security

/// 쓰기 토큰은 키체인에만 둔다 (NFR-N02). 잠긴 화면에서도 단축어가 앱 동작을 부를 수 있게 첫 잠금 해제 뒤부터 읽힌다.
enum Keychain {
    private static let service = "io.github.rgtuu.iyugagyebu"

    static func get(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func set(_ key: String, _ value: String) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
        SecItemDelete(base as CFDictionary)
        guard !value.isEmpty else { return }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}

/// 서버 주소(웹 앱 URL)는 비밀이 아니라서 UserDefaults에 둔다. 토큰은 키체인.
enum Config {
    static var serverURL: String {
        get { UserDefaults.standard.string(forKey: "serverURL") ?? "" }
        set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "serverURL") }
    }

    static var token: String {
        get { Keychain.get("token") ?? "" }
        set { Keychain.set("token", newValue.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    static var isReady: Bool { URL(string: serverURL)?.scheme == "https" && !token.isEmpty }
}

/// 시험 앱에서 무슨 일이 있었는지 사용자가 볼 수 있게 남기는 짧은 기록 (최근 40줄).
enum Log {
    private static let key = "log"
    private static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ko_KR")
        f.timeZone = TimeZone(identifier: "Asia/Seoul")
        f.dateFormat = "MM-dd HH:mm:ss"
        return f
    }()

    static func add(_ line: String) {
        var lines = all()
        lines.insert(formatter.string(from: Date()) + "  " + line, at: 0)
        UserDefaults.standard.set(Array(lines.prefix(40)), forKey: key)
    }

    static func all() -> [String] {
        UserDefaults.standard.stringArray(forKey: key) ?? []
    }
}

/// 알림에서 적었지만 저장하지 못한 이유 (FR-N05). 앱이 다시 활성화되면 보낸다.
enum Queue {
    private static let key = "pendingReasons"

    static func all() -> [[String: String]] {
        (UserDefaults.standard.array(forKey: key) as? [[String: String]]) ?? []
    }

    static func add(id: String, reason: String) {
        var items = all().filter { $0["id"] != id }
        items.append(["id": id, "reason": reason])
        UserDefaults.standard.set(items, forKey: key)
    }

    static func remove(id: String) {
        UserDefaults.standard.set(all().filter { $0["id"] != id }, forKey: key)
    }
}
