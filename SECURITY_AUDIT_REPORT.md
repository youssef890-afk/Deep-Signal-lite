# تقرير مراجعة أمن Deep Signal Lite

**التاريخ:** 14 ديسمبر 2026
**النطاق:** الشيفرة المحلية والتغييرات الموجودة في worktree فقط.
**Production:** لم يتم الاتصال بـSupabase Production أو تعديلها، ولم تُطبق أي Migration أو إعداد خدمة.

## الملخص التنفيذي

أظهرت مراجعة التغييرات الحالية وجود قصور في RPC قائمة المحادثات التي تستخدم `SECURITY DEFINER`: كانت تتجاوز RLS ولا تعيد تطبيق قيود توافق الأعمار الموجودة على قراءة الرسائل. عُدّل ملف Migration المحلي لإضافة تلك القيود إلى الرسائل ومعاينات المحادثات وعدّاد غير المقروء.

كما وُجد مسار يسمح لتاريخ ميلاد يرسله المستخدم بترقية فئة حساب موجود من `minor` إلى `adult`. عُدّل RPC وEdge Function لمنع هذه الترقية، وأُعيدت أهلية التسجيل المحلية إلى 13+ مع الحفاظ على فصل فئتي `minor` و`adult`. **يبقى تاريخ الميلاد تصريحاً ذاتياً، وليس إثباتاً موثوقاً للعمر**؛ لذلك لا يمكن ضمان أن المستخدم لم يقدّم تاريخاً مختلقاً، خصوصاً عند إنشاء الحساب. يتطلب ذلك مزود تحقق عمري معتمداً أو قراراً موثقاً من مالك التطبيق.

عُطّل Android Backup محلياً لمنع استعادة جلسة التطبيق من النسخ الاحتياطي. وأُصلحت مجموعة من ثغرات التبعيات عبر تحديثات متوافقة؛ بقي تنبيه High واحد لتبعية `tar` انتقالية تابعة لأداة Capacitor.

**التقييم التقديري:** المخاطر في الشيفرة المحلية انخفضت من **High** إلى **Moderate**، لكنها ليست شهادة أمنية ولا تعني الجاهزية للإنتاج. مخاطر Production غير محسومة لأن قاعدة البيانات الحية لم تُفحص ولم تُطبق عليها التغييرات.

## النتائج

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟠 HIGH | `supabase/migrations/20261212000100_fix_messenger_rpc_return_types.sql` | 73-75, 117-119 | RPC بصلاحية `SECURITY DEFINER` كانت تتجاوز RLS ولا تطبق شروط توافق الأعمار على معاينات المحادثات وعدّاد غير المقروء؛ أضيفت الشروط محلياً، لكن Migration لم تُطبق على Production. | 8/10 |
| 2 | 🟡 MEDIUM | `supabase/migrations/20261208000100_verify_my_age_rpc.sql`؛ المعالجة في `20261214000100_set_minimum_age_13_and_preserve_age_groups.sql` | 20-40؛ والمعالجة 38-95 | RPC قديمة كانت تسمح لتاريخ ميلاد مُدخل ذاتياً بترقية حساب موجود إلى `adult`. عُدّل المسار المحلي لمنع ترقية حساب قائم من `minor` إلى `adult`. لا يزال العمر عند التسجيل تصريحاً ذاتياً ويمكن تزويره. | 9/10 |
| 3 | 🟡 MEDIUM | `android/app/src/main/AndroidManifest.xml` | 5 | Android Backup كان مفعّلاً، ما قد يسمح باستعادة بيانات جلسة WebView بحسب الجهاز وإصدار Android. عُطّل النسخ الاحتياطي محلياً؛ لم يُختبر استرجاع جهاز فعلي. | 8/10 |
| 4 | 🟠 HIGH | `package-lock.json` (`node_modules/tar`) | 4243-4245 | النسخة الانتقالية `tar@7.5.24` مشمولة بنطاقات تنبيهات npm الأمنية. لا يوجد دليل على مسار استغلال ضمن مستخدمي التطبيق؛ التبعية مرتبطة بأداة Capacitor/البناء. لم تُفرض ترقية كبرى غير متوافقة. | 10/10 لوجود النسخة المتأثرة؛ قابلية الاستغلال عبر التطبيق غير مثبتة |
| 5 | ⚪ LOW | `android/app/google-services.json` | — | يحتوي إعداد Firebase على قيمة بصيغة API key عامة. ليست بحد ذاتها مفتاح خدمة سرياً، لكن لم يمكن التحقق من قيود المفتاح أو قواعد Firebase من دون وصول المالك إلى إعدادات الخدمة. | 7/10 |

