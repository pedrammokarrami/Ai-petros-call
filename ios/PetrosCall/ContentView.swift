import SwiftUI
import WebKit

// The iPhone app shows the same Relay web app as the Android-paired web UI, so
// the look, the 6-digit pairing lock screen, messages, calls and contacts are
// identical to the web experience. A small native toolbar holds server settings.
struct ContentView: View {
    @AppStorage("petros.serverUrl") private var serverUrl = "https://aipetros.xyz/petros-call/"
    @ObservedObject private var callKit = CallKitManager.shared
    @ObservedObject private var ble = BleBridge.shared
    @State private var showingSettings = false
    @State private var addressDraft = ""
    @State private var reloadToken = 0
    @State private var loadError: String?

    private var targetURL: URL? {
        let trimmed = serverUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let normalized = trimmed.hasSuffix("/") ? trimmed : trimmed + "/"
        return URL(string: normalized)
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                if let url = targetURL {
                    RelayWebView(url: url, reloadToken: reloadToken, error: $loadError)
                        .ignoresSafeArea(edges: .bottom)
                } else {
                    ContentUnavailableView(
                        "Server address needed",
                        systemImage: "wifi.exclamationmark",
                        description: Text("Tap the gear and enter the Petros Call server address.")
                    )
                }
                if let loadError {
                    Text(loadError)
                        .font(.footnote)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(.ultraThinMaterial, in: Capsule())
                        .padding(.bottom, 12)
                }
            }
            .navigationTitle("Petros Call")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        reloadToken += 1
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("Reload")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        addressDraft = serverUrl
                        showingSettings = true
                    } label: {
                        Image(systemName: "gearshape.fill")
                    }
                    .accessibilityLabel("Server settings")
                }
            }
            .sheet(isPresented: $showingSettings) {
                NavigationStack {
                    Form {
                        Section("Server") {
                            TextField("https://aipetros.xyz/petros-call/", text: $addressDraft)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                            Button("Save and reload") {
                                serverUrl = addressDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                                loadError = nil
                                reloadToken += 1
                                showingSettings = false
                            }
                        }
                        Section("Pairing") {
                            Text("Open the Petros Call app on the Android phone with the SIM and type the 6-digit code it shows (it changes every minute) on the Relay lock screen. The phone and this iPhone stay linked after that.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Section("Incoming calls on the lock screen") {
                            Text("Incoming calls ring through CallKit when the cloud server has an Apple push key (APNs) configured. Answering opens the call audio in the background.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Text(callKit.status)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Section("Bluetooth LE direct link") {
                            Text("When the Android app advertises its Bluetooth LE link and the phones are near each other, the Relay web app sends texts, call events and encrypted call audio directly over Bluetooth, with the cloud relay used only when the phones are apart.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Text(ble.status)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .navigationTitle("Settings")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") { showingSettings = false }
                        }
                    }
                }
            }
        }
    }
}

struct RelayWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: Int
    @Binding var error: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.websiteDataStore = .default()
        configuration.userContentController.add(context.coordinator, name: "petros")
        configuration.userContentController.add(BleBridge.shared, name: "ble")
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: BleBridge.bridgeScript,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false
            )
        )
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.keyboardDismissMode = .interactive
        webView.load(URLRequest(url: url))
        context.coordinator.loadedKey = "\(url.absoluteString)#\(reloadToken)"
        CallKitManager.shared.attach(webView: webView)
        BleBridge.shared.attach(webView: webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let key = "\(url.absoluteString)#\(reloadToken)"
        if context.coordinator.loadedKey != key {
            context.coordinator.loadedKey = key
            webView.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var loadedKey = ""
        private let parent: RelayWebView

        init(_ parent: RelayWebView) {
            self.parent = parent
        }

        // WKWebView denies getUserMedia (the call microphone) unless its UI delegate
        // grants media capture for the page.
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKMediaCapturePermissionDecision) -> Void
        ) {
            switch type {
            case .microphone, .cameraAndMicrophone:
                decisionHandler(.grant)
            default:
                decisionHandler(.prompt)
            }
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == "petros", let body = message.body as? [String: Any] else { return }
            let kind = body["type"] as? String ?? ""
            if kind == "session" {
                let base = body["base"] as? String ?? ""
                let token = body["token"] as? String ?? ""
                CallKitManager.shared.configure(serverBase: base, sessionToken: token)
            } else if kind == "audio" {
                let active = body["active"] as? Bool ?? false
                CallKitManager.shared.setWebCallAudio(active: active)
            }
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            parent.error = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.error = nil
            CallKitManager.shared.attach(webView: webView)
            BleBridge.shared.attach(webView: webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            parent.error = error.localizedDescription
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: Error
        ) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            parent.error = error.localizedDescription
        }
    }
}
