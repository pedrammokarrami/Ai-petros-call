# راهنمای گوشی اندروید

## ۰) اپ اختصاصی Petros Call (سورس در `android/`)

اپ اندروید این پروژه با Kotlin + Jetpack Compose ساخته شده و کارش این است که پیامک‌های
ورودی و تماس‌های ورودی را بگیرد و با امضای وب‌هوک به سرور بفرستد.

- **گرفتن APK:** لینک دانلود مستقیم روی دامنهٔ خودت:
  **<https://aipetros.xyz/petros-call/petros-call.apk>**
  (هر بار که بیلد اندروید در GitHub Actions موفق شود، همان‌جا به‌روز می‌شود. نسخهٔ جایگزین:
  Releases با تگ `android-latest` در GitHub → فایل `petros-call.apk`.) فایل را روی گوشی
  نصب کن و نصب از منابع ناشناس را برای فایل‌منیجر اجازه بده.
- **تنظیمات اپ:**
  1. در بخش Server آدرس سرور را بگذار: `https://aipetros.xyz/petros-call/`
  2. در فیلد **Webhook signing key** همان مقدار `WEBHOOK_SECRET` سرور را وارد کن
     (از `/opt/petros-call/credentials.txt` یا Artifact `petros-call-credentials`).
  3. دکمهٔ **Save** و بعد **Test connection**؛ باید «Server reachable» را ببینی.
- **مجوزها:** دکمهٔ **Grant permissions** را بزن (SMS، Phone state، Call log، اعلان‌ها).
- **روشن‌کردن ارسال:** سوییچ **Send SMS and calls to the server** را روشن کن؛ سرویس
  Foreground با نوتیفیکیشن «Listening for incoming SMS and calls» اجرا می‌شود و هر رخداد
  را بلافاصله (و در صورت قطعی اینترنت، با صف و تلاش مجدد) به سرور می‌فرستد.
- **مشاهدهٔ رخدادها:** در بخش Recent events وضعیت هر رخداد (`queued` / `sent` / `failed`)
  دیده می‌شود.
- در سرور، پیامک‌ها در تب Messages و تماس‌ها در تب Recents اپ وب ظاهر می‌شوند.

قالب رخدادهای ارسالی (همه با `X-Signature = hex(HMAC-SHA256(secret, rawBody + X-Timestamp))`):

```json
{"event":"sms:received","deviceId":"android-…","payload":{"messageId":"…","sender":"+98…","message":"…","receivedAt":"…"}}
{"event":"call:incoming","deviceId":"android-…","payload":{"callId":"call-…","number":"+98…","startedAt":"…"}}
{"event":"call:ended","deviceId":"android-…","payload":{"callId":"call-…","number":"+98…","endedAt":"…","answered":true,"durationSec":42}}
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
- **Signing key**: همان مقدار `WEBHOOK_SECRET` سرور Petros Call.

اپ بدنه را این‌طور امضا می‌کند و سرور دقیقاً همین را بررسی می‌کند:

```
X-Timestamp: <unix seconds>
X-Signature: hex(HMAC-SHA256(signingKey, rawBody + X-Timestamp))
```

اگر Signing key خالی بماند و روی سرور `WEBHOOK_SECRET` تنظیم شده باشد، درخواست‌ها ۴۰۱
می‌شوند. برای SmsForwarder یا تست دستی می‌توانی به‌جای امضا هدر
`x-petros-secret: <WEBHOOK_SECRET>` بفرستی.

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
`https://aipetros.xyz/petros-call/api/inbox` با هدر `x-petros-secret` و بدنهٔ زیر بساز:

```json
{"from":"[from]","text":"[content]"}
```
