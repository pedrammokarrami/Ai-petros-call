package app.petros.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private val Bg = Color(0xFF06070A)
private val Card = Color(0xFF14161D)
private val Accent = Color(0xFF0A84FF)
private val Good = Color(0xFF34C759)
private val Bad = Color(0xFFFF3B30)
private val Muted = Color(0xFFAEAEB2)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(primary = Accent, background = Bg, surface = Card)) {
                Surface(modifier = Modifier.fillMaxSize(), color = Bg) {
                    PetrosCallScreen()
                }
            }
        }
    }
}

private fun granted(ctx: Context, permission: String): Boolean =
    ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

@Composable
private fun PetrosCallScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var revision by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        var tick = 0
        while (true) {
            delay(1000)
            revision++
            tick++
            if (tick % 2 == 0 && Prefs.helperEnabled(ctx)) {
                withContext(Dispatchers.IO) { runCatching { Helper.ensure(ctx.applicationContext) } }
            }
        }
    }

    var serverUrl by remember { mutableStateOf(Prefs.serverUrl(ctx)) }
    var message by remember { mutableStateOf("") }
    var audioMessage by remember { mutableStateOf("") }
    var testNumber by remember { mutableStateOf("") }
    var pairingCode by remember { mutableStateOf("") }
    var pairingPort by remember { mutableStateOf("") }
    var pairingHost by remember {
        mutableStateOf(Prefs.adbHost(ctx).ifEmpty { AdbClient.localWifiHost() ?: "" })
    }
    var debugPort by remember {
        mutableStateOf(Prefs.adbPort(ctx).takeIf { it > 0 }?.toString() ?: "")
    }
    var pairingMessage by remember { mutableStateOf("") }
    var testing by remember { mutableStateOf(false) }

    val listening = remember(revision) { Prefs.isListening(ctx) }
    val registered = remember(revision) { Prefs.registered(ctx) }
    val events = remember(revision) { Prefs.events(ctx) }
    val pendingCount = events.count { it.status == "pending" }
    val lastResult = remember(revision) { Prefs.lastResult(ctx) }
    val pairCode = remember(revision) { Pairing.codeFor(Prefs.deviceSecret(ctx)) }
    val secondsLeft = remember(revision) { Pairing.secondsLeft() }

    val registerDevice: (Boolean) -> Unit = { refresh ->
        if (!(testing && refresh)) {
            testing = refresh
            scope.launch {
                val ok = withContext(Dispatchers.IO) { Uploader.register(ctx.applicationContext) }
                Prefs.setRegistered(ctx, ok)
                if (ok) Prefs.setHardwareSent(ctx, true)
                var synced = false
                if (ok) {
                    synced = withContext(Dispatchers.IO) {
                        HistorySync.needsSync(ctx.applicationContext) && HistorySync.sync(ctx.applicationContext)
                    }
                }
                testing = false
                message = when {
                    !ok -> "Could not register — check the server address"
                    synced -> "Phone registered and history sent to the server"
                    else -> "This phone is registered with the server"
                }
                revision++
            }
        }
    }

    LaunchedEffect(serverUrl) {
        if (serverUrl.isNotBlank()) {
            registerDevice(false)
        }
    }

    val smsGranted = remember(revision) { granted(ctx, Manifest.permission.RECEIVE_SMS) }
    val sendSmsGranted = remember(revision) { granted(ctx, Manifest.permission.SEND_SMS) }
    val phoneGranted = remember(revision) { granted(ctx, Manifest.permission.READ_PHONE_STATE) }
    val callPhoneGranted = remember(revision) { granted(ctx, Manifest.permission.CALL_PHONE) }
    val answerCallsGranted = remember(revision) { granted(ctx, Manifest.permission.ANSWER_PHONE_CALLS) }
    val callLogGranted = remember(revision) { granted(ctx, Manifest.permission.READ_CALL_LOG) }
    val contactsGranted = remember(revision) { granted(ctx, Manifest.permission.READ_CONTACTS) }
    val micGranted = remember(revision) { granted(ctx, Manifest.permission.RECORD_AUDIO) }
    val bluetoothGranted = remember(revision) {
        Build.VERSION.SDK_INT < 31 || granted(ctx, Manifest.permission.BLUETOOTH_CONNECT)
    }
    val notificationsGranted = remember(revision) {
        Build.VERSION.SDK_INT < 33 || granted(ctx, Manifest.permission.POST_NOTIFICATIONS)
    }
    val permissionsOk = smsGranted && phoneGranted

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { revision++ }

    val notificationPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            QuickPair.showPrompt(ctx.applicationContext)
            if (!Helper.openWirelessDebugging(ctx)) {
                pairingMessage = "Open Settings → Developer options → Wireless debugging, then reply to the Petros Call notification with the code."
            } else {
                pairingMessage = "Reply with the 6-digit code right on the Petros Call notification — no need to leave Settings."
            }
        } else {
            pairingMessage = "Allow notifications for Quick connect, or use the manual fields below."
        }
        revision++
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Header(listening)

        Section(title = "Server") {
            OutlinedTextField(
                value = serverUrl,
                onValueChange = { serverUrl = it },
                label = { Text("Server address") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = {
                        Prefs.setServerUrl(ctx, serverUrl)
                        message = "Settings saved"
                        revision++
                        registerDevice(true)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Accent),
                ) { Text("Save") }
                OutlinedButton(
                    onClick = {
                        Prefs.setServerUrl(ctx, serverUrl)
                        testing = true
                        message = "Testing…"
                        scope.launch {
                            val result = withContext(Dispatchers.IO) { Uploader.checkHealth(serverUrl) }
                            testing = false
                            message = if (result.startsWith("OK")) "Server reachable · $result" else result
                        }
                    },
                    enabled = !testing,
                ) { Text(if (testing) "Testing…" else "Test connection") }
            }
            if (message.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(message, color = Muted, fontSize = 12.5.sp)
            }
        }

        Section(title = "Pair with the web app") {
            Text(
                "Type this code in the web app to link it with this phone.",
                color = Muted,
                fontSize = 12.5.sp,
            )
            Spacer(Modifier.height(10.dp))
            Text(
                "${pairCode.take(3)} ${pairCode.takeLast(3)}",
                color = Color.White,
                fontSize = 44.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 6.sp,
                modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "New code in ${secondsLeft}s · " + if (registered) "phone registered" else "not registered yet",
                color = if (registered) Good else Muted,
                fontSize = 12.5.sp,
                modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.Center,
            )
            val qrText = remember(pairCode) {
                JSONObject()
                    .put("t", "petros-pair")
                    .put("v", 1)
                    .put("deviceId", Prefs.deviceId(ctx))
                    .put("code", pairCode)
                    .put("key", E2e.publicKey(ctx))
                    .put("name", Prefs.deviceName(ctx))
                    .toString()
            }
            val qrBitmap = remember(qrText) { PairQr.bitmap(qrText) }
            if (qrBitmap != null) {
                Spacer(Modifier.height(10.dp))
                Image(
                    bitmap = qrBitmap.asImageBitmap(),
                    contentDescription = "Pairing QR code",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(200.dp),
                )
                Text(
                    "Scan this QR code with the web app to pair and exchange encryption keys.",
                    color = Muted,
                    fontSize = 11.5.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            val fingerprint = remember(revision) { E2e.fingerprint(ctx) }
            Spacer(Modifier.height(6.dp))
            Text(
                if (fingerprint.isNotEmpty()) "Encryption key: $fingerprint" else "Encryption key: pair the web app to exchange keys",
                color = if (fingerprint.isNotEmpty()) Good else Muted,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            if (fingerprint.isNotEmpty()) {
                Text(
                    "Compare this with the fingerprint in the web app's pairing sheet.",
                    color = Muted,
                    fontSize = 11.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(onClick = { registerDevice(true) }, enabled = !testing) {
                    Text(if (registered) "Register again" else "Register")
                }
                OutlinedButton(onClick = {
                    message = "Sending SMS and call history…"
                    scope.launch {
                        val ok = withContext(Dispatchers.IO) {
                            HistorySync.sync(ctx.applicationContext)
                        }
                        message = if (ok) "History sent to the server" else "History sync failed — will retry"
                        revision++
                    }
                }) { Text("Sync history") }
            }
        }

        Section(title = "Permissions") {
            PermissionRow("Receive SMS", smsGranted)
            PermissionRow("Send SMS (from web)", sendSmsGranted)
            PermissionRow("Phone state (calls)", phoneGranted)
            PermissionRow("Make calls (from web)", callPhoneGranted)
            PermissionRow("Answer / end calls (from web)", answerCallsGranted)
            PermissionRow("Call log (caller number)", callLogGranted)
            PermissionRow("Contacts (sync to web)", contactsGranted)
            PermissionRow("Microphone (live call audio)", micGranted)
            PermissionRow("Bluetooth headset", bluetoothGranted)
            PermissionRow("Notifications", notificationsGranted)
            Spacer(Modifier.height(10.dp))
            Button(
                onClick = {
                    val wanted = mutableListOf(
                        Manifest.permission.RECEIVE_SMS,
                        Manifest.permission.SEND_SMS,
                        Manifest.permission.READ_SMS,
                        Manifest.permission.READ_PHONE_STATE,
                        Manifest.permission.CALL_PHONE,
                        Manifest.permission.ANSWER_PHONE_CALLS,
                        Manifest.permission.READ_CALL_LOG,
                        Manifest.permission.READ_CONTACTS,
                        Manifest.permission.RECORD_AUDIO,
                        Manifest.permission.POST_NOTIFICATIONS,
                    )
                    if (android.os.Build.VERSION.SDK_INT >= 31) {
                        wanted.add(Manifest.permission.BLUETOOTH_CONNECT)
                        wanted.add(Manifest.permission.BLUETOOTH_ADVERTISE)
                        wanted.add(Manifest.permission.BLUETOOTH_SCAN)
                    }
                    permissionLauncher.launch(wanted.toTypedArray())
                },
                colors = ButtonDefaults.buttonColors(containerColor = Accent),
            ) { Text("Grant permissions") }
        }

        Section(title = "Local WiFi / Bluetooth address") {
            val localUrls = LocalServer.localUrls()
            if (localUrls.isEmpty()) {
                Text(
                    "Connect this phone to WiFi to serve the web app locally.",
                    color = Muted,
                    fontSize = 12.5.sp,
                )
            } else {
                Text(
                    "Open one of these on the other phone (same WiFi or Bluetooth tethering); no internet needed.",
                    color = Muted,
                    fontSize = 12.5.sp,
                )
                Spacer(Modifier.height(8.dp))
                localUrls.forEach { url ->
                    Text(url, color = Accent, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        Section(title = "SIM cards") {
            val sims = remember(revision) { Sims.list(ctx) }
            if (sims.isEmpty()) {
                Text(
                    "No SIM cards detected. Grant Phone state permission so the web app can pick a line.",
                    color = Muted,
                    fontSize = 12.5.sp,
                )
            } else {
                Text(
                    "The web app can pick which line sends each text and call.",
                    color = Muted,
                    fontSize = 12.5.sp,
                )
                Spacer(Modifier.height(8.dp))
                sims.forEach { sim ->
                    Text(
                        "SIM ${sim.slot + 1}" +
                            (if (sim.name.isNotEmpty()) " · ${sim.name}" else "") +
                            (if (sim.number.isNotEmpty()) " · ${sim.number}" else ""),
                        color = Color.White,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        Section(title = "Bluetooth LE direct link") {
            val bleEnabled = remember(revision) { Prefs.bleEnabled(ctx) }
            val bleRunning = remember(revision) { BleLink.isRunning() }
            val bleStatus = remember(revision) { BleLink.statusText() }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Advertise for the iPhone app", fontWeight = FontWeight.SemiBold)
                    Text(
                        bleStatus,
                        color = if (bleRunning) Good else Muted,
                        fontSize = 12.5.sp,
                    )
                }
                Switch(
                    checked = bleEnabled,
                    onCheckedChange = { checked ->
                        Prefs.setBleEnabled(ctx, checked)
                        if (checked) BleLink.start(ctx) else BleLink.stop()
                        revision++
                    },
                )
            }
            Text(
                "When both phones are near each other, the iPhone app finds this phone over Bluetooth LE and sends texts, call events and encrypted call audio directly, without WiFi or tethering. The cloud relay is used only when the phones are apart.",
                color = Muted,
                fontSize = 12.sp,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                "Pairing token: " + Prefs.deviceId(ctx) + " · " + (if (bleRunning) "link ready" else "off"),
                color = Muted,
                fontSize = 11.5.sp,
            )
        }

        Section(title = "Call audio helper (built in, no extra app)") {
            val helperEnabled = remember(revision) { Prefs.helperEnabled(ctx) }
            val helperStatus = remember(revision) { Helper.statusText(ctx) }
            val helperBound = remember(revision) { Helper.isBound() }
            val adbPaired = remember(revision) { Prefs.adbPaired(ctx) }
            Button(
                onClick = {
                    val needsPermission = android.os.Build.VERSION.SDK_INT >= 33 &&
                        !granted(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    if (needsPermission) {
                        notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        return@Button
                    }
                    QuickPair.showPrompt(ctx.applicationContext)
                    if (!Helper.openWirelessDebugging(ctx)) {
                        pairingMessage = "Open Settings → Developer options → Wireless debugging, then reply to the Petros Call notification with the code."
                    } else {
                        pairingMessage = "Reply with the 6-digit code on the Petros Call notification — no need to leave Settings."
                    }
                    revision++
                },
                colors = ButtonDefaults.buttonColors(containerColor = Accent),
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Quick connect (from notification)") }
            Spacer(Modifier.height(4.dp))
            Text(
                "Opens Wireless debugging and puts a Petros Call notification in the shade. Tap \"Pair device with pairing code\", pull the shade down and reply to the notification with the 6-digit code (add its port if asked, e.g. 123456 37291): it pairs and starts the helper by itself.",
                color = Muted,
                fontSize = 11.5.sp,
            )
            Spacer(Modifier.height(12.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Use call-audio helper", fontWeight = FontWeight.SemiBold)
                    Text(
                        helperStatus,
                        color = if (helperBound) Good else Muted,
                        fontSize = 12.5.sp,
                    )
                }
                Switch(
                    checked = helperEnabled,
                    onCheckedChange = { checked ->
                        Prefs.setHelperEnabled(ctx, checked)
                        scope.launch {
                            if (checked) {
                                withContext(Dispatchers.IO) { Helper.bind(ctx.applicationContext) }
                            } else {
                                withContext(Dispatchers.IO) { Helper.shutdown(ctx.applicationContext) }
                            }
                            revision++
                        }
                    },
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(
                "1. Enable Developer options → Wireless debugging (same WiFi).\n" +
                    "2. Tap \"Pair device with pairing code\": the popup shows a 6-digit code and a port.\n" +
                    "3. Type the code and that port here and tap Pair — the app talks to the phone's ADB itself (no computer, no extra app).\n" +
                    "4. If it asks after pairing, type the \"IP address & Port\" from the top of the Wireless debugging screen and tap Connect. Later reconnects are automatic.",
                color = Muted,
                fontSize = 12.sp,
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "This phone's WiFi address: " + (AdbClient.localWifiHost() ?: "not on WiFi"),
                color = Muted,
                fontSize = 11.5.sp,
            )
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = pairingCode,
                    onValueChange = { pairingCode = it.filter { ch -> ch.isDigit() }.take(6) },
                    label = { Text("6-digit code") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = pairingPort,
                    onValueChange = { pairingPort = it.filter { ch -> ch.isDigit() }.take(5) },
                    label = { Text("Pairing port") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = pairingHost,
                onValueChange = { pairingHost = it.trim() },
                label = { Text("IP address (auto)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = {
                    pairingMessage = "Searching over mDNS for the pairing port…"
                    scope.launch {
                        val found = withContext(Dispatchers.IO) { Helper.findPorts(ctx.applicationContext) }
                        if (found.host != null) pairingHost = found.host
                        if (found.pairingPort != null) pairingPort = found.pairingPort.toString()
                        if (found.connectPort != null) debugPort = found.connectPort.toString()
                        pairingMessage = when {
                            found.pairingPort != null && found.connectPort != null ->
                                "Found pairing port ${found.pairingPort} and debug port ${found.connectPort}. Enter the code and tap Pair."
                            found.pairingPort != null ->
                                "Found pairing port ${found.pairingPort}. Enter the code and tap Pair."
                            found.connectPort != null ->
                                "Found debug port ${found.connectPort}. Open the pairing popup to pair, or type its port."
                            else ->
                                "No port found automatically — type the port shown in the Pair device with pairing code popup."
                        }
                        revision++
                    }
                }) { Text("Auto-find ports") }
                OutlinedButton(onClick = {
                    if (!Helper.openWirelessDebugging(ctx)) {
                        pairingMessage = "Open Settings → Developer options → Wireless debugging"
                    }
                }) { Text("Wireless debugging") }
            }
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = {
                    if (pairingCode.length != 6) {
                        pairingMessage = "Enter all 6 digits shown in the pairing popup."
                        return@Button
                    }
                    pairingMessage = "Pairing with Wireless debugging…"
                    scope.launch {
                        val ok = withContext(Dispatchers.IO) {
                            Helper.pair(
                                ctx.applicationContext,
                                pairingCode,
                                pairingHost,
                                pairingPort,
                                debugPort,
                            )
                        }
                        pairingMessage = if (ok) "Paired and helper connected." else Helper.statusText(ctx)
                        revision++
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Accent),
            ) { Text(if (adbPaired) "Pair again" else "Pair and connect") }
            Spacer(Modifier.height(10.dp))
            Text(
                "Already paired? Enter the port from the top of the Wireless debugging screen and connect:",
                color = Muted,
                fontSize = 11.5.sp,
            )
            Spacer(Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = debugPort,
                    onValueChange = { debugPort = it.filter { ch -> ch.isDigit() }.take(5) },
                    label = { Text("Debug port") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(onClick = {
                    pairingMessage = "Connecting…"
                    scope.launch {
                        val ok = withContext(Dispatchers.IO) {
                            Helper.connectNow(ctx.applicationContext, pairingHost, debugPort)
                        }
                        pairingMessage = if (ok) "Connected — helper running." else Helper.statusText(ctx)
                        revision++
                    }
                }) { Text("Connect") }
            }
            if (pairingMessage.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text(pairingMessage, color = Muted, fontSize = 12.sp)
            }
        }

        Section(title = "Call audio check") {
            val lastAudio = remember(revision) { Prefs.lastAudioResult(ctx) }
            val lastRms = remember(revision) { Prefs.lastAudioRms(ctx) }
            val lastAt = remember(revision) { Prefs.lastAudioCheckedAt(ctx) }
            val helperBound = remember(revision) { Helper.isBound() }
            Text(
                if (lastAudio.isEmpty()) {
                    "Not tested yet. The quick check plays a short tone and records it with the microphone; the test call measures both call directions."
                } else {
                    "${AudioCheck.label(lastAudio)} · level $lastRms · ${TimeUtil.clock(lastAt)}"
                },
                color = Muted,
                fontSize = 12.5.sp,
            )
            Spacer(Modifier.height(10.dp))
            Button(
                onClick = {
                    audioMessage = "Testing speaker and microphone…"
                    scope.launch {
                        val result = withContext(Dispatchers.IO) { AudioSelfTest.run(ctx.applicationContext) }
                        audioMessage = "${AudioCheck.label(result.verdict)} · level ${Math.round(result.rms)}"
                        revision++
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Accent),
            ) { Text("Run quick audio check") }
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = testNumber,
                onValueChange = { testNumber = it },
                label = { Text("Test call number") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
            OutlinedButton(
                onClick = {
                    if (!helperBound) {
                        audioMessage = "Enable the call-audio helper first: it measures the real call's two directions."
                        revision++
                        return@OutlinedButton
                    }
                    val number = testNumber.trim()
                    if (number.isEmpty()) {
                        audioMessage = "Enter a number to call for the test."
                        return@OutlinedButton
                    }
                    audioMessage = "Calling $number — answer it on the other phone, say something and listen for ~5 seconds…"
                    scope.launch {
                        val result = withContext(Dispatchers.IO) { AudioCallCheck.run(ctx.applicationContext, number) }
                        audioMessage = when {
                            result == null -> "Test call ended before it was answered — try again."
                            result.verdict == "pass" ->
                                "Pass · both voices travelled (other side ${result.downlinkRms.toInt()}, your voice ${result.uplinkRms.toInt()})"
                            result.verdict == "one-way" ->
                                if (result.downlinkRms >= AudioCheck.VOICE_RMS) {
                                    "One-way · you heard the other side, your voice did not travel (${result.uplinkRms.toInt()})"
                                } else {
                                    "One-way · your voice travelled, the other side was not heard (${result.downlinkRms.toInt()})"
                                }
                            else -> "Fail · neither direction was heard (${result.downlinkRms.toInt()}/${result.uplinkRms.toInt()})"
                        }
                        revision++
                    }
                },
            ) { Text("Test call & check audio") }
            Text(
                "Places a real call to another phone you answer; the helper records the call's downlink and uplink for a few seconds and reports pass, one-way or fail.",
                color = Muted,
                fontSize = 11.5.sp,
            )
            if (audioMessage.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(audioMessage, color = Muted, fontSize = 12.5.sp)
            }
        }

        Section(title = "Listener") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Send SMS and calls to the server", fontWeight = FontWeight.SemiBold)
                    Text(
                        if (listening) "Running in the background" else "Stopped",
                        color = Muted,
                        fontSize = 12.5.sp,
                    )
                }
                Switch(
                    checked = listening,
                    onCheckedChange = { checked ->
                        Prefs.setEnabled(ctx, checked)
                        if (checked) {
                            ListenerService.start(ctx)
                            registerDevice(false)
                        } else {
                            ListenerService.stop(ctx)
                        }
                        revision++
                    },
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(
                "Queued: $pendingCount" + if (lastResult.isNotEmpty()) " · $lastResult" else "",
                color = Muted,
                fontSize = 12.5.sp,
            )
            Spacer(Modifier.height(10.dp))
            OutlinedButton(onClick = {
                Thread { runCatching { Uploader.flush(ctx.applicationContext) } }.start()
                message = "Sending queued events…"
            }) { Text("Send queued events now") }
        }

        Section(title = "Recent events") {
            if (events.isEmpty()) {
                Text("Nothing received yet. Incoming SMS and calls will appear here.", color = Muted, fontSize = 13.sp)
            } else {
                events.take(20).forEach { event ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(event.label, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                            Text(TimeUtil.clock(event.at), color = Muted, fontSize = 11.sp)
                        }
                        Text(
                            when (event.status) {
                                "sent" -> "sent"
                                "failed" -> "failed"
                                else -> "queued"
                            },
                            color = when (event.status) {
                                "sent" -> Good
                                "failed" -> Bad
                                else -> Accent
                            },
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        Text(
            if (permissionsOk) "Ready. Keep the phone online and disable battery optimisation for Petros Call."
            else "Grant SMS and Phone permissions so incoming messages and calls can be forwarded.",
            color = Muted,
            fontSize = 12.sp,
            modifier = Modifier.padding(bottom = 20.dp),
        )
    }
}

@Composable
private fun Header(listening: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column {
            Text("Petros Call", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Color.White)
            Text("SMS & call bridge for your server", color = Muted, fontSize = 13.sp)
        }
        Text(
            if (listening) "LISTENING" else "STOPPED",
            color = if (listening) Good else Muted,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier
                .background(
                    color = (if (listening) Good else Muted).copy(alpha = 0.15f),
                    shape = RoundedCornerShape(50),
                )
                .padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Card, RoundedCornerShape(24.dp))
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            title.uppercase(),
            color = Muted,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(bottom = 6.dp),
        )
        content()
    }
}

@Composable
private fun PermissionRow(label: String, ok: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, fontSize = 13.5.sp)
        Text(
            if (ok) "granted" else "needed",
            color = if (ok) Good else Bad,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
