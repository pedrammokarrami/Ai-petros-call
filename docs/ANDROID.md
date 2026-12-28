# راهنمای گوشی اندروید

## ۰) اپ اختصاصی Petros Call (سورس در `android/`)

اپ اندروید این پروژه با Kotlin + Jetpack Compose ساخته شده و کارش این است که پیامک‌های
ورودی و تماس‌های ورودی را بگیرد و با امضای وب‌هوک به سرور بفرستد.

- **گرفتن APK:** لینک دانلود مستقیم روی دامنهٔ خودت:
  **<https://aipetros.xyz/petros-call/petros-call.apk>**
  (هر بار که بیلد اندروید در GitHub Actions موفق شود، همان‌جا به‌روز می‌شود. نسخهٔ جایگزین:
  Releases با تگ `android-latest` در GitHub → فایل `petros-call.apk`.) فایل را روی گوشی
  نصب کن و نصب از منابع ناشناس را برای فایل‌منیجر اجازه بده. نسخه‌های جدید با یک کلید ثابت
  امضا می‌شوند و روی نسخهٔ قبلی نصب می‌شوند؛ فقط اگر نسخهٔ خیلی قدیمی (قبل از این کلید) روی
  گوشی است، یک‌بار آن را حذف کن و APK تازه را نصب کن.
- **تنظیمات اپ:**
  1. در بخش Server آدرس سرور را بگذار: `https://aipetros.xyz/petros-call/`
  2. دکمهٔ **Save** را بزن؛ اپ خودش را با شناسه و کلید دستگاه روی سرور ثبت می‌کند
     (وضعیت باید «phone registered» شود) و **Test connection** باید «Server reachable» بدهد.
- **جفت‌کردن با وب:** در بخش **Pair with the web app** یک کد ۶ رقمی با ثانیه‌شمار دیده
  می‌شود که **هر ۶۰ ثانیه عوض می‌شود**. همین کد را در صفحهٔ قفل اپ وب
  (`https://aipetros.xyz/petros-call`) وارد کن تا وب با همین گوشی pair شود. بعد از آن فقط
  پیامک‌ها و تماس‌های همین گوشی در وب نمایش داده می‌شوند.
- **انتقال کل تاریخچه:** بعد از ثبت گوشی (و هر بار که ۱۰ دقیقه گذشته باشد، یا با دکمهٔ
  **Sync history**) اپ کل پیامک‌های موجود گوشی (ورودی و ارسالی) و کل Call log را به‌صورت
  `sms:import` و `call:import` به سرور می‌فرستد؛ بنابراین به‌محض وارد کردن کد در وب، همهٔ
  گفتگوها و تماس‌های قبلی هم در وب دیده می‌شوند. ارسال دوباره چیزی را تکراری نمی‌کند.
- **مجوزها:** دکمهٔ **Grant permissions** را بزن (SMS، Send SMS، Phone state، Make calls،
  Call log، Contacts، Microphone، Bluetooth، اعلان‌ها).
- **مخاطبین:** اپ با مجوز Contacts دفترچهٔ تلفن گوشی را یک‌بار (و هر ۱۰ دقیقه/با Sync history)
  با رویداد `contacts:import` به سرور می‌فرستد و اپ وب همان مخاطبین واقعی را نشان می‌دهد؛ هیچ
  مخاطب یا دادهٔ نمونه‌ای در اپ وب هارد‌کد نیست.
- **صدای زندهٔ تماس:** وقتی تماس برقرار شود (OFFHOOK) اپ صدای تماس را از میکروفن می‌گیرد و
  روی WebSocket (`/api/audio`) به سرور و از آن‌جا به اپ وب می‌فرستد و صدای اپ وب را در تماس
  پخش می‌کند؛ گوشی خودکار تماس را روی هدست بلوتوث (در صورت اتصال) یا اسپیکر می‌گذارد و اگر
  بلوتوث در دسترس نباشد به اسپیکر برمی‌گردد. اپ وب هم خروجی صدا را ترجیحاً روی بلوتوث/هدست
  تنظیم می‌کند (اگر مرورگر اجازه بدهد) و در غیر این صورت از اسپیکر گوشی استفاده می‌کند؛ اتصال
  صدا خودکار وصل می‌شود و در صورت قطعی دوباره تلاش می‌کند.
