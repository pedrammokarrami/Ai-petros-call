# راه‌اندازی Petros Call در ۱۰ دقیقه

سرویس Petros Call دو بخش دارد: اپ وب Relay (همان رابط کاربری `Ai-petros-call`) و یک سرور
کوچک Node که پیامک‌ها را از گوشی اندروید می‌گیرد و می‌فرستد.

نسخهٔ آنلاین: <https://aipetros.xyz/petros-call>

## ۱) سرور روی سیستم خودت (تست سریع)

```bash
npm install
npm run build
npm start            # http://localhost:8080
```

بدون تنظیمات، سرور در حالت **دمو** اجرا می‌شود: گفتگوهای نمونه بارگذاری می‌شوند، پیام
ارسالی ذخیره می‌شود و پاسخ آزمایشی بعد از حدود ۲ ثانیه می‌آید. به‌محض تنظیم گیت‌وی،
گفتگوهای دمو یک بار برای همیشه پاک می‌شوند تا صندوق فقط پیام‌های واقعی داشته باشد.

## ۲) جفت‌کردن وب با اندروید (کد ۶ رقمی که هر دقیقه عوض می‌شود)

اپ اندروید خودش یک کلید تصادفی می‌سازد و یک **کد ۶ رقمی** از آن می‌سازد که **هر ۶۰ ثانیه
عوض می‌شود** (همان الگوریتم `HMAC-SHA256(secret, "petros-pair:" + minute) % 1e6` در
`Pairing.kt` و `server/pairing.mjs`). این کد فقط برای جفت‌کردن است:

1. اپ اندروید را باز کن؛ آدرس سرور را بگذار و **Save** / **Test connection** را بزن
   (اپ خودش را با `POST /api/pair/register` روی سرور ثبت می‌کند).
2. در بخش **Pair with the web app** کد ۶ رقمی و ثانیه‌شمار آن دیده می‌شود.
3. اپ وب را باز کن؛ صفحهٔ قفل همان ۶ رقم را می‌پرسد. کد را بزن تا وب با همان گوشی pair شود.
   از این به بعد فقط پیامک‌ها و تماس‌های همان گوشی در وب دیده می‌شوند و اپ اندروید کل
   پیامک‌ها و Call log قبلی گوشی را هم به‌صورت تاریخچه به سرور می‌فرستد.

- هر جلسهٔ وب با یک توکن sesssion ذخیره می‌شود و فقط داده‌های گوشی خودش را می‌بیند.
- `PAIR_CODE` (اگر در `.env` باشد) نقش کد ادمین را دارد و برای اسکریپت‌ها با
  `-H "Authorization: Bearer $PAIR_CODE"` کار می‌کند.
- چون کد ۶ رقمی است، پس از چند تلاش اشتباه (پیش‌فرض ۲۰ بار در ۵ دقیقه) همان دستگاه موقتاً
  بلاک می‌شود (`AUTH_FAIL_LIMIT` و `AUTH_FAIL_WINDOW_SEC`).

## ۳) اتصال گوشی اندروید (پیامک واقعی)

1. روی گوشی اندروید اپ **SMS Gateway for Android** را از Releases نصب کن:
   <https://github.com/capcom6/android-sms-gateway/releases>
2. مجوزهای `SMS`، `Receive SMS`، `Read phone state` را بده و در تنظیمات اپ حالت
   **Local Server** یا **Private Server** را روشن کن.
3. برای پیام‌های ورودی، در تب Webhooks یک Webhook به این آدرس بساز:
   `https://aipetros.xyz/petros-call/api/inbox`
   و در فیلد **Signing key** همان کد ۶ رقمی سرور (`PAIR_CODE`) را بگذار.
4. مقادیر زیر را در `.env` سرور بگذار و سرور را دوباره اجرا کن:

```env
SMS_GATEWAY_URL=https://api.sms-gate.app
SMS_GATEWAY_USER=نام‌کاربری
SMS_GATEWAY_PASS=رمز
SMS_GATEWAY_SIM=1
```

ارسال با `POST {SMS_GATEWAY_URL}/3rdparty/v1/messages` و بدنهٔ
`{"textMessage":{"text":"..."},"phoneNumbers":["+98..."],"withDeliveryReport":true}`
انجام می‌شود. اگر گیت‌وی خطا بدهد، پیام با وضعیت قرمز `Failed` در گفتگو نمایش داده
می‌شود و متن خطا در پیام ظاهر می‌شود.

