# نصب اپ iPhone (با SideStore و Apple ID رایگان)

اپ نیتیو Petros Call بدون اکانت Apple Developer هم روی آیفون نصب می‌شود؛ کافی است با یک
**Apple ID رایگان** امضا شود (اعتبار ۷ روز، با SideStore خودکار تمدید می‌شود).

## روش ۱ — دکمه‌های Mac / Windows (پیشنهادی)

در اپ وب، پنجرهٔ **Phone pairing** را باز کن (آیکون زنجیر در نوار بالا یا «Paired · …» در
نوار کنار) و یکی از دکمه‌ها را بزن:

- **Download iOS IPA** — فقط فایل `petros-call.ipa` (بدون امضا).
- **Install on Mac** — فایل `install-mac.command`: خودش IPA و برنامهٔ رسمی **iloader** را
  دانلود و نصب می‌کند و iloader را با IPA آماده باز می‌کند.
- **Install on Windows** — فایل `install-windows.cmd`: همان کار را روی ویندوز انجام می‌دهد
  (iTunes / Apple Mobile Device Support لازم است).

بعد در iloader (که روی کامپیوتر باز می‌شود):
1. آیفون را با کابل USB وصل کن و روی گوشی **Trust** را بزن.
2. با Apple ID رایگان وارد شو و کد ۲FA را بزن.
3. **Import IPA** را بزن و `Downloads/PetrosCall/PetrosCall.ipa` را انتخاب کن
   (یا اول SideStore را از خود iloader نصب کن و بعد PetrosCall را روی گوشی از SideStore نصب کن).
4. روی آیفون: **Settings → General → VPN & Device Management** پروفایل Apple ID را Trust کن و
   اگر خواست **Developer Mode** را روشن کن.
5. اپ Petros Call را باز کن: همان رابط Relay (مثل نسخهٔ وب/اندروید) نمایش داده می‌شود. آدرس سرور
   پیش‌فرض `https://aipetros.xyz/petros-call/` است (از دکمهٔ چرخ‌دنده در بالای اپ قابل تغییر است) و
   در صفحهٔ قفل، همان کد ۶ رقمی متغیر اپ اندروید را وارد کن.
   (برای اتصال دستی هم می‌توانی در Settings کد اصلی `643786` را وارد کنی.)

## روش ۲ — مستقیم با SideStore

1. روی کامپیوتر، iloader را از <https://iloader.app> بگیر و SideStore را روی آیفون نصب کن.
2. روی آیفون، Developer Mode را روشن کن و **LocalDevVPN** (از App Store) را نصب و وصل کن.
3. در SideStore با همان Apple ID وارد شو، فایل `petros-call.ipa` را (از دانلود وب یا Files)
   باز کن تا نصب شود. SideStore قبل از تمام‌شدن ۷ روز، اپ را روی گوشی تمدید می‌کند.

## نکته‌ها

- **APNs:** با Apple ID رایگان، Push Notification (APNs) معمولاً در دسترس نیست؛ اپ هر ۲ ثانیه
  `/api/state` را می‌خواند، پس پیام‌ها بدون APNs هم می‌رسند.
- **اعتبار ۷ روزه:** اگر اپ بعد از ۷ روز باز نشد، در SideStore دکمهٔ Refresh را بزن یا دوباره
  از iloader نصب کن.
- **فرانت‌اند وب بدون هیچ حسابی:** اگر فقط می‌خواهی اپ روی صفحهٔ اصلی آیفون باشد، همین اپ وب را
  در Safari باز کن و **Share → Add to Home Screen** را بزن (PWA؛ بدون امضا و بدون انقضا).
- IPA روی `https://aipetros.xyz/petros-call/petros-call.ipa` هم هست و هر بار بیلد iOS در
  GitHub Actions موفق شود به‌روز می‌شود.
