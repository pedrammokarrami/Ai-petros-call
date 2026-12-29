import CoreBluetooth
import Foundation
import WebKit

/// Bluetooth LE direct link to the Android phone: scans for the Petros Call GATT
/// service, reads its pairing token, carries the Relay web app's JSON API requests
/// over GATT and bridges sealed call-audio frames between the web view and the phone.
/// The cloud relay is only used while the phones are apart.
final class BleBridge: NSObject, ObservableObject, CBCentralManagerDelegate, CBPeripheralDelegate, WKScriptMessageHandler {
    static let shared = BleBridge()
    static let serviceUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e00")
    static let infoUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e01")
    static let tokenUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e02")
    static let requestUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e03")
    static let responseUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e04")
    static let audioOutUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e05")
    static let audioInUUID = CBUUID(string: "7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e06")

    /// Injected before the Relay page runs: defines window.petrosBle and routes fetch
    /// and EventSource over the BLE link while it is connected.
    static let bridgeScript = """
    (function () {
      if (window.petrosBle) return;
      var listeners = [];
      var pending = {};
      var seq = 0;
      window.petrosBle = {
        connected: false,
        info: null,
        onChange: null,
        _onResponse: function (id, status, body) {
          var p = pending[id];
          if (!p) return;
          delete pending[id];
          if (status >= 200 && status < 300) {
            p.resolve(new Response(body, { status: status, headers: { 'content-type': 'application/json' } }));
          } else {
            p.reject(new Error('BLE request failed: ' + status));
          }
        },
        _onAudio: function (b64) {
          var bin = atob(b64);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          for (var j = 0; j < listeners.length; j++) { try { listeners[j](bytes); } catch (e) {} }
        },
        _setConnected: function (value, info) {
          this.connected = !!value;
          this.info = info || null;
          if (typeof this.onChange === 'function') { try { this.onChange(this.connected, this.info); } catch (e) {} }
        },
        isConnected: function () { return this.connected; },
        request: function (method, path, body) {
          return new Promise(function (resolve, reject) {
            var id = String(++seq);
            pending[id] = { resolve: resolve, reject: reject };
            window.webkit.messageHandlers.ble.postMessage({ type: 'request', id: id, method: method, path: path, body: body || '' });
          });
        },
        sendAudio: function (bytes) {
          var s = '';
          for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
          window.webkit.messageHandlers.ble.postMessage({ type: 'audio', data: btoa(s) });
        },
        onAudio: function (fn) {
          listeners.push(fn);
          return function () {
            var i = listeners.indexOf(fn);
            if (i >= 0) listeners.splice(i, 1);
          };
        }
      };

      var origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        var body = (init && init.body && typeof init.body === 'string') ? init.body : '';
        if (window.petrosBle.connected && /^(?:\\.\\.\\/|\\/)?api\\//.test(url)) {
          var clean = url.replace(/^\\.\\.\\//, '').replace(/^\\/+/, '');
          return window.petrosBle.request(method, '/' + clean, body);
        }
        return origFetch(input, init);
      };

      var OrigEventSource = window.EventSource;
      window.EventSource = function (url) {
        if (!window.petrosBle.connected) {
          return new OrigEventSource(url);
        }
        var source = this;
        this.onopen = null;
        this.onerror = null;
        source.listeners = {};
        var timer = null;
        var closed = false;
        this.addEventListener = function (type, fn) {
          (source.listeners[type] = source.listeners[type] || []).push(fn);
        };
        this.close = function () { closed = true; if (timer) clearInterval(timer); };
        var poll = function () {
          if (closed) return;
          fetch('api/state').then(function (res) { return res.text(); }).then(function (text) {
            if (source.onopen) { try { source.onopen({}); } catch (e) {} }
            (source.listeners.state || []).forEach(function (fn) { try { fn({ data: text }); } catch (e) {} });
          }).catch(function (err) {
            if (source.onerror) { try { source.onerror(err); } catch (e) {} }
          });
        };
        poll();
        timer = setInterval(poll, 2500);
      };
    })();
    """

