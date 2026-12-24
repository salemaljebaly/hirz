# تطبيقات الموبايل

يحفظ Hirz ما يوقّع تطبيقاتك: ملف keystore الخاص بـ Android، وشهادة iOS وملفات provisioning الخاصة به، ومفاتيح المتاجر. تحصل عليها عملية البناء أثناء عملها، وعندما تنتهي تختفي من الحاسوب.

الملفات مشفّرة مثل كل سر، والقواعد نفسها تحدد من يجوز له قراءتها.

## Android

نفّذ هذا مرة واحدة، في مجلد تطبيق [مربوط](README.md#3-start-your-app-with-the-secrets) بمشروع:

```sh
hirz mobile add android/key.properties
hirz mobile setup
```

- يقرأ الأمر الأول `key.properties` ويجلب ملف keystore وكلمات مروره واسم المفتاح. وإذا لم يوجد هذا الملف فاذكر ملف keystore نفسه: `hirz mobile add upload.jks`. وسيسألك عن كلمة المرور.
- يضيف الثاني سطرًا واحدًا إلى بناء Gradle، وملفًا صغيرًا بجانبه. ضع الاثنين في Git، فليس فيهما سر. ويظل البناء بلا Hirz يعمل كما كان.

احذف `key.properties` وملف keystore من حاسوبك بعد أن ينجح أول بناء.

ثم ضع `hirz mobile run --` قبل أمر البناء الذي تعرفه:

```sh
hirz mobile run -- flutter build appbundle
```

والأمر نفسه مع `flutter run --release` و`./gradlew bundleRelease` و`bundle exec fastlane beta`.

يحتاج التطبيق الذي لم يُنشر في أي متجر إلى ملف keystore جديد. هذا الأمر يصنع واحدًا، ولا يحتاج أحد إلى معرفة كلمة مروره:

```sh
hirz mobile new --owner "Harbor Coffee" --path /new-app
```

أما التطبيق الموجود في Google Play فيجب أن يستمر بملف keystore الذي لديه.

## iOS

صدّر الشهادة مع مفتاحها الخاص من Keychain Access كملف `.p12`. ونزّل ملف provisioning من Apple، وملفًا آخر لكل إضافة (extension). ثم أحضرها كلها معًا:

```sh
hirz mobile add distribution.p12 Shop.mobileprovision ShopWidget.mobileprovision
```

على جهاز Mac فيه Xcode:

```sh
hirz mobile run -- flutter build ipa
```

أثناء البناء تكون الشهادة في keychain خاصة بها، وملفات provisioning حيث يبحث عنها Xcode، ويحصل كل target على ملف الـ bundle id الخاص به. لا تغيّر شيئًا في مشروع Xcode، ولا تُمس سلسلة مفاتيح الدخول لديك. والبناء للمحاكي لا يحتاج إلى أي من هذا ويعمل بدونه.

والملف الذي يصلح لعدة تطبيقات، مثل `com.example.*`، يُستعمل لكل تطبيق وإضافة ليس لهما ملف خاص.

يفعل `hirz mobile run` الشيء نفسه مع `xcodebuild` وfastlane. وإعدادات التغليف في الملف الذي يسمّيه `$HIRZ_EXPORT_OPTIONS`، ويجده fastlane وحده.

### دع Hirz يجلبها من Apple

مع مفتاح App Store Connect لا يحتاج أحد إلى تصدير شيء أو تنزيله. أحضر المفتاح مرة واحدة. وإذا كان لدى fastlane أصلًا فهو في ملف `.env` الخاص به:

```sh
hirz mobile add ios/fastlane/.env
```

وبلا fastlane أحضر ملف `.p8` كما هو مشروح [أدناه](#send-it-to-the-stores). ويجب أن يكون مفتاح فريق، لأن Apple لا تتيح لمفتاح شخص واحد الوصول إلى الشهادات. ودور **Admin** يستطيع كل شيء هنا. ثم اسأل عما ينقص:

```sh
hirz mobile apple --app com.example.shop --app com.example.shop.widget
```

هذا الأمر ينظر فقط، هنا وعند Apple. ويذكر ما هو سليم، وما هو ناقص، وما سينتهي خلال أقل من 30 يومًا. ومع `--yes` ينفّذ ذلك بالضبط:

- ينشئ شهادة، ولا يغادر مفتاحها الخاص Hirz أبدًا.
- يأخذ ملف provisioning موجودًا عند Apple إذا كان مناسبًا. وإذا لم يوجد أنشأ واحدًا.
- إذا كان لدى الفريق شهادات سليمة ليست في Hirz ذكر ذلك، ولا ينشئ أخرى إلا مع `--new-certificate`. تسمح Apple بعدد قليل من كل نوع ولا تعطي أحدًا مفاتيحها الخاصة، فاسأل الفريق أولًا عن ملف `.p12`.
- لا يحذف ولا يلغي شيئًا عند Apple أبدًا. وإذا بلغ الفريق الحد الذي تسمح به Apple رفضت الطلب، وتقرر أنت هناك أي شهادة تُزال.

ولاحقًا يكون `hirz mobile apple --yes` هو التجديد كله، فهو يعرف التطبيقات من ملفاتها. ولا يفعله Hirz من نفسه: يُبلَّغ المسؤولون في الوقت المناسب، ويبدؤه أحدهم. وهو في لوحة التحكم **التجديد من Apple**.

في مسار يحتاج إلى [موافقة](access.md) تصنع Apple الملفات فورًا، ولا تُستعمل إلا بعد أن يوافق أحد.

ولهواتف المجرّبين حدد النوع والأجهزة الجديدة. ولكل نوع آخر من البناء مجلد خاص به:

```sh
hirz mobile add ios/fastlane/.env --path /testers
hirz mobile apple --path /testers --kind ad-hoc --app com.example.shop --device "Phone of Sam=00008110-000A1C2E3F80801E"
```

الملف الذي ينقصه جهاز من أجهزة الفريق يُصنع من جديد. فكّر قبل أن تضيف جهازًا: لا تسمح Apple للفريق بإزالة جهاز إلا مرة في السنة. أما التطبيقات التي توزعها شركة على موظفيها فقط فيجب تجديدها عند Apple.

### الانتقال من fastlane match

```sh
hirz mobile match git@github.com:example/certificates.git --app com.example.shop
```

يفتح هذا المستودع بكلمة مرور match ويعرض ما وجده. ومع `--yes` يجلب الشهادة ومفتاحها وملفات provisioning التابعة لها. ويبقى المستودع كما هو، فتظل الطريقة القديمة تعمل حتى تزيلها. وفي مجلد ضُبطت فيه `MATCH_GIT_URL` و`MATCH_GIT_BRANCH` و`MATCH_PASSWORD` يكفي `hirz mobile match`. وإذا كان المستودع في تخزين آخر فاذكر مجلدًا فيه ملفاته.

جُرّب بناء نسخة نهائية لـ Android على جهاز Mac. أما iOS فجُرّبت هناك سلسلة المفاتيح وإعدادات Xcode، ولم يُجرَّب بناء بشهادة من Apple. وجُرّب `hirz mobile apple` مع فريق حقيقي حتى مرحلة الخطة. وما يصنعه جُرّب على بديل محاكٍ فقط.

## قيم لتطبيق Flutter

يجب أن يكون عنوان ما أو اسم البيئة داخل التطبيق نفسه. حدد ما يدخل فيه مرة واحدة، في مجلد التطبيق:

```sh
hirz mobile define API_BASE_URL MAPS_KEY
```

تُكتب الأسماء في `.hirz.json`. ضعه في Git ليبني الجميع بالأسماء نفسها. بعدها يعطي كل `hirz mobile run -- flutter …` التطبيق قيم بيئته، ويقرؤها Dart كالمعتاد:

```text
const api = String.fromEnvironment('API_BASE_URL');
```

**كل من لديه التطبيق يستطيع قراءة هذه القيم.** لذلك لا يعطيه Hirz إلا الأسماء التي في هذه القائمة، ولا يعطيه أبدًا ملفًا أو شيئًا يوقّع التطبيق. كلمة المرور ومفتاح الخادم ليس مكانهما داخل تطبيق. والاسم الذي في القائمة بلا قيمة يوقف البناء.

ولبناء واحد فقط استعمل `--define NAME`. وfastlane يشغّل flutter بنفسه، فمرّر الملف هناك: `--dart-define-from-file=#{ENV["HIRZ_DART_DEFINES"]}`.

## أرسله إلى المتاجر

أحضر مفتاح المتجر أيضًا:

```sh
hirz mobile add play-account.json
hirz mobile add AuthKey_2X9R4HXF34.p8 --issuer 69a6de70-0000-47e3-e053-5b8c7c11a4d1
```

- الأول مفتاح JSON لحساب خدمة في Google يجوز له الرفع إلى Google Play.
- الثاني مفتاح App Store Connect. ويظهر الـ issuer هناك تحت **Users and Access** ثم **Integrations**.

يجد fastlane الاثنين بالأسماء التي يعرفها، فلا تحتاج `upload_to_play_store` و`upload_to_testflight` و`deliver` إلى أي إعداد:

```sh
hirz mobile run -- bundle exec fastlane beta
```

## انظر ما الموجود

```sh
hirz mobile
```

يعرض باسم من التطبيق، وإلى متى، وما الذي قد يتعثر فيه البناء: كلمة مرور خاطئة، أو ملف صُنع لشهادة أخرى، أو شيء انتهى. ويفشل الأمر إذا كان البناء سيفشل، فتستطيع عملية البناء أن تسأل قبل أن تبدأ.

وهذا في لوحة التحكم **تطبيقات الموبايل**. وفيها أيضًا تفلت الملفات، وتنسخ البصمات التي تطلبها Google وApple.

يُبلَّغ مسؤولو المشروع قبل انتهاء شهادة أو ملف بـ 30 و14 و7 أيام ويوم واحد، ومرة أخرى عند انتهائه. ويختار المشروع [أيامًا أخرى](certificates.md) لنوعي الشهادات معًا.

## عدة تطبيقات وعدة بيئات

لكل تطبيق مجلد. أعطِ كلًا منها مجلده باستعمال `--path`:

```sh
hirz mobile add driver.jks --path /driver --password-stdin < driver-password.txt
hirz mobile --path /driver
```

- ما تشترك فيه التطبيقات، كشهادة الفريق، يبقى في مجلد واحد. و[تستورده](secrets.md#folders-and-imports) البقية.
- ضع شهادة التطوير في بيئة وشهادة المتاجر في بيئة أخرى. عندها يستطيع المطوّر تشغيل التطبيق على هاتف ولا يستطيع إصدار نسخة نهائية.

## في عملية البناء

تدخل عملية البناء [برمز مهمتها](ci.md)، فلا يوجد ملف keystore في إعدادات المستودع:

```yaml
permissions: { id-token: write, contents: read }
env:
  HIRZ_URL: https://hirz.example.com
  HIRZ_SIGN_IN: oidc
  HIRZ_MACHINE: 0198c6a2-0000-7000-8000-000000000000
steps:
  - uses: actions/checkout@v6
  - run: |
      curl -fsSL "$HIRZ_URL/install.sh" | sh
      ~/.hirz/bin/hirz mobile run --project shop --environment prod -- flutter build appbundle
```

واستعمل لـ iOS جهاز بناء عليه macOS.

## الأسماء

يكتب `hirz mobile add` أسرارًا عادية. ويمكنك كتابتها بنفسك أيضًا باستعمال [`hirz set --file`](secrets.md#a-secret-that-is-a-file).

| الاسم                                          | ما هو                                |
| --------------------------------------------- | ------------------------------------ |
| `ANDROID_KEYSTORE`                            | ملف keystore                         |
| `ANDROID_KEYSTORE_PASSWORD`                   | كلمة مروره                           |
| `ANDROID_KEY_ALIAS` و`ANDROID_KEY_PASSWORD`   | المفتاح الذي فيه، وكلمة مرور المفتاح |
| `PLAY_SERVICE_ACCOUNT`                        | مفتاح Google Play، وهو ملف           |
| `IOS_CERTIFICATE` و`IOS_CERTIFICATE_PASSWORD` | ملف `.p12` وكلمة مروره               |
| `IOS_PROFILE`، وغيره مما يبدأ به              | ملفات provisioning، ملف لكل منها     |
| `APP_STORE_CONNECT_KEY`                       | ملف `.p8`                            |
| `APP_STORE_CONNECT_KEY_ID` و`…_ISSUER_ID`     | أي مفتاح هو، ولمن                    |
