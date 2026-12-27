# راهنمای گوشی اندروید

## ۱) نصب اپ SMS Gateway

- آخرین نسخهٔ APK را از <https://github.com/capcom6/android-sms-gateway/releases> بگیر و نصب کن.
- مجوزهای `SEND_SMS`، `RECEIVE_SMS`، `READ_PHONE_STATE` و اعلان‌ها را بده.

## ۲) حالت سرور

سه حالت دارد؛ برای این پروژه هر کدام که شبکه‌ات اجازه می‌دهد:

| حالت | آدرس API | مناسب برای |
|---|---|---|
| Local Server | `http://<ip-گوشی>:8080` | گوشی و سرور در یک شبکه |
| Private Server | `https://<سرور>/api` | سرور اختصاصی روی اینترنت |
| Public Cloud | `https://api.sms-gate.app` | بدون سرور اضافه (حساب لازم است) |

در سرور Petros Call همین آدرس را در `SMS_GATEWAY_URL` بگذار.

## ۳) ارسال پیامک

اپ Redis/سرور Petros Call با `POST {SMS_GATEWAY_URL}/3rdparty/v1/message` پیام را به گوشی
می‌دهد و اپ با `SmsManager` ارسال واقعی را انجام می‌دهد. نام کاربری و رمز (یا JWT) را در
`SMS_GATEWAY_USER` / `SMS_GATEWAY_PASS` بگذار.

## ۴) دریافت پیامک (Webhook)

در اپ اندروید: **Webhooks → Add**

- URL: `https://aipetros.xyz/petros-call/api/inbox`
- Event: `sms:received`
- اگر در سرور `WEBHOOK_SECRET` گذاشته‌ای، همان مقدار را به‌عنوان هدر `x-petros-secret`
  بفرست (یا امضای HMAC-SHA256 بدنه در `X-Signature`).

نمونهٔ بدنهٔ ارسالی اپ:

```json
{"id":"evt_...","webhookId":"...","event":"sms:received","deviceId":"...","payload":{"messageId":"...","sender":"+98...","recipient":"+98...","simNumber":1,"message":"...","receivedAt":"..."}}
```

## ۵) اجرای پیوسته و مصرف باتری

- Android Settings → Apps → SMS Gateway → Battery → **Unrestricted**.
- در اپ، **Foreground Service** را روشن کن تا اندروید سرویس را نخواباند.
- اگر گوشی شیائومی/هواوی است، Autostart و «Lock in recents» را هم فعال کن.
- گوشی باید حداقل سیم‌کارت فعال و آنتن داشته باشد؛ حالت پرواز را فقط برای تست قطعی روشن کن.

## ۶) تست دستی

```bash
# ارسال آزمایشی با API خود اپ
curl -u "$SMS_GATEWAY_USER:$SMS_GATEWAY_PASS" \
  -H 'content-type: application/json' \
  -d '{"text":"تست از Petros Call","phoneNumbers":["+98..."]}' \
  "$SMS_GATEWAY_URL/3rdparty/v1/message"
```

اگر در اپ وب پیام ارسالی «Server-Routed» شد و پیامک واقعی رسید، مسیر ارسال درست است.

## جایگزین اضطراری

اگر اپ بالا نیامد، از **SmsForwarder** استفاده کن
(<https://github.com/pppscn/SmsForwarder>): در آن یک Webhook به آدرس
`https://aipetros.xyz/petros-call/api/inbox` با بدنهٔ زیر بساز:

```json
{"from":"[from]","text":"[content]"}
```
