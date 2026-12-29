package app.petros.call

import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.net.URI
import java.security.SecureRandom
import java.util.Base64
import javax.net.ssl.SSLSocketFactory

/** Tiny RFC 6455 WebSocket client for the live call audio relay (binary frames). */
class MiniWs(
    private val url: String,
    private val onOpen: () -> Unit,
    private val onBinary: (ByteArray) -> Unit,
    private val onClosed: () -> Unit,
) {
    @Volatile private var running = false
    @Volatile private var connected = false
    private var socket: Socket? = null
    private var output: OutputStream? = null
    private val writeLock = Any()

    fun connect() {
        if (running) return
        running = true
        Thread({
            var opened = false
            try {
                val uri = URI(url)
                val secure = uri.scheme.equals("wss", true) || uri.scheme.equals("https", true)
                val port = if (uri.port > 0) uri.port else if (secure) 443 else 80
                val host = uri.host
                val sock = if (secure) {
                    SSLSocketFactory.getDefault().createSocket() as Socket
                } else {
                    Socket()
                }
                sock.connect(java.net.InetSocketAddress(host, port), 8000)
                sock.tcpNoDelay = true
                sock.soTimeout = 15000
                socket = sock
                val out = sock.getOutputStream()
                output = out
                val nonce = ByteArray(16).also { SecureRandom().nextBytes(it) }
                val key = Base64.getEncoder().encodeToString(nonce)
                val path = (uri.rawPath ?: "/") + (uri.rawQuery?.let { "?$it" } ?: "")
                val request = "GET $path HTTP/1.1\r\n" +
                    "Host: $host\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: $key\r\n" +
                    "Sec-WebSocket-Version: 13\r\n\r\n"
                out.write(request.toByteArray(Charsets.UTF_8))
                out.flush()
                val input = BufferedInputStream(sock.getInputStream())
                val header = readHeader(input)
                if (!header.startsWith("HTTP/1.1 101")) throw IllegalStateException("handshake: $header")
                sock.soTimeout = 0
                opened = true
                connected = true
                runCatching { onOpen() }
                readLoop(input)
            } catch (_: Exception) {
                // closed or failed; onClosed reports it below
            } finally {
                running = false
                val wasConnected = connected
                connected = false
                runCatching { socket?.close() }
                socket = null
                output = null
                if (opened || wasConnected) runCatching { onClosed() }
            }
        }, "petros-ws").start()
    }

    fun isOpen(): Boolean = running && connected && output != null

    /** True while the connection thread is still alive (connecting or reading). */
    fun isRunning(): Boolean = running

    fun sendBinary(data: ByteArray, length: Int = data.size) {
        sendFrame(0x2, data, length)
    }

    fun sendText(text: String) {
        val bytes = text.toByteArray(Charsets.UTF_8)
        sendFrame(0x1, bytes, bytes.size)
    }

    /** Keepalive ping; the relay answers with a pong. */
    fun ping() {
        sendFrame(0x9, ByteArray(0), 0)
    }

    fun close() {
        if (!running && socket == null) return
        running = false
        runCatching { sendFrame(0x8, ByteArray(0), 0) }
        runCatching { socket?.close() }
    }

    private fun sendFrame(opcode: Int, data: ByteArray, length: Int) {
        val out = output ?: return
        synchronized(writeLock) {
            try {
                val mask = ByteArray(4).also { SecureRandom().nextBytes(it) }
                val header: ByteArray
                if (length < 126) {
                    header = byteArrayOf((0x80 or opcode).toByte(), (0x80 or length).toByte())
                } else if (length < 65536) {
                    header = byteArrayOf(
                        (0x80 or opcode).toByte(),
                        (0x80 or 126).toByte(),
                        ((length shr 8) and 0xFF).toByte(),
                        (length and 0xFF).toByte(),
                    )
                } else {
                    header = ByteArray(10)
                    header[0] = (0x80 or opcode).toByte()
                    header[1] = (0x80 or 127).toByte()
                    val len = length.toLong()
                    for (i in 0 until 8) header[2 + i] = ((len shr (56 - 8 * i)) and 0xFF).toByte()
                }
                out.write(header)
                out.write(mask)
                val masked = ByteArray(length)
                for (i in 0 until length) masked[i] = (data[i].toInt() xor mask[i % 4].toInt()).toByte()
                out.write(masked)
                out.flush()
            } catch (_: Exception) {
                runCatching { socket?.close() }
            }
        }
    }

    private fun readHeader(input: InputStream): String {
        val buffer = StringBuilder()
        var last4 = 0
        while (true) {
            val b = input.read()
            if (b < 0) break
            buffer.append(b.toChar())
            last4 = (last4 shl 8) or b
            if (last4 == 0x0D0A0D0A) break
            if (buffer.length > 8192) break
        }
        return buffer.toString()
    }

    private fun readLoop(input: InputStream) {
        while (running) {
            val b0 = input.read()
            if (b0 < 0) break
            val b1 = input.read()
            if (b1 < 0) break
            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var length = (b1 and 0x7F).toLong()
            if (length == 126L) {
                length = ((input.read() shl 8) or input.read()).toLong()
            } else if (length == 127L) {
                var value = 0L
                for (i in 0 until 8) value = (value shl 8) or input.read().toLong()
                length = value
            }
            if (length < 0 || length > 1_000_000L) break
            val mask = if (masked) ByteArray(4).also { input.read(it) } else null
            val payload = ByteArray(length.toInt())
            var read = 0
            while (read < payload.size) {
                val n = input.read(payload, read, payload.size - read)
                if (n < 0) return
                read += n
            }
            if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            when (opcode) {
                0x2 -> runCatching { onBinary(payload) }
                0x8 -> {
                    running = false
                    runCatching { socket?.close() }
                    return
                }
                0x9 -> sendFrame(0xA, payload, payload.size)
                else -> { /* ignore text/pong */ }
            }
        }
    }
}
