package app.petros.call

import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pure crypto helpers for end-to-end encryption: ECDH P-256 key agreement hashed
 * into an AES-256-GCM key, matching the web client (Web Crypto). No Android imports,
 * so the whole scheme is unit tested on the JVM.
 */
object E2eProtocol {
    private const val CURVE = "secp256r1"
    private val SPKI_PREFIX = byteArrayOf(
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x02, 0x01,
        0x06, 0x08, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    )
    private val b64enc = Base64.getUrlEncoder().withoutPadding()
    private val b64dec = Base64.getUrlDecoder()

    fun b64url(bytes: ByteArray): String = b64enc.encodeToString(bytes)
    fun fromB64url(value: String): ByteArray = b64dec.decode(value)

    fun generateKeyPair(): KeyPair {
        val generator = KeyPairGenerator.getInstance("EC")
        generator.initialize(ECGenParameterSpec(CURVE))
        return generator.generateKeyPair()
    }

    fun privateToBase64(key: PrivateKey): String = Base64.getEncoder().encodeToString(key.encoded)

    fun privateFromBase64(value: String): PrivateKey =
        KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(Base64.getDecoder().decode(value)))

    /** Raw uncompressed point (65 bytes) as base64url, the same form Web Crypto exports. */
    fun publicRaw(key: PublicKey): String {
        val encoded = key.encoded
        val raw = encoded.copyOfRange(encoded.size - 65, encoded.size)
        return b64url(raw)
    }

    fun publicFromRaw(raw: String): PublicKey {
        val point = fromB64url(raw)
        require(point.size == 65 && point[0] == 0x04.toByte()) { "not an uncompressed P-256 point" }
        val spki = ByteArray(SPKI_PREFIX.size + point.size)
        System.arraycopy(SPKI_PREFIX, 0, spki, 0, SPKI_PREFIX.size)
        System.arraycopy(point, 0, spki, SPKI_PREFIX.size, point.size)
        return KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki))
    }

    /** SHA-256 of the ECDH secret, used as the AES-256-GCM key on both the phone and the browser. */
    fun deriveKey(privateKey: PrivateKey, peerRaw: String): SecretKeySpec {
        val agreement = KeyAgreement.getInstance("ECDH")
        agreement.init(privateKey)
        agreement.doPhase(publicFromRaw(peerRaw), true)
        val secret = agreement.generateSecret()
        val digest = MessageDigest.getInstance("SHA-256").digest(secret)
        return SecretKeySpec(digest, "AES")
    }

    fun isSealed(value: String): Boolean =
        Regex("^e1\\.[A-Za-z0-9_-]{8,64}\\.[A-Za-z0-9_-]{8,8192}$").matches(value)

    fun sealText(key: SecretKeySpec, plain: String): String {
        val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return "e1." + b64url(iv) + "." + b64url(ct)
    }

    fun openText(key: SecretKeySpec, sealed: String): String? {
        return try {
            val parts = sealed.split(".")
            if (parts.size != 3 || parts[0] != "e1") return null
            val iv = fromB64url(parts[1])
            val ct = fromB64url(parts[2])
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    /** Seals one PCM frame as 0xE1 || 12-byte IV || AES-GCM ciphertext+tag. */
    fun sealFrame(key: SecretKeySpec, frame: ByteArray): ByteArray {
        val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(frame)
        val out = ByteArray(1 + 12 + ct.size)
        out[0] = 0xE1.toByte()
        System.arraycopy(iv, 0, out, 1, 12)
        System.arraycopy(ct, 0, out, 13, ct.size)
        return out
    }

    fun openFrame(key: SecretKeySpec, frame: ByteArray): ByteArray? {
        if (frame.size < 30 || frame[0] != 0xE1.toByte()) return null
        return try {
            val iv = frame.copyOfRange(1, 13)
            val ct = frame.copyOfRange(13, frame.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            cipher.doFinal(ct)
        } catch (_: Exception) {
            null
        }
    }

    /** Short readable fingerprint of both public keys; the browser shows the same text. */
    fun fingerprint(a: String, b: String): String {
        val ordered = listOf(a, b).sorted().joinToString(":")
        val digest = MessageDigest.getInstance("SHA-256").digest(ordered.toByteArray(Charsets.UTF_8))
        val hex = digest.take(8)
            .joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }
            .uppercase()
        return hex.chunked(4).joinToString(" ")
    }
}