### تأیید امضای وب‌هوک

اپ اندروید هر درخواست را این‌طور امضا می‌کند (مطابق کد رسمی `client-go`):

```
X-Timestamp: <unix seconds>
X-Signature: hex(HMAC-SHA256(deviceSecret, rawBody + X-Timestamp))
```

سرور همین را با کلید همان گوشی (`deviceId` داخل بدنه) بررسی می‌کند و درخواست‌های قدیمی‌تر
از `WEBHOOK_MAX_AGE_SEC` (پیش‌فرض ۳۰۰ ثانیه) را رد می‌کند. برای تست دستی یا SmsForwarder
می‌توانی هدر `x-petros-secret: <deviceSecret یا PAIR_CODE>` را بفرستی.

## ۴) اعلان بومی روی آیفون (APNs — اختیاری)

اگر کلید APNs داری (فایل `.p8` از Apple Developer):

```env
APNS_KEY_P8=محتوای کامل فایل p8
APNS_KEY_ID=...
APNS_TEAM_ID=...
APNS_BUNDLE_ID=app.petros.call
APNS_ENV=production
```

اپ iOS توکن دستگاه را همراه پرچم `sandbox` ثبت می‌کند (بیلد دیباگ = sandbox). اگر APNs
توکن را در محیط اشتباه رد کند (`BadDeviceToken`)، سرور خودکار محیط دیگر را امتحان می‌کند
و محیط درست را برای همان دستگاه ذخیره می‌کند.

## ۵) دیپلوی

- **پیش‌نمایش FreeMilk:** فایل `Dockerfile` در ریشهٔ مخزن است؛ Run آن را می‌سازد و اجرا می‌کند.
- **aipetros.xyz/petros-call:** ورک‌فلو `deploy-petros-call.yml` در مخزن `code-studio`
  کد را روی سرور در `/opt/petros-call` می‌برد، کانتینر را بالا می‌آورد، مسیر
  `/petros-call/` را در nginx وصل می‌کند. هر بار که بیلد اندروید موفق شود APK هم روی
  `/petros-call/petros-call.apk` منتشر می‌شود.

## ۶) بررسی سریع سرویس

```bash
curl https://aipetros.xyz/petros-call/api/health
curl -H "Authorization: Bearer $PAIR_CODE" https://aipetros.xyz/petros-call/api/state

BODY='{"event":"sms:received","payload":{"sender":"+98912...","message":"تست"}}'
TS=$(date +%s)
SIG=$(printf '%s%s' "$BODY" "$TS" | openssl dgst -sha256 -hmac "$PAIR_CODE" -hex | awk '{print $NF}')
curl -X POST https://aipetros.xyz/petros-call/api/inbox \
  -H 'content-type: application/json' -H "X-Timestamp: $TS" -H "X-Signature: $SIG" -d "$BODY"
```

## عیب‌یابی

| نشانه | علت احتمالی | کار |
|---|---|---|
| اپ وب صفحهٔ قفل را نشان می‌دهد و کد را قبول نمی‌کند | کد کهنه است (هر ۶۰ ثانیه عوض می‌شود) یا اپ اندروید ثبت نشده | در اپ اندروید **Register this phone** را بزن و کد تازه را وارد کن |
| وب‌هوک ۴۰۱ می‌گیرد | Pair code در اپ با `PAIR_CODE` یکی نیست یا ساعت گوشی/سرور اختلاف دارد | مقدار را یکی کن؛ ساعت گوشی را خودکار کن |
| پیام ارسالی قرمز `Failed` است | گیت‌وی آدرس/رمز را رد کرده یا گوشی آفلاین است | پیام خطا را در حباب پیام ببین و `SMS_GATEWAY_*` را چک کن |
| پیام‌ها بعد از ری‌استارت پاک شده‌اند | پوشهٔ `/data` مانت نشده | در اجرای داکر `-v /opt/petros-call/data:/data` را بگذار |
| اعلان APNs نمی‌آید | `APNS_ENV` یا کلید/تیم نادرست | لاگ سرور را ببین؛ سرور خودش sandbox را امتحان می‌کند |
