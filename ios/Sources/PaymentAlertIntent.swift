import AppIntents
import Foundation

/// 하나은행 문자 단축어의 두 번째 단계 (FR-N03).
/// 첫 단계(URL 내용 가져오기로 서버에 기록)는 그대로 두고, 그 응답을 이 동작에 넘긴다.
/// 서명이 끊겨 이 동작이 실패해도 기록은 이미 서버에 있다 (NFR-N01).
struct PaymentAlertIntent: AppIntent {
    static var title: LocalizedStringResource = "결제 알림 띄우기"
    static var description = IntentDescription("서버 기록 응답을 받아 이유를 적는 알림을 띄웁니다.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "서버 응답")
    var response: String

    func perform() async throws -> some IntentResult {
        guard let data = response.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            Log.add("단축어: 서버 응답을 읽지 못함")
            return .result()
        }
        if object["skip"] as? Bool == true || object["ignored"] as? Bool == true {
            Log.add("단축어: 알림 없음 (쿠팡, 충전, 무시된 문자)")
            return .result()
        }
        guard let id = object["id"] as? String, !id.isEmpty else {
            Log.add("단축어: 기록 번호 없음")
            return .result()
        }
        let kind = object["kind"] as? String ?? ""
        let status = object["status"] as? String ?? ""
        guard kind == "PAYMENT", status != "DONE" else {
            Log.add("단축어: 알림 없음 (\(kind), \(status))")
            return .result()
        }
        let merchant = object["merchant"] as? String ?? ""
        let amount = (object["amount"] as? NSNumber).map { abs($0.intValue) }
        try await Notifier.showPayment(id: id, merchant: merchant, amount: amount)
        Log.add("단축어: 결제 알림 띄움 \(merchant) \(amount.map { "\($0)원" } ?? "")")
        return .result()
    }
}