- **ارسال از وب با سیم‌کارت گوشی:** وقتی از اپ وب پیامک می‌فرستی، سرور آن را در صف گوشی
  pair‌شده می‌گذارد؛ اپ هر ۲ ثانیه با `/api/commands/poll` صف را می‌خواند و پیامک را با
  `SmsManager` و سیم‌کارت همین گوشی می‌فرستد. وضعیت پیام فقط وقتی از `Sending` به
  `Server-Routed` می‌رود که رادیو گوشی ارسال را تأیید کند (نتیجهٔ واقعی `SENT`)، و با گزارش
  تحویل اپراتور به `Delivered` (دو تیک) می‌رسد؛ اگر ارسال انجام نشود `Failed` با دلیل نمایش
  داده می‌شود. زنگ‌زدن از اپ وب هم به‌صورت دستور `call` می‌آید و گوشی با `CALL_PHONE` تماس را
  واقعاً برقرار می‌کند و آن را به‌عنوان تماس خروجی (`call:outgoing` / `call:ended`) به سرور
  گزارش می‌دهد.
- **شناسهٔ ثابت گوشی:** اپ یک `hardwareId` ثابت (از `ANDROID_ID`) همراه ثبت ارسال می‌کند؛ اگر
  اپ را دوباره نصب کنی و شناسهٔ دستگاه عوض شود، سرور خودکار گفتگوها، تماس‌ها، نشست وب و
  دستورهای در صف را به گوشی تازه منتقل می‌کند تا لازم نباشد دوباره pair کنی.
- **روشن‌کردن ارسال:** سوییچ **Send SMS and calls to the server** را روشن کن؛ سرویس
  Foreground با نوتیفیکیشن «Listening for incoming SMS and calls» اجرا می‌شود و هر رخداد
  را بلافاصله (و در صورت قطعی اینترنت، با صف و تلاش مجدد) به سرور می‌فرستد.
- **مشاهدهٔ رخدادها:** در بخش Recent events وضعیت هر رخداد (`queued` / `sent` / `failed`)
  دیده می‌شود.
- در سرور، پیامک‌ها در تب Messages و تماس‌ها در تب Recents اپ وب ظاهر می‌شوند.

الگوریتم کد جفت‌سازی (در `Pairing.kt` و `server/pairing.mjs` یکی است):

```
counter = floor(unixSeconds / 60)
code    = str(HMAC-SHA256(deviceSecret, "petros-pair:" + counter)[0..4] as uint32 mod 1e6).padStart(6, "0")
```

سرور کد دقیقهٔ جاری و یک دقیقهٔ قبل/بعد را می‌پذیرد تا اختلاف ساعت گوشی مشکلی نسازد.

قالب رخدادهای ارسالی (همه با `X-Signature = hex(HMAC-SHA256(deviceSecret, rawBody + X-Timestamp))`):

```json
{"event":"sms:received","deviceId":"android-…","payload":{"messageId":"…","sender":"+98…","message":"…","receivedAt":"…"}}
{"event":"call:incoming","deviceId":"android-…","payload":{"callId":"call-…","number":"+98…","startedAt":"…"}}
{"event":"call:outgoing","deviceId":"android-…","payload":{"callId":"call-…","number":"+98…","startedAt":"…","direction":"outgoing"}}
{"event":"call:ended","deviceId":"android-…","payload":{"callId":"call-…","number":"+98…","endedAt":"…","answered":true,"durationSec":42,"direction":"outgoing"}}
```

تماس بی‌پاسخ با `answered=false` فرستاده می‌شود و روی سرور به‌عنوان «Missed» ثبت می‌شود.

## ۱) نصب اپ SMS Gateway (جایگزین)

- آخرین نسخهٔ APK را از <https://github.com/capcom6/android-sms-gateway/releases> بگیر و نصب کن.
- مجوزهای `SEND_SMS`، `RECEIVE_SMS`، `READ_PHONE_STATE` و اعلان‌ها را بده.

