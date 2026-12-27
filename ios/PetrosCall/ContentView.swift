import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var store: StateStore
    @State private var tab = 0

    var body: some View {
        TabView(selection: $tab) {
            MessageListView()
                .tabItem { Label("Messages", systemImage: "message.fill") }
                .badge(store.threads.reduce(0) { $0 + $1.unreadCount })
                .tag(0)

            ConnectionView()
                .tabItem { Label("Connection", systemImage: "wifi") }
                .tag(1)

            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape.fill") }
                .tag(2)
        }
        .tint(.blue)
    }
}

struct MessageListView: View {
    @EnvironmentObject private var store: StateStore
    @State private var query = ""

    private var filtered: [MessageThread] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let list = q.isEmpty ? store.threads : store.threads.filter {
            $0.name.lowercased().contains(q) || $0.phone.lowercased().contains(q)
                || $0.messages.contains(where: { $0.text.lowercased().contains(q) })
        }
        return list.sorted { ($0.pinned ? 0 : 1, $0.name) < ($1.pinned ? 0 : 1, $1.name) }
    }

    var body: some View {
        NavigationStack {
            Group {
                if filtered.isEmpty {
                    ContentUnavailableView(
                        "No conversations",
                        systemImage: "message",
                        description: Text(store.connection == .connected
                            ? "Incoming SMS from your Android gateway will appear here."
                            : "Connecting to the Petros Call server…")
                    )
                } else {
                    List(filtered) { thread in
                        NavigationLink(value: thread.id) {
                            row(thread)
                        }
                    }
                    .listStyle(.plain)
                    .refreshable { await store.refresh() }
                }
            }
            .navigationTitle("Messages")
            .searchable(text: $query, prompt: "Search messages")
            .navigationDestination(for: String.self) { id in
                MessageDetailView(threadId: id)
            }
        }
    }

    private func row(_ thread: MessageThread) -> some View {
        HStack(spacing: 12) {
            ZStack {
                Circle().fill(Color.blue.opacity(0.15))
                Text(initials(thread.name))
                    .font(.headline)
                    .foregroundStyle(.blue)
            }
            .frame(width: 44, height: 44)

            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(thread.name).font(.headline).lineLimit(1)
                    Spacer()
                    Text(thread.lastTimestamp).font(.caption).foregroundStyle(.secondary)
                }
                Text(thread.messages.last?.text ?? "No messages yet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            if thread.unreadCount > 0 {
                Text("\(thread.unreadCount)")
                    .font(.caption2.bold())
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Color.blue)
                    .foregroundStyle(.white)
                    .clipShape(Capsule())
            }
        }
        .padding(.vertical, 4)
    }

    private func initials(_ name: String) -> String {
        let parts = name.split(separator: " ")
        let letters = parts.prefix(2).compactMap { $0.first }
        return letters.isEmpty ? "#" : String(letters).uppercased()
    }
}

struct MessageDetailView: View {
    @EnvironmentObject private var store: StateStore
    let threadId: String
    @State private var draft = ""

    private var thread: MessageThread? { store.thread(threadId) }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(thread?.messages ?? []) { message in
                            bubble(message).id(message.id)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                }
                .onChange(of: thread?.messages.count ?? 0) { _, _ in
                    if let last = thread?.messages.last {
                        withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
            }

            HStack(spacing: 8) {
                TextField("Message", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.send)
                    .onSubmit(send)

                Button(action: send) {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 30))
                }
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(.bar)
        }
        .navigationTitle(thread?.name ?? "Conversation")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.markRead(threadId) }
    }

    private func bubble(_ message: ChatMessage) -> some View {
        HStack {
            if message.isMine { Spacer(minLength: 40) }
            VStack(alignment: message.isMine ? .trailing : .leading, spacing: 3) {
                Text(message.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(message.isMine ? Color.blue : Color(.secondarySystemBackground))
                    .foregroundStyle(message.isMine ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                HStack(spacing: 4) {
                    Text(message.timestamp)
                    if let status = message.status { Text("· \(status)") }
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
            if !message.isMine { Spacer(minLength: 40) }
        }
    }

    private func send() {
        let text = draft
        draft = ""
        Task { await store.send(threadId: threadId, text: text) }
    }
}

struct ConnectionView: View {
    @EnvironmentObject private var store: StateStore

    private var color: Color {
        switch store.connection {
        case .connected: return .green
        case .connecting: return .yellow
        case .disconnected: return .red
        }
    }

    private var title: String {
        switch store.connection {
        case .connected: return "Connected"
        case .connecting: return "Waiting for the server"
        case .disconnected: return "Disconnected"
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Server") {
                    HStack(spacing: 12) {
                        Circle().fill(color).frame(width: 12, height: 12)
                        Text(title).font(.headline)
                    }
                    LabeledContent("Address", value: store.serverAddress)
                    LabeledContent("Last sync", value: store.lastSync.map {
                        $0.formatted(date: .omitted, time: .standard)
                    } ?? "—")
                    LabeledContent("Gateway", value: store.gatewayMode)
                    LabeledContent("APNs", value: store.apnsConfigured ? "configured" : "not configured")
                    if let error = store.lastError {
                        Text(error).font(.footnote).foregroundStyle(.red)
                    }
                    Button("Retry now") {
                        Task { await store.refresh() }
                    }
                }
            }
            .navigationTitle("Connection")
            .task { await store.refresh() }
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject private var store: StateStore
    @State private var address = ""
    @State private var token = ""
    @State private var notificationsOn = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Server") {
                    TextField("https://aipetros.xyz/petros-call/", text: $address)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    SecureField("Pair code (6 digits)", text: $token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.numberPad)
                    Button("Save and reconnect") {
                        store.serverAddress = address
                        store.accessToken = token
                        Task { await store.refresh() }
                    }
                }

                Section("Notifications") {
                    Toggle("Native notifications", isOn: $notificationsOn)
                        .onChange(of: notificationsOn) { _, enabled in
                            if enabled {
                                PushCoordinator.shared.requestAuthorization()
                            }
                        }
                    Text("Replies typed into a notification are sent through the Android gateway.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Settings")
            .onAppear {
                address = store.serverAddress
                token = store.accessToken
            }
            .task {
                notificationsOn = await PushCoordinator.shared.notificationSettings() == .authorized
            }
        }
    }
}
