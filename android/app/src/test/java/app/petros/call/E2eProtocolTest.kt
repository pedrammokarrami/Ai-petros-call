package app.petros.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class E2eProtocolTest {
    @Test
    fun bothSidesDeriveTheSameKeyAndOpenSealedText() {
        val phone = E2eProtocol.generateKeyPair()
        val web = E2eProtocol.generateKeyPair()
        val phonePub = E2eProtocol.publicRaw(phone.public)
        val webPub = E2eProtocol.publicRaw(web.public)
        assertEquals(87, phonePub.length)

        val phoneKey = E2eProtocol.deriveKey(phone.private, webPub)
        val webKey = E2eProtocol.deriveKey(web.private, phonePub)
        assertEquals(phoneKey.encoded.toList(), webKey.encoded.toList())

        val sealed = E2eProtocol.sealText(phoneKey, "سلام از گوشی")
        assertTrue(E2eProtocol.isSealed(sealed))
        assertEquals("سلام از گوشی", E2eProtocol.openText(webKey, sealed))
        assertNull(E2eProtocol.openText(webKey, sealed.dropLast(2) + "AA"))
    }

    @Test
    fun aWrongKeyIsRejected() {
        val phone = E2eProtocol.generateKeyPair()
        val web = E2eProtocol.generateKeyPair()
        val stranger = E2eProtocol.generateKeyPair()
        val phoneKey = E2eProtocol.deriveKey(phone.private, E2eProtocol.publicRaw(web.public))
        val wrongKey = E2eProtocol.deriveKey(stranger.private, E2eProtocol.publicRaw(web.public))
        val sealed = E2eProtocol.sealText(phoneKey, "secret")
        assertNull(E2eProtocol.openText(wrongKey, sealed))
        assertNull(E2eProtocol.openText(phoneKey, "not sealed"))
        assertNull(E2eProtocol.openText(phoneKey, "e1.AAAA.BBBB"))
    }

    @Test
    fun audioFramesRoundTripAndTamperingIsRejected() {
        val phone = E2eProtocol.generateKeyPair()
        val web = E2eProtocol.generateKeyPair()
        val phoneKey = E2eProtocol.deriveKey(phone.private, E2eProtocol.publicRaw(web.public))
        val webKey = E2eProtocol.deriveKey(web.private, E2eProtocol.publicRaw(phone.public))
        val pcm = byteArrayOf(0, 1, 2, 3, 120, -1)
        val frame = E2eProtocol.sealFrame(phoneKey, pcm)
        assertEquals(0xE1.toByte(), frame[0])
        assertTrue(E2eProtocol.openFrame(webKey, frame)!!.contentEquals(pcm))

        val tampered = frame.copyOf()
        tampered[tampered.size - 1] = (tampered[tampered.size - 1].toInt() xor 0x55).toByte()
        assertNull(E2eProtocol.openFrame(webKey, tampered))
    }

    @Test
    fun fingerprintsMatchOnBothSidesAndIgnoreKeyOrder() {
        val phone = E2eProtocol.generateKeyPair()
        val web = E2eProtocol.generateKeyPair()
        val a = E2eProtocol.fingerprint(E2eProtocol.publicRaw(phone.public), E2eProtocol.publicRaw(web.public))
        val b = E2eProtocol.fingerprint(E2eProtocol.publicRaw(web.public), E2eProtocol.publicRaw(phone.public))
        assertEquals(a, b)
        assertTrue(Regex("[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}").matches(a))
    }

    @Test
    fun privateKeysRoundTripThroughStorageEncoding() {
        val pair = E2eProtocol.generateKeyPair()
        val restored = E2eProtocol.privateFromBase64(E2eProtocol.privateToBase64(pair.private))
        assertNotNull(restored)
        assertTrue(restored.encoded.contentEquals(pair.private.encoded))
    }
}