### تفاصيل التغييرات الأمنية

- أضيفت شروط `age_users_compatible` و`is_age_compatible_with` إلى استعلام المحادثات واستعلام الرسائل غير المقروءة في الـRPC المحلي. أضيف فحص مسبق يتأكد من وجود دوال حماية الأعمار قبل استبدال RPC.
- أُنشئت Migration محلية جديدة تعيد حد التسجيل إلى 13+، وتحافظ على `minor` و`adult` كمجموعتين منفصلتين. RPC التحقق وEdge Function لا يرفعان حساباً قائماً من `minor` إلى `adult` بناءً على تاريخ ميلاد جديد.
- تغيرت بوابة العمر ورسائلها والترجمة إلى 13+، مع اختبار حدود العمر وتاريخ الميلاد. وثائق الجاهزية توضح أن التصنيف 13+ المطلوب لا يعني أن المحتوى أو UGC اجتاز مراجعة السلامة.
- `android:allowBackup` أصبح `false`.
- نفذ `npm audit fix` تحديثات ضمن نطاقات التبعيات الحالية. لم تتغير إعدادات خدمة أو أسرار أو ملفات `package.json` نتيجة أمر الإصلاح.

## مراجعة البنية والسطح الأمني

- **الواجهة:** React/Vite SPA مع React Router، ويُعبّأ تطبيق Android عبر Capacitor.
- **الخلفية:** Supabase Auth وPostgREST/RPC وRLS وStorage وRealtime، إضافة إلى Edge Functions وواجهات API.
- **النشر والإعداد:** إعدادات Vercel وCapacitor وAndroid موجودة محلياً. لم تُفحص إعدادات حسابات الخدمات أو Production.
- **Auth والجلسات:** واجهة العميل تستخدم مفتاح Supabase العام، وتخزن جلسة Supabase محلياً. تم تعطيل Android Backup، لكن لم يُختبر سلوك الاستعادة على جهاز.
- **RLS وRPC:** مراجعة الملفات المحلية أظهرت وجود سياسات عزل حسب العمر والحظر، لكن RPC ذات صلاحية `SECURITY DEFINER` تحتاج تطبيق شروطها صراحةً. إصلاح RPC المحادثات موجود في Migration محلية فقط.
- **Edge Functions:** لم يُعثر على مفتاح خاص PEM مضمن في شيفرة `send-push-notification`؛ التطابق كان كوداً لمعالجة PEM. أسماء مفاتيح Firebase وSupabase تُقرأ من متغيرات البيئة، ولم تُقرأ أو تُطبع أي قيمة سرية.
- **Firebase:** `google-services.json` يحتوي قيمة إعداد عامة من نوع API key. لم يتم التحقق من تقييدها على تطبيق/واجهات بعينها أو من قواعد Firebase الحية.
- **XSS/CSRF والرفع وRealtime:** لم يظهر في المراجعة الساكنة دليل مؤكد على ثغرة إضافية ضمن هذه الفئات. هذا لا يغني عن اختبارات ديناميكية، أو فحص قواعد Storage وRealtime في بيئة Staging.

## التبعيات

قبل التحديث أظهر `npm audit --omit=dev` ستة تنبيهات: Critical واحد، وHigh أربعة، وLow واحد. بعد `npm audit fix` وإعادة الفحص بقي:

- **تنبيه High واحد:** `tar@7.5.24`، تبعية انتقالية ضمن أدوات البناء. معالجة ذلك عبر إجبار ترقية كبرى إلى `tar` 8 لم تُنفذ لأن توافق Capacitor معها غير مثبت.
- اختفت تنبيهات `cross-spawn` و`minimatch` و`react-router` و`ws` التي ظهرت في الفحص الأول بعد تحديث lockfile.
- لا يعني غياب تنبيه npm أن التطبيق خالٍ من الثغرات؛ لم تُختبر قابلية استغلال التبعيات عبر التطبيق.

## الملفات التي تغيرت في هذه الجولة

