package app.petros.call

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue

/**
 * Bluetooth LE direct link: the Android phone advertises a Petros Call GATT service
 * carrying its pairing token. The iPhone app connects as the central, sends JSON API
 * requests (state, texts, calls) that are answered by the phone's local server, and
 * exchanges sealed call-audio frames — no WiFi or tethering needed.
 */
object BleLink {
    val SERVICE: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e00")
    val CHAR_INFO: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e01")
    val CHAR_TOKEN: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e02")
    val CHAR_REQUEST: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e03")
    val CHAR_RESPONSE: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e04")
    val CHAR_AUDIO_OUT: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e05")
    val CHAR_AUDIO_IN: UUID = UUID.fromString("7f2b1e60-9c3a-4d6d-9b47-2f5a6c1d9e06")

    @Volatile private var running = false
    @Volatile private var connectedCount = 0
    private var gattServer: BluetoothGattServer? = null
    private var advertiser: android.bluetooth.le.BluetoothLeAdvertiser? = null
    private var appContext: Context? = null
    private val devices = CopyOnWriteArrayList<BluetoothDevice>()
    private val buffers = HashMap<String, ByteArrayOutputStream>()
    private val mtuByDevice = HashMap<String, Int>()
    private var responseChar: BluetoothGattCharacteristic? = null
    private var audioOutChar: BluetoothGattCharacteristic? = null

    private class Outbound(val device: BluetoothDevice?, val characteristic: BluetoothGattCharacteristic?, val payload: ByteArray)
    private val outbound = LinkedBlockingQueue<Outbound>()
    private var senderThread: Thread? = null

    fun isRunning(): Boolean = running

    fun statusText(): String = when {
        !running -> "Off"
        connectedCount > 0 -> "Advertising · $connectedCount connected"
        else -> "Advertising as Petros Call"
    }

