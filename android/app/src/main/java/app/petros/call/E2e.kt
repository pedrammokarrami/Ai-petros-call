package app.petros.call

import android.content.Context
import javax.crypto.spec.SecretKeySpec

/** Stores this phone's E2E identity and the paired client's key, and seals data with them. */
object E2e {
    @Volatile private var cachedPeer: String = ""
    @Volatile private var cachedKey: SecretKeySpec? = null

    private fun ensure(ctx: Context) {
        if (Prefs.e2ePublic(ctx).isNotEmpty() && Prefs.e2ePrivate(ctx).isNotEmpty()) return
        val pair = E2eProtocol.generateKeyPair()
        Prefs.setE2eIdentity(ctx, E2eProtocol.privateToBase64(pair.private), E2eProtocol.publicRaw(pair.public))
        cachedKey = null
    }

    fun publicKey(ctx: Context): String {
        ensure(ctx)
        return Prefs.e2ePublic(ctx)
    }

    fun setPeer(ctx: Context, peerKey: String) {
        if (peerKey.isEmpty()) return
        if (Prefs.e2ePeer(ctx) == peerKey) return
        Prefs.setE2ePeer(ctx, peerKey)
        cachedKey = null
        cachedPeer = ""
    }

    fun peerKey(ctx: Context): String = Prefs.e2ePeer(ctx)

    /** The derived AES key bytes, handed to the shell-user audio helper so it seals audio too. */
    fun sharedKeyBytes(ctx: Context): ByteArray? = key(ctx)?.encoded

    fun hasPeer(ctx: Context): Boolean = Prefs.e2ePeer(ctx).isNotEmpty()

    private fun key(ctx: Context): SecretKeySpec? {
        val peer = Prefs.e2ePeer(ctx)
        if (peer.isEmpty()) return null
        val cached = cachedKey
        if (cached != null && cachedPeer == peer) return cached
        return try {
            ensure(ctx)
            val privateKey = E2eProtocol.privateFromBase64(Prefs.e2ePrivate(ctx))
            val derived = E2eProtocol.deriveKey(privateKey, peer)
            cachedPeer = peer
            cachedKey = derived
            derived
        } catch (_: Exception) {
            null
        }
    }

    fun sealText(ctx: Context, plain: String): String? {
        val k = key(ctx) ?: return null
        return try {
            E2eProtocol.sealText(k, plain)
        } catch (_: Exception) {
            null
        }
    }

    fun openText(ctx: Context, sealed: String): String? {
        if (!E2eProtocol.isSealed(sealed)) return null
        val k = key(ctx) ?: return null
        return E2eProtocol.openText(k, sealed)
    }

    /** Returns the sealed frame when a key is shared, or the plain PCM when it is not. */
    fun sealFrame(ctx: Context, pcm: ByteArray): ByteArray {
        val k = key(ctx) ?: return pcm
        return try {
            E2eProtocol.sealFrame(k, pcm)
        } catch (_: Exception) {
            pcm
        }
    }

    /** Opens a sealed frame; an unsealed frame is returned unchanged. Null drops unreadable audio. */
    fun openFrame(ctx: Context, frame: ByteArray): ByteArray? {
        if (frame.isEmpty() || frame[0] != 0xE1.toByte()) return frame
        val k = key(ctx) ?: return null
        return E2eProtocol.openFrame(k, frame)
    }

    fun fingerprint(ctx: Context): String {
        val peer = Prefs.e2ePeer(ctx)
        if (peer.isEmpty()) return ""
        return E2eProtocol.fingerprint(publicKey(ctx), peer)
    }
}
