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

## ۲) کد جفت‌سازی ۶ رقمی (احراز هویت)

به‌جای کلیدهای طولانی، سرور یک **کد ۶ رقمی** (`PAIR_CODE`) دارد که وب و گوشی را جفت می‌کند
(مثلاً `482913`). روی سرور aipetros این کد هنگام استقرار خودکار ساخته می‌شود و در
`/opt/petros-call/credentials.txt`، Artifact به نام `petros-call-credentials` و انتهای لاگ
ران استقرار دیده می‌شود.

- اپ وب را باز کن؛ صفحهٔ قفل همان ۶ رقم را می‌پرسد. یا لینک آماده را باز کن:
  `https://aipetros.xyz/petros-call/?code=<PAIR_CODE>` (کد ذخیره و از آدرس پاک می‌شود).
- اپ اندروید هم همان ۶ رقم را در فیلد **Pair code (6 digits)** می‌گیرد و با آن امضای
  وب‌هوک را می‌سازد.
- برای درخواست‌های دستی: `-H "Authorization: Bearer $PAIR_CODE"` یا `?code=...`.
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
X-Signature: hex(HMAC-SHA256(PAIR_CODE, rawBody + X-Timestamp))
```

سرور همین را بررسی می‌کند و درخواست‌های قدیمی‌تر از `WEBHOOK_MAX_AGE_SEC` (پیش‌فرض ۳۰۰
ثانیه) را رد می‌کند. درخواست بدون امضای درست ۴۰۱ می‌گیرد. برای تست دستی یا SmsForwarder
می‌توانی هدر `x-petros-secret: <PAIR_CODE>` را بفرستی. اگر `PAIR_CODE` (و `WEBHOOK_SECRET`)
خالی باشد، وب‌هوک بدون بررسی پذیرفته می‌شود (فقط برای توسعه).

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
  `/petros-call/` را در nginx وصل می‌کند و اگر `PAIR_CODE` خالی باشد یک کد ۶ رقمی تصادفی
  می‌سازد و در `/opt/petros-call/.env` می‌نویسد. لینک آماده و کد در انتهای لاگ ران و در
  Artifact به نام `petros-call-credentials` قرار می‌گیرد.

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
| اپ وب صفحهٔ قفل را نشان می‌دهد و کد را قبول نمی‌کند | کد اشتباه است | کد ۶ رقمی `PAIR_CODE` را از `/opt/petros-call/credentials.txt` یا انتهای لاگ دیپلوی بردار |
| وب‌هوک ۴۰۱ می‌گیرد | Pair code در اپ با `PAIR_CODE` یکی نیست یا ساعت گوشی/سرور اختلاف دارد | مقدار را یکی کن؛ ساعت گوشی را خودکار کن |
| پیام ارسالی قرمز `Failed` است | گیت‌وی آدرس/رمز را رد کرده یا گوشی آفلاین است | پیام خطا را در حباب پیام ببین و `SMS_GATEWAY_*` را چک کن |
| پیام‌ها بعد از ری‌استارت پاک شده‌اند | پوشهٔ `/data` مانت نشده | در اجرای داکر `-v /opt/petros-call/data:/data` را بگذار |
| اعلان APNs نمی‌آید | `APNS_ENV` یا کلید/تیم نادرست | لاگ سرور را ببین؛ سرور خودش sandbox را امتحان می‌کند |