    @SuppressLint("MissingPermission")
    fun start(ctx: Context): Boolean {
        if (running) return true
        val app = ctx.applicationContext
        appContext = app
        val manager = app.getSystemService(BluetoothManager::class.java) ?: return false
        val adapter = manager.adapter ?: return false
        if (!adapter.isEnabled) return false
        val service = BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY)
        val tokenChar = BluetoothGattCharacteristic(
            CHAR_TOKEN,
            BluetoothGattCharacteristic.PROPERTY_READ,
            BluetoothGattCharacteristic.PERMISSION_READ,
        )
        val requestChar = BluetoothGattCharacteristic(
            CHAR_REQUEST,
            BluetoothGattCharacteristic.PROPERTY_WRITE,
            BluetoothGattCharacteristic.PERMISSION_WRITE,
        )
        val response = BluetoothGattCharacteristic(
            CHAR_RESPONSE,
            BluetoothGattCharacteristic.PROPERTY_NOTIFY,
            BluetoothGattCharacteristic.PERMISSION_READ,
        )
        val audioOut = BluetoothGattCharacteristic(
            CHAR_AUDIO_OUT,
            BluetoothGattCharacteristic.PROPERTY_NOTIFY,
            BluetoothGattCharacteristic.PERMISSION_READ,
        )
        val audioIn = BluetoothGattCharacteristic(
            CHAR_AUDIO_IN,
            BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
            BluetoothGattCharacteristic.PERMISSION_WRITE,
        )
        val cccdUuid = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        response.addDescriptor(BluetoothGattDescriptor(cccdUuid, BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE))
        audioOut.addDescriptor(BluetoothGattDescriptor(cccdUuid, BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE))
        service.addCharacteristic(tokenChar)
        service.addCharacteristic(requestChar)
        service.addCharacteristic(response)
        service.addCharacteristic(audioOut)
        service.addCharacteristic(audioIn)
        responseChar = response
        audioOutChar = audioOut
        val server = runCatching { manager.openGattServer(app, gattCallback) }.getOrNull()
        if (server == null) return false
        gattServer = server
        server.addService(service)
        running = true
        senderThread = Thread({ sendLoop() }, "petros-ble-sender").also { it.start() }
        val adv = runCatching { adapter.bluetoothLeAdvertiser }.getOrNull()
        advertiser = adv
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setConnectable(true)
            .setTimeout(0)
            .build()
        val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE)).setIncludeDeviceName(false).build()
        val advertised = runCatching {
            if (adv == null) false else {
                adv.startAdvertising(settings, data, advertiseCallback)
                true
            }
        }.getOrDefault(false)
        if (!advertised) {
            cleanupAfterFailure()
            return false
        }
        return true
    }

    private fun cleanupAfterFailure() {
        running = false
        runCatching { advertiser?.stopAdvertising(advertiseCallback) }
        advertiser = null
        outbound.clear()
        senderThread?.interrupt()
        senderThread = null
        runCatching { gattServer?.close() }
        gattServer = null
        devices.clear()
        buffers.clear()
        connectedCount = 0
    }

    @SuppressLint("MissingPermission")
    fun stop() {
        if (!running) return
        running = false
        runCatching { advertiser?.stopAdvertising(advertiseCallback) }
        advertiser = null
        outbound.clear()
        senderThread?.interrupt()
        senderThread = null
        for (device in devices) {
            runCatching { gattServer?.cancelConnection(device) }
        }
        runCatching { gattServer?.close() }
        gattServer = null
        devices.clear()
        buffers.clear()
        connectedCount = 0
    }

    private val advertiseCallback = object : AdvertiseCallback() {
        override fun onStartFailure(errorCode: Int) {
            cleanupAfterFailure()
        }
    }

    private val gattCallback = object : BluetoothGattServerCallback() {
        override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                if (!devices.contains(device)) devices.add(device)
                connectedCount = devices.size
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                devices.remove(device)
                connectedCount = devices.size
                buffers.remove(device.address + ":req")
                buffers.remove(device.address + ":audio")
                mtuByDevice.remove(device.address)
            }
        }

        override fun onMtuChanged(device: BluetoothDevice, mtu: Int) {
            mtuByDevice[device.address] = mtu
        }

        @SuppressLint("MissingPermission")
        override fun onCharacteristicReadRequest(
            device: BluetoothDevice,
            requestId: Int,
            offset: Int,
            characteristic: BluetoothGattCharacteristic,
        ) {
            if (characteristic.uuid == CHAR_TOKEN) {
                val ctx = appContext
                val token = JSONObject()
                    .put("v", 1)
                    .put("service", "petros-call")
                    .put("deviceId", ctx?.let { Prefs.deviceId(it) } ?: "")
                    .put("name", ctx?.let { Prefs.deviceName(it) } ?: "Android phone")
                    .put("token", ctx?.let { linkToken(it) } ?: "")
                    .toString()
                    .toByteArray(Charsets.UTF_8)
                val slice = if (offset in 0 until token.size) token.copyOfRange(offset, token.size) else null
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, slice)
            } else {
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
            }
        }

        @SuppressLint("MissingPermission")
        override fun onCharacteristicWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            characteristic: BluetoothGattCharacteristic,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            val data = value ?: ByteArray(0)
            if (responseNeeded) {
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
            }
            when (characteristic.uuid) {
                CHAR_REQUEST -> {
                    val message = appendChunk(device, "req", data) ?: return
                    handleRequest(device, message)
                }
                CHAR_AUDIO_IN -> {
                    val frame = appendChunk(device, "audio", data) ?: return
                    LocalServer.deliverFromRemote(frame)
                }
            }
        }

        override fun onDescriptorWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            descriptor: BluetoothGattDescriptor,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            if (responseNeeded) {
                gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
            }
        }
    }

    /** Pairing token advertised over BLE: derived from the device secret, never the secret itself. */
    private fun linkToken(ctx: Context): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(("petros-ble:" + Prefs.deviceSecret(ctx)).toByteArray(Charsets.UTF_8))
        return digest.take(8).joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }
    }

    private fun appendChunk(device: BluetoothDevice, kind: String, value: ByteArray): ByteArray? {
        val key = device.address + ":" + kind
        synchronized(buffers) {
            val buffer = buffers.getOrPut(key) { ByteArrayOutputStream() }
            buffer.write(value)
            val bytes = buffer.toByteArray()
            if (bytes.size < 4) return null
            val length = ((bytes[0].toInt() and 0xFF) shl 24) or
                ((bytes[1].toInt() and 0xFF) shl 16) or
                ((bytes[2].toInt() and 0xFF) shl 8) or
                (bytes[3].toInt() and 0xFF)
            if (length < 0 || length > 200_000) {
                buffers.remove(key)
                return null
            }
            if (bytes.size < 4 + length) return null
            val payload = bytes.copyOfRange(4, 4 + length)
            val rest = bytes.copyOfRange(4 + length, bytes.size)
            if (rest.isEmpty()) {
                buffers.remove(key)
            } else {
                buffer.reset()
                buffer.write(rest)
            }
            return payload
        }
    }

    private fun handleRequest(device: BluetoothDevice, payload: ByteArray) {
        Thread {
            val response = try {
                val json = JSONObject(String(payload, Charsets.UTF_8))
                val id = json.optString("id")
                val method = json.optString("method", "GET").uppercase()
                val path = json.optString("path", "/api/state")
                val body = json.optString("body", "")
                if (!path.startsWith("/api/")) {
                    JSONObject().put("id", id).put("status", 404).put("body", JSONObject().put("ok", false).put("error", "unknown endpoint").toString())
                } else {
                    val (status, text) = localRequest(method, path, body)
                    JSONObject().put("id", id).put("status", status).put("body", text)
                }
            } catch (e: Exception) {
                JSONObject()
                    .put("id", "")
                    .put("status", 400)
                    .put("body", JSONObject().put("ok", false).put("error", e.message ?: "bad request").toString())
            }
            outbound.offer(Outbound(device, responseChar, response.toString().toByteArray(Charsets.UTF_8)))
        }.start()
    }

    private fun localRequest(method: String, path: String, body: String): Pair<Int, String> {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL("http://127.0.0.1:${LocalServer.PORT}$path").openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 5000
                readTimeout = 8000
                if (method == "POST" || method == "PUT") {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (method == "POST" || method == "PUT") {
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            Pair(status, stream?.bufferedReader()?.use { it.readText() } ?: "")
        } catch (e: Exception) {
            Pair(0, JSONObject().put("ok", false).put("error", e.message ?: "local server unreachable").toString())
        } finally {
            connection?.disconnect()
        }
    }

    /** Sends a captured audio frame (already E2E sealed when a key is shared) to the central. */
    fun sendAudio(frame: ByteArray) {
        val ch = audioOutChar ?: return
        if (!running || devices.isEmpty()) return
        // Keep only the newest few frames queued: live audio must not lag behind.
        while (outbound.size > 24) outbound.poll()
        outbound.offer(Outbound(null, ch, frame))
    }

    @SuppressLint("MissingPermission")
    private fun sendLoop() {
        while (running) {
            val item = try {
                outbound.take()
            } catch (_: InterruptedException) {
                break
            }
            val targets = if (item.device != null) listOf(item.device) else devices.toList()
            val characteristic = item.characteristic ?: continue
            val framed = ByteArray(4 + item.payload.size)
            framed[0] = ((item.payload.size shr 24) and 0xFF).toByte()
            framed[1] = ((item.payload.size shr 16) and 0xFF).toByte()
            framed[2] = ((item.payload.size shr 8) and 0xFF).toByte()
            framed[3] = (item.payload.size and 0xFF).toByte()
            System.arraycopy(item.payload, 0, framed, 4, item.payload.size)
            for (device in targets) {
                val mtu = mtuByDevice[device.address] ?: 23
                val chunkSize = maxOf(20, mtu - 3)
                var offset = 0
                while (offset < framed.size && running) {
                    val end = minOf(offset + chunkSize, framed.size)
                    val chunk = framed.copyOfRange(offset, end)
                    synchronized(this) {
                        runCatching {
                            @Suppress("DEPRECATION")
                            characteristic.value = chunk
                            @Suppress("DEPRECATION")
                            gattServer?.notifyCharacteristicChanged(device, characteristic, false)
                        }
                    }
                    runCatching { Thread.sleep(12) }
                    offset = end
                }
            }
        }
    }
}
