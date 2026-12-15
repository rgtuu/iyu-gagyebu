import SwiftUI

/// 시험 앱 화면: 서버 연결, 알림 허용, 시험 알림, 기록.
/// 본 앱에서는 이 자리에 지금 웹 앱 화면이 들어간다 (FR-N01).
struct ContentView: View {
    @EnvironmentObject private var state: AppState
    @State private var serverURL = Config.serverURL
    @State private var token = ""
    @State private var tokenSaved = !Config.token.isEmpty
    @State private var message = ""
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                if let id = state.openedId {
                    Section("알림에서 연 기록") {
                        Text(id).font(.footnote.monospaced())
                    }
                }
                Section {
                    TextField("웹 앱 주소 (https://script.google.com/...)", text: $serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField(tokenSaved ? "저장됨 (바꾸려면 새로 입력)" : "쓰기 토큰", text: $token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("저장") { save() }
                    Button("연결 확인") { run { try await check() } }
                } header: {
                    Text("서버")
                }
                Section {
                    LabeledContent("알림", value: state.permission)
                    Button("알림 허용") {
                        run {
                            let granted = await Notifier.requestPermission()
                            message = granted ? "알림이 허용되었습니다." : "알림이 허용되지 않았습니다."
                        }
                    }
                    Button("시험 알림 (저장 안 함)") {
                        run {
                            try await Notifier.showPayment(id: "TEST-\(Int(Date().timeIntervalSince1970))", merchant: "시험", amount: 100)
                            Log.add("시험 알림 띄움")
                            message = "알림을 길게 눌러 입력해 보세요."
                        }
                    }
                    Button("미작성 지출로 시험 (실제 저장)") { run { try await testWithPending() } }
                } header: {
                    Text("알림")
                } footer: {
                    Text("알림이 오면 길게 누르거나 아래로 내려 이유를 적습니다. 화면을 잠근 채로도 해 보세요.")
                }
                if !message.isEmpty {
                    Section { Text(message) }
                }
                Section("기록") {
                    if state.logs.isEmpty {
                        Text("아직 없습니다").foregroundStyle(.secondary)
                    }
                    ForEach(state.logs, id: \.self) { line in
                        Text(line).font(.footnote)
                    }
                }
            }
            .navigationTitle("이유 가계부 시험")
            .disabled(busy)
            .refreshable { await state.reload() }
            .task { await state.reload() }
        }
    }

    private func save() {
        Config.serverURL = serverURL
        if !token.isEmpty {
            Config.token = token
            token = ""
            tokenSaved = true
        }
        message = Config.isReady ? "저장했습니다." : "https 주소와 토큰이 모두 있어야 합니다."
    }

    private func check() async throws {
        let result = try await API.call("list")
        let pending = (result["pending"] as? [Any])?.count ?? 0
        message = "연결되었습니다. 이유를 기다리는 지출이 \(pending)건 있습니다."
        Log.add("연결 확인 성공 (미작성 \(pending)건)")
    }

    private func testWithPending() async throws {
        let result = try await API.call("list")
        let pending = (result["pending"] as? [[String: Any]]) ?? []
        guard let tx = pending.first(where: { ($0["kind"] as? String) == "PAYMENT" }),
              let id = tx["id"] as? String else {
            message = "이유를 기다리는 결제가 없습니다. 100원 이체 뒤에 다시 해 보세요."
            return
        }
        let merchant = tx["merchant"] as? String ?? ""
        let amount = (tx["amount"] as? NSNumber).map { abs($0.intValue) }
        try await Notifier.showPayment(id: id, merchant: merchant, amount: amount)
        Log.add("미작성 지출로 시험 알림: \(merchant) \(amount.map { "\($0)원" } ?? "")")
        message = "\(merchant) \(amount.map { "\($0)원" } ?? "") 알림을 띄웠습니다. 알림 안에서 이유를 적으면 서버에 저장됩니다."
    }

    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        Task {
            do { try await work() } catch {
                message = error.localizedDescription
                Log.add("오류: \(error.localizedDescription)")
            }
            busy = false
            await state.reload()
        }
    }
}
