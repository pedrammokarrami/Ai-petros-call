import Foundation

struct ChatMessage: Codable, Identifiable, Hashable {
    let id: String
    var sender: String
    var text: String
    var timestamp: String
    var status: String?

    var isMine: Bool { sender == "me" }
}

struct MessageThread: Codable, Identifiable, Hashable {
    let id: String
    var contactId: String?
    var name: String
    var phone: String
    var pinned: Bool
    var unreadCount: Int
    var lastTimestamp: String
    var routeMode: String
    var messages: [ChatMessage]
}

struct GatewayInfo: Codable, Hashable {
    var configured: Bool
    var mode: String
}

struct ServerSnapshot: Codable {
    var ok: Bool
    var demo: Bool
    var gateway: GatewayInfo
    var threads: [MessageThread]
}

struct APNsInfo: Codable {
    var configured: Bool
}

struct HealthResponse: Codable {
    var status: String
    var service: String
    var uptime_s: Int
    var apns: APNsInfo
    var threads: Int?
}
