package app.petros.call

import java.io.ByteArrayOutputStream

/**
 * Pure helpers of the local HTTP/WebSocket server: they contain no Android
 * imports so the route table, the interface classification and the WebSocket
 * framing can be unit tested on a plain JVM.
 */
object LocalProtocol {
    /** Android's Bluetooth tethering interface is bnep0; every other LAN interface is WiFi. */
    fun classifyInterface(name: String): String {
        val lower = name.toLowerCase()
        return if (lower.startsWith("bnep") || lower.startsWith("bt-pan") || lower.startsWith("bt_pan")) {
            "bluetooth"
        } else {
            "wifi"
        }
    }

    fun isBluetoothUrl(url: String): Boolean {
        val host = url.substringAfter("://", "").substringBefore('/').substringBefore(':')
        return host.startsWith("192.168.44.")
    }

    /** Maps a request to the handler name, the same contract the local API test checks. */
    fun routeFor(method: String, path: String): String {
        val verb = method.uppercase()
        return when {
            path == "/api/audio/helper" -> "helperAudio"
            path == "/api/audio" -> "audio"
            path == "/api/events" -> "events"
            path == "/api/health" -> "health"
            path == "/api/state" -> "state"
            path == "/api/send" && verb == "POST" -> "send"
            path == "/api/call" && verb == "POST" -> "call"
            path == "/api/call/action" && verb == "POST" -> "callAction"
            path == "/api/adb/pair" && verb == "POST" -> "adbPair"
            path == "/api/e2e/key" && verb == "POST" -> "e2eKey"
            path == "/api/threads" && verb == "POST" -> "thread"
            path.startsWith("/api/threads/") && (verb == "POST" || verb == "DELETE") -> "threadId"
            path.startsWith("/api/calls/") && verb == "DELETE" -> "deleteCall"
            path == "/api/pair/logout" -> "logout"
            path.startsWith("/api/") -> "unknownApi"
            verb == "GET" || verb == "HEAD" -> "asset"
            else -> "methodNotAllowed"
        }
    }

    /** Encodes one unmasked server-to-client WebSocket frame (RFC 6455). */
    fun wsFrame(opcode: Int, payload: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(0x80 or opcode)
        when {
            payload.size < 126 -> out.write(payload.size)
            payload.size < 65536 -> {
                out.write(126)
                out.write((payload.size shr 8) and 0xFF)
                out.write(payload.size and 0xFF)
            }
            else -> {
                out.write(127)
                var len = payload.size.toLong()
                val bytes = ByteArray(8)
                for (i in 7 downTo 0) {
                    bytes[i] = (len and 0xFF).toByte()
                    len = len shr 8
                }
                out.write(bytes)
            }
        }
        out.write(payload)
        return out.toByteArray()
    }
}
