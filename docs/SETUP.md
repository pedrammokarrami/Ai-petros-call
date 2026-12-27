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
ارسالی ذخیره می‌شود و پاسخ آزمایشی بعد از حدود ۲ ثانیه می‌آید.

## ۲) اتصال گوشی اندروید (پیامک واقعی)

1. روی گوشی اندروید اپ **SMS Gateway for Android** را از Releases نصب کن:
   <https://github.com/capcom6/android-sms-gateway/releases>
2. مجوزهای `SMS`، `Receive SMS`، `Read phone state` را بده و در تنظیمات اپ حالت
   **Local Server** یا **Private Server** را روشن کن.
3. برای پیام‌های ورودی، در تب Webhooks یک Webhook به این آدرس بساز:
   `https://aipetros.xyz/petros-call/api/inbox`
   (اگر `WEBHOOK_SECRET` تنظیم کرده‌ای، هدر `x-petros-secret` را هم بگذار.)
4. مقادیر زیر را در `.env` سرور بگذار و سرور را دوباره اجرا کن:

```env
SMS_GATEWAY_URL=https://api.sms-gate.app
SMS_GATEWAY_USER=نام‌کاربری
SMS_GATEWAY_PASS=رمز
SMS_GATEWAY_SIM=1
```

اکنون پیام‌های ارسالی از اپ وب با سیم‌کارت گوشی اندروید فرستاده می‌شوند و پیامک‌های
دریافتی بدون رفرش در اپ وب ظاهر می‌شوند.

## ۳) اعلان بومی روی آیفون (APNs — اختیاری)

اگر کلید APNs داری (فایل `.p8` از Apple Developer):

```env
APNS_KEY_P8=محتوای کامل فایل p8
APNS_KEY_ID=...
APNS_TEAM_ID=...
APNS_BUNDLE_ID=app.petros.call
APNS_ENV=production
```

توکن دستگاه با `POST /api/devices` ثبت می‌شود؛ برای هر پیامک ورودی، اعلان هشدار با
عنوان «نام مخاطب» و متن پیام فرستاده می‌شود. بدون این کلیدها هم اپ وب از طریق
Server-Sent Events پیام جدید را فوری نشان می‌دهد.

## ۴) دیپلوی

- **پیش‌نمایش FreeMilk:** فایل `Dockerfile` در ریشهٔ مخزن است؛ Run آن را می‌سازد و اجرا می‌کند.
- **aipetros.xyz/petros-call:** ورک‌فلو `deploy-petros-call.yml` در مخزن `code-studio`
  کد را روی سرور در `/opt/petros-call` می‌برد، کانتینر را بالا می‌آورد و مسیر
  `/petros-call/` را در nginx به آن وصل می‌کند.

## ۵) بررسی سریع سرویس

```bash
curl https://aipetros.xyz/petros-call/api/health
curl -X POST https://aipetros.xyz/petros-call/api/inbox \
  -H 'content-type: application/json' \
  -d '{"event":"sms:received","payload":{"sender":"+98912...","message":"تست"}}'
curl https://aipetros.xyz/petros-call/api/state
```

## عیب‌یابی

| نشانه | علت احتمالی | کار |
|---|---|---|
| پیام ارسالی «Sending» می‌ماند | `SMS_GATEWAY_URL` تنظیم نشده یا گوشی آفلاین است | آدرس و نام کاربری/رمز را چک کن، وضعیت گوشی را ببین |
| پیامک ورودی در اپ نمی‌آید | Webhook در اپ اندروید ثبت نشده | آدرس `/api/inbox` را در تب Webhooks اضافه کن |
| پیام‌ها بعد از ری‌استارت پاک شده‌اند | پوشهٔ `/data` مانت نشده | در اجرای داکر `-v /opt/petros-call/data:/data` را بگذار |
| اعلان APNs نمی‌آید | `APNS_ENV` اشتباه است یا کلید/تیم نادرست | مقدار `APNS_ENV` را `sandbox` یا `production` بگذار و لاگ سرور را ببین |
