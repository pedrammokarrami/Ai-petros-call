import Foundation
import UIKit
import UserNotifications

enum ConnectionState: String {
    case connected, connecting, disconnected
}

@MainActor
final class StateStore: ObservableObject {
    @Published var threads: [MessageThread] = []
    @Published var connection: ConnectionState = .connecting
    @Published var lastSync: Date?
    @Published var apnsConfigured = false
    @Published var gatewayMode = "demo"
    @Published var lastError: String?

    let api = APIClient()
    private var pollingTask: Task<Void, Never>?

    var serverAddress: String {
        get { api.baseURL.absoluteString }
        set {
            if let url = URL(string: newValue) { api.baseURL = url }
            lastSync = nil
            startPolling()
        }
    }

    var accessToken: String {
        get { api.accessToken }
        set {
            api.accessToken = newValue
            lastSync = nil
            lastError = nil
            startPolling()
        }
    }

    // Plan B of the spec: poll every 2 seconds, so a missing APNs key never blocks delivery.
    func startPolling() {
        pollingTask?.cancel()
        pollingTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    func refresh() async {
        do {
            let snapshot = try await api.state()
            threads = snapshot.threads
            gatewayMode = snapshot.gateway.mode
            connection = .connected
            lastSync = Date()
            lastError = nil
            if let health = try? await api.health() {
                apnsConfigured = health.apns.configured
            }
        } catch {
            connection = threads.isEmpty ? .disconnected : .connecting
            lastError = error.localizedDescription
        }
    }

    func thread(_ id: String) -> MessageThread? {
        threads.first(where: { $0.id == id })
    }

    func markRead(_ id: String) async {
        if let snapshot = try? await api.markRead(threadId: id) {
            threads = snapshot.threads
        }
    }

    func send(threadId: String, text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            let snapshot = try await api.send(threadId: threadId, text: trimmed)
            threads = snapshot.threads
            lastSync = Date()
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    func reply(toThread threadId: String, text: String) async {
        await send(threadId: threadId, text: text)
    }

    func registerPushToken(_ token: String, sandbox: Bool) async {
        try? await api.registerDevice(token: token, sandbox: sandbox)
    }
}