- `src/lib/ageEligibility.ts` و`src/pages/AuthEntryPage.tsx`: حد أهلية التسجيل 13+.
- `src/i18n/auth.ts` و`src/components/AgeVerificationGate.tsx`: نصوص ورسائل 13+ وقبول فئتي العمر المسموحتين، مع عدم فتح البوابة عند حالة حظر.
- `supabase/functions/verify-age/index.ts`: تصنيف 13–17 كـ`minor` ومنع Edge Function من ترقية حساب موجود من `minor` إلى `adult`.
- `supabase/migrations/20261214000100_set_minimum_age_13_and_preserve_age_groups.sql`: تعريف التسجيل والتحقق وحالة العمر محلياً، دون تغيير بيانات موجودة أو إنشاء جداول.
- `supabase/migrations/20261212000100_fix_messenger_rpc_return_types.sql`: إضافة فحوص توافق الأعمار إلى استعلامات RPC.
- `android/app/src/main/AndroidManifest.xml`: تعطيل Android Backup.
- `docs/GOOGLE_PLAY_RELEASE_READINESS.md`: تحديث وصف الجمهور المستهدف إلى 13+ مع التنبيه إلى مراجعة المحتوى وUGC.
- `tests/profileAndMessageReliability.test.ts`: اختبارات حدود 13+، ومنع ترقية فئة الحساب، ونسخ Android الاحتياطي، وعقد RPC.
- `package-lock.json`: تحديثات إصلاح التبعيات المتوافقة.

## مراجعة التغييرات الموجودة مسبقاً

في بداية هذه الجولة كان هناك **39 مساراً متغيراً** (33 متتبعاً و6 غير متتبعة)، وليس 24. بعد الإصلاحات المحلية أصبح العدد **45 مساراً** (38 متتبعاً و7 غير متتبعة) قبل إضافة هذا التقرير. راجع وكيل المراجعة الأمنية الفرق الموجود قبل الإصلاح، بما فيه تغييرات التنقل والـFeed والملف الشخصي وMessenger وإزالة ميزات Avatar. لم أتراجع عن تلك التغييرات أو أحذف ميزات إضافية. التعديلات أعلاه أضيفت فوق التغييرات المحلية القائمة؛ التقرير نفسه مسار إضافي.

توزيع المسارات الـ45 بعد الإصلاح المحلي، بحسب الغرض الظاهر من الفرق:

- **Android والتجهيزات والوثائق:** `README.md` و`android/app/capacitor.build.gradle` و`android/app/src/main/AndroidManifest.xml` و`android/capacitor.settings.gradle` و`package.json` و`package-lock.json` و`docs/GOOGLE_PLAY_RELEASE_READINESS.md` — تجهيز Capacitor/Android، إعدادات الإصدار والتبعيات، ومعلومات الجاهزية. تعديل Backup والتصنيف العمري في هذه الجولة موضحان أعلاه.
- **التطبيق والتنقل:** `src/App.tsx` و`src/components/MessengerNavigation.tsx` و`src/components/MobileNav.tsx` و`src/components/Navbar.tsx` و`src/lib/messengerNavigation.ts` — اختيار شريط تنقل واحد، مسارات الصفحات والرجوع إلى Home.
- **Feed والملف الشخصي والمظهر:** `src/components/PostCard.tsx` و`src/components/StoriesStrip.tsx` و`src/components/icons/BrandIcons.tsx` و`src/context/ThemeContext.tsx` و`src/index.css` و`src/pages/FeedPage.tsx` و`tailwind.config.js` و`src/pages/ProfilePage.tsx` و`src/pages/SearchPage.tsx` و`src/pages/ProfileFollowListPage.tsx` — تحديث مظهر الصفحات والقصص، البحث وقوائم المتابعين.
- **Auth والعمر وإعداد Supabase:** `src/context/AuthContext.tsx` و`src/components/AgeVerificationGate.tsx` و`src/i18n/auth.ts` و`src/lib/ageEligibility.ts` و`src/lib/i18n.ts` و`src/lib/supabase.ts` و`src/pages/AuthEntryPage.tsx` و`supabase/functions/verify-age/index.ts` و`supabase/migrations/20261208000100_verify_my_age_rpc.sql` و`supabase/migrations/20261214000100_set_minimum_age_13_and_preserve_age_groups.sql` — التسجيل والجلسات وتحديد فئة العمر؛ التعديل المحلي إلى 13+ ومنع ترقية حساب قائم موضح أعلاه.
- **Messenger:** `src/context/MessagesContext.tsx` و`src/pages/ChatPage.tsx` و`src/lib/messengerQuery.ts` و`supabase/migrations/20261209000100_repair_messenger_conversations.sql` و`supabase/migrations/20261212000100_fix_messenger_rpc_return_types.sql` — تحميل المحادثات والرسائل، مسارات RPC ومعالجة الأخطاء؛ إضافة حماية توافق العمر موضحة أعلاه.
- **إزالة/تعطيل مسار Avatar:** المحذوفة `src/lib/avatarClient.ts` و`src/pages/AvatarOnboardingPage.tsx` و`src/pages/AvatarStudioPage.tsx` و`supabase/functions/generate-avatar/index.ts`، إضافة إلى `src/lib/featureFlags.ts` و`src/lib/profileAvatarStorage.ts` — التغييرات السابقة عطلت/أزالت مسار Avatar؛ لم أعد هذه الميزة أو أوسع حذفها.
- **الاختبارات:** `tests/featureFlags.test.ts` و`tests/profileAndMessageReliability.test.ts` — اختبارات الميزات والتنقل وMessenger والعمر؛ أضيفت اختبارات حدود 13+ والحماية من ترقية العمر وAndroid Backup.

