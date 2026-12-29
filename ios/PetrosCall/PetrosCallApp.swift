import SwiftUI

@main
struct PetrosCallApp: App {
    init() {
        CallKitManager.shared.start()
        BleBridge.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