## ۲) حالت سرور

سه حالت دارد؛ برای این پروژه هر کدام که شبکه‌ات اجازه می‌دهد:

| حالت | آدرس API | مناسب برای |
|---|---|---|
| Local Server | `http://<ip-گوشی>:8080` | گوشی و سرور در یک شبکه |
| Private Server | `https://<سرور>/api` | سرور اختصاصی روی اینترنت |
| Public Cloud | `https://api.sms-gate.app` | بدون سرور اضافه (حساب لازم است) |

در سرور Petros Call همین آدرس را در `SMS_GATEWAY_URL` بگذار (سرور خودش `/3rdparty/v1`
را اضافه می‌کند؛ اگر آدرس را کامل با `/3rdparty/v1` هم بدهی درست کار می‌کند).

## ۳) ارسال پیامک

اپ Petros Call با درخواست زیر پیام را به گیت‌وی می‌دهد (طبق `smsgateway.Message` رسمی):

```http
POST {SMS_GATEWAY_URL}/3rdparty/v1/messages
Authorization: Basic <user:pass>   یا   Bearer <JWT از /3rdparty/v1/auth/token>

{"textMessage":{"text":"سلام"},"phoneNumbers":["+98912..."],"withDeliveryReport":true,"simNumber":1}
```

پاسخ `202` همراه شیء وضعیت پیام است و `id` آن در لاگ سرور ثبت می‌شود. اگر پاسخ خطا باشد،
پیام در اپ با وضعیت `Failed` و متن خطا نشان داده می‌شود.

## ۴) دریافت پیامک (Webhook)

در اپ اندروید: **Webhooks → Add**

- URL: `https://aipetros.xyz/petros-call/api/inbox`
- Event: `sms:received`
- **Signing key**: هر کدی که سرور دارد (مثلاً `PAIR_CODE`)؛ این اپ جایگزینِ SMS Gateway است.

اپ بدنه را این‌طور امضا می‌کند و سرور دقیقاً همین را بررسی می‌کند:

```
X-Timestamp: <unix seconds>
X-Signature: hex(HMAC-SHA256(secret, rawBody + X-Timestamp))
```

برای SmsForwarder یا تست دستی می‌توانی به‌جای امضا هدر `x-petros-secret: <PAIR_CODE>` بفرستی.

نمونهٔ بدنهٔ ارسالی اپ:

```json
{"id":"evt_...","webhookId":"...","event":"sms:received","deviceId":"...","payload":{"messageId":"...","sender":"+98...","recipient":"+98...","simNumber":1,"message":"...","receivedAt":"..."}}
```

## ۵) اجرای پیوسته و مصرف باتری

- Android Settings → Apps → SMS Gateway → Battery → **Unrestricted**.
- در اپ، **Foreground Service** را روشن کن تا اندروید سرویس را نخواباند.
- اگر گوشی شیائومی/هواوی است، Autostart و «Lock in recents» را هم فعال کن.
- گوشی باید حداقل سیم‌کارت فعال و آنتن داشته باشد؛ حالت پرواز را فقط برای تست قطعی روشن کن.

## ۶) تست دستی ارسال

```bash
curl -u "$SMS_GATEWAY_USER:$SMS_GATEWAY_PASS" \
  -H 'content-type: application/json' \
  -d '{"textMessage":{"text":"تست از Petros Call"},"phoneNumbers":["+98..."]}' \
  "$SMS_GATEWAY_URL/3rdparty/v1/messages"
```

اگر در اپ وب پیام ارسالی «Server-Routed» شد و پیامک واقعی رسید، مسیر ارسال درست است.

## جایگزین اضطراری

اگر اپ بالا نیامد، از **SmsForwarder** استفاده کن
(<https://github.com/pppscn/SmsForwarder>): در آن یک Webhook به آدرس
`https://aipetros.xyz/petros-call/api/inbox` با هدر `x-petros-secret: <PAIR_CODE>` و بدنهٔ زیر بساز:

```json
{"from":"[from]","text":"[content]"}
```
