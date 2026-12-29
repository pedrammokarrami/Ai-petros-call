import AVFoundation
import CallKit
import Foundation
import PushKit
import UIKit
import WebKit

/// Native call layer for the Relay web view: a PushKit VoIP notification wakes the
/// app through the cloud relay, CallKit shows the lock-screen incoming-call screen,
/// and answer, end and mute are forwarded to the Relay web app in the WKWebView.
final class CallKitManager: NSObject, ObservableObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = CallKitManager()

    @Published private(set) var status: String = "CallKit idle"
    weak var webView: WKWebView?

    private var provider: CXProvider?
    private var registry: PKPushRegistry?
    private var voipToken: String?
    private var serverBase = "https://aipetros.xyz/petros-call/"
    private var sessionToken = ""
    private var callUUIDs: [String: UUID] = [:]
    private var uuidCalls: [UUID: (callId: String, phone: String)] = [:]
    private var pendingActions: [(action: String, phone: String)] = []
    private var audioDeactivateWork: DispatchWorkItem?

    private override init() {
        super.init()
    }

    /// Called once at app launch so PushKit can wake the app for a VoIP push.
    func start() {
        guard provider == nil else { return }
        let configuration = CXProviderConfiguration(localizedName: "Petros Call")
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.phoneNumber]
        let provider = CXProvider(configuration: configuration)
        provider.setDelegate(self, queue: .main)
        self.provider = provider

        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        self.registry = registry
        status = "CallKit ready"
    }

    /// The web view reports its server address and paired session token.
    func configure(serverBase: String, sessionToken: String) {
        let normalized = serverBase.hasSuffix("/") ? serverBase : serverBase + "/"
        let changed = normalized != self.serverBase || sessionToken != self.sessionToken
        self.serverBase = normalized
        self.sessionToken = sessionToken
        if changed {
            registerVoipToken(sandbox: Self.defaultSandbox)
        }
    }

    /// The web view finished loading: pending CallKit actions can be delivered now.
    func attach(webView: WKWebView) {
        self.webView = webView
        let queued = pendingActions
        pendingActions.removeAll()
        for action in queued {
            deliver(action.action, phone: action.phone)
        }
    }

    private static var defaultSandbox: Bool {
        #if DEBUG
            return true
        #else
            return false
        #endif
    }

    private func registerVoipToken(sandbox: Bool) {
        guard let token = voipToken, !token.isEmpty, !sessionToken.isEmpty,
              let url = URL(string: serverBase + "api/voip/register")
        else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(sessionToken)", forHTTPHeaderField: "Authorization")
        let body: [String: Any] = ["token": token, "sandbox": sandbox]
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: request).resume()
    }

    private func deliver(_ action: String, phone: String) {
        guard let webView else {
            pendingActions.append((action: action, phone: phone))
            return
        }
        let safeAction = action.filter { $0.isLetter }
        let safePhone = phone.filter { $0.isNumber || $0 == "+" || $0 == "*" || $0 == "#" }
        let js = "window.petrosCallAction && window.petrosCallAction('\(safeAction)', '\(safePhone)')"
        DispatchQueue.main.async {
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func phone(for uuid: UUID) -> String {
        uuidCalls[uuid]?.phone ?? ""
    }

    private func configureAudio() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
        )
        try? session.setActive(true)
    }

    /// The web view starts and stops call audio for calls placed or answered inside the
    /// Relay page; the app must activate its audio session for the microphone and speaker
    /// to work there too, not only for calls answered through CallKit.
    func setWebCallAudio(active: Bool) {
        audioDeactivateWork?.cancel()
        audioDeactivateWork = nil
        if active {
            configureAudio()
            status = "Call audio active"
            return
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.callUUIDs.isEmpty else { return }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.status = "CallKit ready"
        }
        audioDeactivateWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
    }

    // MARK: - PushKit

    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        voipToken = token
        status = "VoIP push registered"
        registerVoipToken(sandbox: Self.defaultSandbox)
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        voipToken = nil
        status = "VoIP push token invalidated"
    }

    func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        let data = payload.dictionaryPayload
        let kind = data["type"] as? String ?? "incoming-call"
        let callId = data["callId"] as? String ?? UUID().uuidString
        let phone = data["phone"] as? String ?? ""
        let name = (data["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? phone

        if kind == "end-call" {
            if let uuid = callUUIDs[callId] {
                provider?.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                if let entry = uuidCalls[uuid] {
                    callUUIDs.removeValue(forKey: entry.callId)
                }
                uuidCalls.removeValue(forKey: uuid)
            }
            deliver("end", phone: phone)
            completion()
            return
        }

        let uuid = callUUIDs[callId] ?? UUID()
        callUUIDs[callId] = uuid
        uuidCalls[uuid] = (callId, phone)
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .phoneNumber, value: phone.isEmpty ? "Unknown" : phone)
        update.localizedCallerName = name
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsDTMF = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        provider?.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            if error != nil {
                // iOS requires every VoIP push to be reported to CallKit.
                self?.provider?.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                self?.callUUIDs.removeValue(forKey: callId)
                self?.uuidCalls.removeValue(forKey: uuid)
            }
        }
        deliver("ringing", phone: phone)
        completion()
    }

    // MARK: - CallKit

    func providerDidReset(_ provider: CXProvider) {
        callUUIDs.removeAll()
        uuidCalls.removeAll()
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        configureAudio()
        status = "Call answered"
        deliver("answer", phone: phone(for: action.callUUID))
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        let phone = phone(for: action.callUUID)
        deliver("decline", phone: phone)
        if let entry = uuidCalls[action.callUUID] {
            callUUIDs.removeValue(forKey: entry.callId)
        }
        uuidCalls.removeValue(forKey: action.callUUID)
        action.fulfill()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        deliver(action.isMuted ? "mute" : "unmute", phone: "")
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        try? audioSession.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
        )
        try? audioSession.setActive(true)
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        action.fulfill()
    }

    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        action.fulfill()
    }
}
