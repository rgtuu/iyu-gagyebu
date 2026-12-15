import Foundation

/// 지금 웹 앱과 같은 서버(Apps Script 웹 앱)를 그대로 쓴다 (NFR-N04).
/// POST 본문은 text/plain JSON {action, token, ...}. 구글이 돌려주는 주소 이동은 URLSession이 따라간다.
enum API {
    enum Failure: LocalizedError {
        case notConfigured
        case http(Int)
        case badResponse
        case server(String)

        var errorDescription: String? {
            switch self {
            case .notConfigured: return "서버 주소나 토큰이 없습니다"
            case .http(let code): return "HTTP \(code)"
            case .badResponse: return "응답을 읽지 못했습니다"
            case .server(let code): return "서버 거절: \(code)"
            }
        }
    }

    static func call(_ action: String, _ body: [String: Any] = [:], timeout: TimeInterval = 15) async throws -> [String: Any] {
        guard Config.isReady, let url = URL(string: Config.serverURL) else { throw Failure.notConfigured }
        var payload = body
        payload["action"] = action
        payload["token"] = Config.token
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("text/plain;charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse, http.statusCode != 200 { throw Failure.http(http.statusCode) }
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw Failure.badResponse }
        guard object["ok"] as? Bool == true else { throw Failure.server(object["error"] as? String ?? "unknown") }
        return object
    }
}