## الاختبارات والقيود

- `npm run typecheck`: نجح.
- `npm run lint`: نجح.
- `npm test`: نجح، **55/55**.
- `npm run build`: نجح.
- `npx cap sync android`: نجح.
- `npm audit --omit=dev --audit-level=low`: بقي تنبيه High واحد لـ`tar`.
- `git diff --check` للملفات المعدّلة في هذه الجولة: نجح. الفحص الكامل للشجرة أظهر مسافات زائدة في `src/App.tsx` ضمن تغيير سابق غير متعلق بهذه الجولة؛ لم أعدّله.
- فحص الأنماط الشائعة للأسرار في ملفات المصدر لم يجد PEM خاصاً مضمنًا. لم تُعرض قيم المفاتيح. القيمة ذات صيغة Firebase API key في ملف الإعداد عوملت كإعداد عام، مع بقاء قيود Firebase غير متحققة.
- لم يُبنَ APK: Gradle wrapper موجود، لكن `JAVA_HOME` وJava غير متاحين في البيئة.
- لم يُختبر SQL على PostgreSQL محلي أو Production؛ Docker daemon غير متاح، ولم يُستخدم Supabase Production.
- لم تُجرَ اختبارات حسابين حقيقيين للرسائل أو استعادة Android من Backup.

## المخاطر المتبقية وخطة العمل

1. راجع الـMigrations `20261212000100` و`20261214000100`، ثم طبقهما على Staging أولاً بموافقة مالك المشروع؛ اختبر محادثة ورسالة وعدّاداً بين حسابين من فئتي عمر مختلفتين، وتأكد من منع التسريب.
2. احسم طريقة موثوقة للتحقق من العمر. تاريخ الميلاد الذاتي غير موثوق، وقد يظل من الممكن تقديم تاريخ مختلق عند إنشاء الحساب؛ لا تُعلن تحققاً فعلياً حتى توفر مساراً موثوقاً.
3. راجع ملاءمة المحتوى وUGC وسياسة الإشراف لفئة 13+ قبل تغيير أي تصنيف رسمي في المتاجر. لم تتغير تصنيفات Play أو App Store أو إعدادات خدمات خارجية.
4. قيّم ترقية `tar` إلى إصدار مصحح مع دعم Capacitor واختبارات build/sync قبل تغيير override أو فرض إصدار رئيسي.
5. تحقق من قيود Firebase API key وقواعد Firebase وSupabase RLS/Storage/Realtime من حساب المالك، على Staging أو عبر استعلامات قراءة فقط.
6. نفذ اختبار استعادة Android على جهاز فعلي للتأكد من عدم استعادة جلسة مصادقة.

## القرار

**الحالة المحلية:** أفضل من السابق، لكنها لا تزال تحمل تنبيهاً High لتبعية بناء، ومخاطر عمر ذاتي الإقرار، وSQL غير مختبر على قاعدة فعلية.
**Production:** غير معتمد بهذه المراجعة. يلزم تطبيق واختبار الـMigrations بموافقة المالك، ومراجعة محتوى 13+ وFirebase/سياسات قاعدة البيانات الحية.
**الإجراءات:** لم أنفذ Commit أو Push أو Deploy، ولم أطبق Migration أو أغير بيانات أو إعدادات Production.
