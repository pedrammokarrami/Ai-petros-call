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
