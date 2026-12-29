package app.petros.call

import android.content.Context
import android.os.Build
import android.sun.security.x509.AlgorithmId
import android.sun.security.x509.CertificateAlgorithmId
import android.sun.security.x509.CertificateExtensions
import android.sun.security.x509.CertificateIssuerName
import android.sun.security.x509.CertificateSerialNumber
import android.sun.security.x509.CertificateSubjectName
import android.sun.security.x509.CertificateValidity
import android.sun.security.x509.CertificateVersion
import android.sun.security.x509.CertificateX509Key
import android.sun.security.x509.KeyIdentifier
import android.sun.security.x509.PrivateKeyUsageExtension
import android.sun.security.x509.SubjectKeyIdentifierExtension
import android.sun.security.x509.X500Name
import android.sun.security.x509.X509CertImpl
import android.sun.security.x509.X509CertInfo
import io.github.muntashirakon.adb.AbsAdbConnectionManager
import io.github.muntashirakon.adb.AdbStream
import io.github.muntashirakon.adb.android.AdbMdns
import java.io.ByteArrayInputStream
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.cert.Certificate
import java.security.cert.CertificateFactory
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Date
import java.util.Random
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * In-app ADB client for the phone's own Wireless debugging: it pairs with the
 * phone's adbd using the 6-digit code shown under "Pair device with pairing code"
 * and opens shell streams to it. Pairing and connecting can use the address and
 * port shown on Android's wireless debugging screens directly (the most reliable),
 * with mDNS auto-discovery as a convenience. Replaces any helper app (Shizuku) or
 * computer: the call-audio helper is launched through this very connection.
 */
object AdbClient {
    @Volatile private var instance: Manager? = null

    fun supported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

    private fun manager(ctx: Context): Manager {
        val app = ctx.applicationContext
        val existing = instance
        if (existing != null) return existing
        synchronized(this) {
            val again = instance
            if (again != null) return again
            val created = Manager(app)
            instance = created
            return created
        }
    }