    @Published private(set) var status: String = "Bluetooth LE off"
    @Published private(set) var connected = false
    weak var webView: WKWebView?

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var requestChar: CBCharacteristic?
    private var audioInChar: CBCharacteristic?
    private var tokenInfo: [String: Any]?
    private var responseBuffer = Data()
    private var audioOutBuffer = Data()
    private var writeQueue: [(Data, CBCharacteristic, CBCharacteristicWriteType)] = []
    private var writing = false

    private override init() {
        super.init()
    }

    func start() {
        guard central == nil else { return }
        status = "Bluetooth LE starting"
        central = CBCentralManager(delegate: self, queue: .main)
    }

    /// Attach the Relay web view once it exists and sync the current link state.
    func attach(webView: WKWebView) {
        self.webView = webView
        pushConnectedState()
    }

    // MARK: - CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            status = "Scanning for the Android phone"
            central.scanForPeripherals(withServices: [Self.serviceUUID], options: nil)
        case .poweredOff:
            status = "Bluetooth is off"
            markDisconnected()
        case .unauthorized:
            status = "Bluetooth permission is needed"
            markDisconnected()
        default:
            status = "Bluetooth LE unavailable"
            markDisconnected()
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard self.peripheral == nil else { return }
        self.peripheral = peripheral
        peripheral.delegate = self
        status = "Connecting to \(peripheral.name ?? "Android phone")"
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        status = "Connected · discovering services"
        peripheral.discoverServices([Self.serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        status = "Disconnected — scanning"
        markDisconnected()
        requestChar = nil
        audioInChar = nil
        tokenInfo = nil
        responseBuffer.removeAll()
        audioOutBuffer.removeAll()
        writeQueue.removeAll()
        writing = false
        self.peripheral = nil
        if central.state == .poweredOn {
            central.scanForPeripherals(withServices: [Self.serviceUUID], options: nil)
        }
    }

    // MARK: - CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(
                [Self.infoUUID, Self.tokenUUID, Self.requestUUID, Self.responseUUID, Self.audioOutUUID, Self.audioInUUID],
                for: service
            )
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for characteristic in service.characteristics ?? [] {
            if characteristic.uuid == Self.tokenUUID || characteristic.uuid == Self.infoUUID {
                peripheral.readValue(for: characteristic)
            } else if characteristic.uuid == Self.requestUUID {
                requestChar = characteristic
            } else if characteristic.uuid == Self.responseUUID {
                peripheral.setNotifyValue(true, for: characteristic)
            } else if characteristic.uuid == Self.audioOutUUID {
                peripheral.setNotifyValue(true, for: characteristic)
            } else if characteristic.uuid == Self.audioInUUID {
                audioInChar = characteristic
            }
        }
        if requestChar != nil && audioInChar != nil {
            connected = true
            status = "Connected to \(peripheral.name ?? "Android phone")"
            pushConnectedState()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let value = characteristic.value else { return }
        if characteristic.uuid == Self.tokenUUID || characteristic.uuid == Self.infoUUID {
            if let json = try? JSONSerialization.jsonObject(with: value) as? [String: Any] {
                tokenInfo = json
                let name = json["name"] as? String ?? "Android phone"
                status = "Connected to \(name)"
                pushConnectedState()
            }
            return
        }
        if characteristic.uuid == Self.responseUUID {
            responseBuffer.append(value)
            if let message = takeFrame(&responseBuffer),
               let json = try? JSONSerialization.jsonObject(with: message) as? [String: Any] {
                let id = json["id"] as? String ?? ""
                let code = json["status"] as? Int ?? 0
                let body = json["body"] as? String ?? ""
                deliverResponse(id: id, status: code, body: body)
            }
            return
        }
        if characteristic.uuid == Self.audioOutUUID {
            audioOutBuffer.append(value)
            if let frame = takeFrame(&audioOutBuffer) {
                forwardAudio(frame)
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        writing = false
        pumpWrites()
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        writing = false
        pumpWrites()
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "ble", let body = message.body as? [String: Any] else { return }
        let type = body["type"] as? String ?? ""
        if type == "request" {
            guard let requestChar,
                  let data = try? JSONSerialization.data(withJSONObject: [
                      "id": body["id"] as? String ?? "",
                      "method": body["method"] as? String ?? "GET",
                      "path": body["path"] as? String ?? "/api/state",
                      "body": body["body"] as? String ?? "",
                  ])
            else { return }
            enqueueWrite(data, to: requestChar, type: .withResponse)
        } else if type == "audio" {
            guard let audioInChar, let b64 = body["data"] as? String, let raw = Data(base64Encoded: b64) else { return }
            if writeQueue.count > 48 { return }
            enqueueWrite(raw, to: audioInChar, type: .withoutResponse)
        }
    }

    // MARK: - Framing and transport

    private func frame(_ payload: Data) -> Data {
        var out = Data()
        let length = UInt32(payload.count)
        out.append(UInt8((length >> 24) & 0xff))
        out.append(UInt8((length >> 16) & 0xff))
        out.append(UInt8((length >> 8) & 0xff))
        out.append(UInt8(length & 0xff))
        out.append(payload)
        return out
    }

    private func takeFrame(_ buffer: inout Data) -> Data? {
        guard buffer.count >= 4 else { return nil }
        let header = [UInt8](buffer.prefix(4))
        let length = Int(header[0]) << 24 | Int(header[1]) << 16 | Int(header[2]) << 8 | Int(header[3])
        guard length >= 0, length <= 300_000 else {
            buffer.removeAll()
            return nil
        }
        guard buffer.count >= 4 + length else { return nil }
        let body = buffer.subdata(in: 4..<(4 + length))
        buffer = buffer.subdata(in: (4 + length)..<buffer.count)
        return body
    }

    private func enqueueWrite(_ payload: Data, to characteristic: CBCharacteristic, type: CBCharacteristicWriteType) {
        guard let peripheral else { return }
        let framed = frame(payload)
        let limit = peripheral.maximumWriteValueLength(for: type == .withResponse ? .withResponse : .withoutResponse)
        let chunkSize = max(20, min(limit, 180))
        var offset = 0
        while offset < framed.count {
            let end = min(offset + chunkSize, framed.count)
            writeQueue.append((framed.subdata(in: offset..<end), characteristic, type))
            offset = end
        }
        pumpWrites()
    }

    private func pumpWrites() {
        guard !writing, let peripheral, !writeQueue.isEmpty else { return }
        let next = writeQueue.removeFirst()
        if next.2 == .withoutResponse {
            if peripheral.canSendWriteWithoutResponse {
                peripheral.writeValue(next.0, for: next.1, type: .withoutResponse)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.012) { [weak self] in
                    self?.pumpWrites()
                }
            } else {
                writing = true
            }
            return
        }
        writing = true
        peripheral.writeValue(next.0, for: next.1, type: .withResponse)
    }

    private func markDisconnected() {
        connected = false
        pushConnectedState()
    }

    private func pushConnectedState() {
        let info: String
        if let tokenInfo, let data = try? JSONSerialization.data(withJSONObject: tokenInfo),
           let text = String(data: data, encoding: .utf8) {
            info = text
        } else {
            info = "null"
        }
        let script = "window.petrosBle && window.petrosBle._setConnected(\(connected ? "true" : "false"), \(info))"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func deliverResponse(id: String, status: Int, body: String) {
        let script = "window.petrosBle && window.petrosBle._onResponse(\(Self.jsString(id)), \(status), \(Self.jsString(body)))"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func forwardAudio(_ frame: Data) {
        let script = "window.petrosBle && window.petrosBle._onAudio(\(Self.jsString(frame.base64EncodedString())))"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private static func jsString(_ value: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [value])) ?? Data("[\"\"]".utf8)
        let text = String(data: data, encoding: .utf8) ?? "[\"\"]"
        return String(text.dropFirst().dropLast())
    }
}
