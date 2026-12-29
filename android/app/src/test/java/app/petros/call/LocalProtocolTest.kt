package app.petros.call

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class LocalProtocolTest {
    @Test
    fun routesTheLocalApiEndpoints() {
        assertEquals("health", LocalProtocol.routeFor("GET", "/api/health"))
        assertEquals("state", LocalProtocol.routeFor("GET", "/api/state"))
        assertEquals("audio", LocalProtocol.routeFor("GET", "/api/audio"))
        assertEquals("events", LocalProtocol.routeFor("GET", "/api/events"))
        assertEquals("send", LocalProtocol.routeFor("POST", "/api/send"))
        assertEquals("call", LocalProtocol.routeFor("POST", "/api/call"))
        assertEquals("callAction", LocalProtocol.routeFor("POST", "/api/call/action"))
        assertEquals("adbPair", LocalProtocol.routeFor("POST", "/api/adb/pair"))
        assertEquals("e2eKey", LocalProtocol.routeFor("POST", "/api/e2e/key"))
        assertEquals("thread", LocalProtocol.routeFor("POST", "/api/threads"))
        assertEquals("threadId", LocalProtocol.routeFor("DELETE", "/api/threads/local-123"))
        assertEquals("deleteCall", LocalProtocol.routeFor("DELETE", "/api/calls/abc"))
        assertEquals("logout", LocalProtocol.routeFor("POST", "/api/pair/logout"))
        assertEquals("unknownApi", LocalProtocol.routeFor("GET", "/api/nope"))
        assertEquals("asset", LocalProtocol.routeFor("GET", "/index.html"))
        assertEquals("asset", LocalProtocol.routeFor("HEAD", "/manifest.webmanifest"))
        assertEquals("methodNotAllowed", LocalProtocol.routeFor("POST", "/index.html"))
    }

    @Test
    fun classifiesWirelessAndBluetoothTetheringInterfaces() {
        assertEquals("bluetooth", LocalProtocol.classifyInterface("bnep0"))
        assertEquals("bluetooth", LocalProtocol.classifyInterface("bt-pan"))
        assertEquals("wifi", LocalProtocol.classifyInterface("wlan0"))
        assertEquals("wifi", LocalProtocol.classifyInterface("eth0"))
        assertEquals(true, LocalProtocol.isBluetoothUrl("http://192.168.44.1:8090"))
        assertEquals(false, LocalProtocol.isBluetoothUrl("http://192.168.1.20:8090"))
    }

    @Test
    fun encodesWebSocketFramesForEveryPayloadSize() {
        val small = LocalProtocol.wsFrame(0x2, byteArrayOf(1, 2, 3))
        assertArrayEquals(byteArrayOf(0x82.toByte(), 3, 1, 2, 3), small)

        val medium = LocalProtocol.wsFrame(0x1, ByteArray(200) { 7 })
        assertEquals(0x81.toByte(), medium[0])
        assertEquals(126.toByte(), medium[1])
        assertEquals(200, ((medium[2].toInt() and 0xFF) shl 8) or (medium[3].toInt() and 0xFF))
        assertEquals(4 + 200, medium.size)

        val large = LocalProtocol.wsFrame(0x2, ByteArray(70_000))
        assertEquals(127.toByte(), large[1])
        assertEquals(10 + 70_000, large.size)
    }
}