    /** This phone's WiFi IPv4 address, the one Android shows in the wireless debugging dialogs. */
    fun localWifiHost(): String? {
        return try {
            var fallback: String? = null
            for (iface in NetworkInterface.getNetworkInterfaces() ?: return null) {
                if (!iface.isUp || iface.isLoopback) continue
                val name = iface.name.lowercase()
                for (addr in iface.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        val host = addr.hostAddress ?: continue
                        if (name.startsWith("wlan") || name.startsWith("wifi") || name.startsWith("ap")) return host
                        if (fallback == null) fallback = host
                    }
                }
            }
            fallback
        } catch (_: Exception) {
            null
        }
    }

    fun isConnected(ctx: Context): Boolean = runCatching { manager(ctx).isConnected }.getOrDefault(false)

    /** Pairs with adbd at the given address/port using the 6-digit code. */
    fun pair(ctx: Context, host: String, port: Int, pairingCode: String): Boolean {
        val code = pairingCode.trim()
        if (!Regex("^\\d{6}$").matches(code)) throw IllegalArgumentException("Enter the 6-digit pairing code")
        if (port !in 1..65535) throw IllegalArgumentException("Enter the pairing port shown on the phone")
        val ok = manager(ctx).pair(host, port, code)
        if (ok) Prefs.setAdbPaired(ctx, true)
        return ok
    }

    /** Connects to the wireless debugging (TLS) service at the given address/port. */
    fun connect(ctx: Context, host: String, port: Int): Boolean {
        val mgr = manager(ctx)
        if (mgr.isConnected) return true
        if (port !in 1..65535) return false
        return mgr.connect(host, port)
    }

    fun connectAuto(ctx: Context, timeoutMs: Long = 8000): Boolean {
        val mgr = manager(ctx)
        if (mgr.isConnected) return true
        return mgr.connectTls(ctx.applicationContext, timeoutMs)
    }

    /** Finds the service adbd advertises over mDNS; returns (host, port) or null. */
    fun discover(ctx: Context, serviceType: String, timeoutMs: Long): Pair<String, Int>? {
        val portRef = AtomicInteger(-1)
        val hostRef = AtomicReference<String?>(null)
        val latch = CountDownLatch(1)
        val mdns = AdbMdns(ctx.applicationContext, serviceType) { host, port ->
            if (host != null && port > 0) {
                hostRef.set(host.hostAddress)
                portRef.set(port)
                latch.countDown()
            }
        }
        mdns.start()
        return try {
            if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) {
                null
            } else {
                hostRef.get()?.let { host -> portRef.get().takeIf { it > 0 }?.let { host to it } }
            }
        } finally {
            mdns.stop()
        }
    }

    fun discoveryServicePairing(): String = AdbMdns.SERVICE_TYPE_TLS_PAIRING

    fun discoveryServiceConnect(): String = AdbMdns.SERVICE_TYPE_TLS_CONNECT

    fun openShell(ctx: Context, command: String): AdbStream {
        val mgr = manager(ctx)
        if (!mgr.isConnected) throw IllegalStateException("Wireless debugging is not reachable")
        val stream = mgr.openStream("shell:")
        val bytes = (command + "\n").toByteArray(Charsets.UTF_8)
        stream.write(bytes, 0, bytes.size)
        stream.flush()
        return stream
    }

    fun disconnect(ctx: Context) {
        runCatching { instance?.disconnect() }
    }

    private class Manager(context: Context) : AbsAdbConnectionManager() {
        private val app = context.applicationContext
        private val keyFile = File(app.filesDir, "adb.key")
        private val certFile = File(app.filesDir, "adb.cert")
        private val privateKey: PrivateKey
        private val certificate: Certificate

        init {
            setApi(Build.VERSION.SDK_INT)
            setTimeout(7, TimeUnit.SECONDS)
            val loaded = load()
            if (loaded != null) {
                privateKey = loaded.first
                certificate = loaded.second
            } else {
                val created = generate()
                privateKey = created.first
                certificate = created.second
                runCatching { keyFile.writeBytes(privateKey.encoded) }
                runCatching { certFile.writeBytes(certificate.encoded) }
            }
        }

        override fun getPrivateKey(): PrivateKey = privateKey

        override fun getCertificate(): Certificate = certificate

        override fun getDeviceName(): String = "PetrosCall"

        private fun load(): Pair<PrivateKey, Certificate>? {
            if (!keyFile.exists() || !certFile.exists()) return null
            return try {
                val key = KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(keyFile.readBytes()))
                val cert = CertificateFactory.getInstance("X.509")
                    .generateCertificate(ByteArrayInputStream(certFile.readBytes()))
                key to cert
            } catch (_: Exception) {
                null
            }
        }

        private fun generate(): Pair<PrivateKey, Certificate> {
            val generator = KeyPairGenerator.getInstance("RSA")
            generator.initialize(2048, SecureRandom.getInstance("SHA1PRNG"))
            val keyPair = generator.generateKeyPair()
            val publicKey = keyPair.public
            val subject = "CN=Petros Call"
            val algorithmName = "SHA512withRSA"
            val notBefore = Date()
            val notAfter = Date(System.currentTimeMillis() + 10L * 365 * 24 * 3600 * 1000)
            val extensions = CertificateExtensions()
            extensions.set(
                "SubjectKeyIdentifier",
                SubjectKeyIdentifierExtension(KeyIdentifier(publicKey).identifier),
            )
            val name = X500Name(subject)
            extensions.set("PrivateKeyUsage", PrivateKeyUsageExtension(notBefore, notAfter))
            val info = X509CertInfo()
            info.set("version", CertificateVersion(2))
            info.set("serialNumber", CertificateSerialNumber(Random().nextInt() and Int.MAX_VALUE))
            info.set("algorithmID", CertificateAlgorithmId(AlgorithmId.get(algorithmName)))
            info.set("subject", CertificateSubjectName(name))
            info.set("key", CertificateX509Key(publicKey))
            info.set("validity", CertificateValidity(notBefore, notAfter))
            info.set("issuer", CertificateIssuerName(name))
            info.set("extensions", extensions)
            val cert = X509CertImpl(info)
            cert.sign(keyPair.private, algorithmName)
            return keyPair.private to cert
        }
    }
}
