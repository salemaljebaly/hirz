# Mobile apps

Hirz keeps what signs your apps: the keystore of Android, the certificate and the provisioning profiles of iOS, and the keys of the stores. A build gets them while it runs. When it ends they are gone from the computer.

The files are encrypted like every secret, and the same rules say who may read them.

## Android

Do this once, in the folder of an app that is [linked](README.md#3-start-your-app-with-the-secrets) to a project:

```sh
hirz mobile add android/key.properties
hirz mobile setup
```

- The first command reads `key.properties` and brings the keystore, its passwords and the name of the key. Without that file, name the keystore itself: `hirz mobile add upload.jks`. It asks for the password.
- The second adds one line to the Gradle build, and a small file beside it. Put both into Git: they hold no secret. A build without Hirz works as before.

Delete `key.properties` and the keystore from your computer when the first build has worked.

Then put `hirz mobile run --` in front of the build that you know:

```sh
hirz mobile run -- flutter build appbundle
```

It is the same with `flutter run --release`, `./gradlew bundleRelease` and `bundle exec fastlane beta`.

An app that is in no store yet needs a new keystore. This makes one, and nobody has to know its password:

```sh
hirz mobile new --owner "Harbor Coffee" --path /new-app
```

An app that is in Google Play already has to go on with the keystore that it has.

## iOS

Export the certificate from Keychain Access together with its private key, as a `.p12`. Download the provisioning profile from Apple, and one more for each extension. Then bring all of it at once:

```sh
hirz mobile add distribution.p12 Shop.mobileprovision ShopWidget.mobileprovision
```

On a Mac with Xcode:

```sh
hirz mobile run -- flutter build ipa
```

While the build runs, the certificate is in a keychain of its own, the profiles are where Xcode looks for them, and each target gets the profile of its bundle id. You change nothing in the Xcode project. Your login keychain is not touched. The build for a simulator needs none of this and goes on without it.

A profile for several apps, like `com.example.*`, is used for every app and extension that has none of its own.

`hirz mobile run` does the same for `xcodebuild` and fastlane. The settings for packing are in the file that `$HIRZ_EXPORT_OPTIONS` names. fastlane finds them by itself.

### Let Hirz get it from Apple

With a key of App Store Connect, nobody has to export or download anything. Bring the key once. If fastlane has it already, it is in its `.env`:

```sh
hirz mobile add ios/fastlane/.env
```

Without fastlane, bring the `.p8` as [below](#send-it-to-the-stores). It has to be a team key, because Apple gives the key of one person no access to certificates. The role **Admin** may do everything here. Then ask what is missing:

```sh
hirz mobile apple --app com.example.shop --app com.example.shop.widget
```

This only looks, here and at Apple. It says what is good, what is missing, and what ends in less than 30 days. With `--yes` it does exactly that:

- It makes a certificate, and its private key never leaves Hirz.
- It takes a profile that Apple has already and that fits. When there is none, it makes one.
- When the team has good certificates that are not in Hirz, it says so, and makes one more only with `--new-certificate`. Apple allows a few of each kind and gives nobody their private key, so first ask the team for the `.p12`.
- It never deletes or revokes anything at Apple. If the team has as many certificates as Apple allows, Apple refuses, and you decide there which one goes.

Later `hirz mobile apple --yes` is the whole renewal. It knows the apps from their profiles. Hirz does not do it by itself: the administrators are told in time, and one of them starts it. In the dashboard it is **Renew at Apple**.

On a path that needs [an approval](access.md), Apple makes the files at once, and they are used when somebody has said yes.

For phones of testers, name the kind, and the devices that are new. Another kind of build has a folder of its own:

```sh
hirz mobile add ios/fastlane/.env --path /testers
hirz mobile apple --path /testers --kind ad-hoc --app com.example.shop --device "Phone of Sam=00008110-000A1C2E3F80801E"
```

A profile that does not have every device of the team is made again. Think before you add a device: Apple lets a team take one out only once a year. Apps that a company gives only to its own people have to be renewed at Apple.

### Come from fastlane match

```sh
hirz mobile match git@github.com:example/certificates.git --app com.example.shop
```

This opens the repository with the password of match and shows what it found. With `--yes` it brings the certificate with its key, and the profiles that belong to it. The repository stays as it is, so the old way goes on working until you remove it. In a folder where `MATCH_GIT_URL`, `MATCH_GIT_BRANCH` and `MATCH_PASSWORD` are set, `hirz mobile match` is enough. For a repository in another storage, name a folder with its files instead.

A release build was tried on a Mac for Android. For iOS the keychain and the settings of Xcode were tried there, but no build with a certificate from Apple. `hirz mobile apple` was tried with a real team as far as its plan. What it makes was tried only against a stand-in.

## Values for a Flutter app

An address or the name of an environment has to be in the app itself. Name what goes in, once, in the folder of the app:

```sh
hirz mobile define API_BASE_URL MAPS_KEY
```

The names stand in `.hirz.json`. Put that into Git, and everybody builds with the same ones. Each `hirz mobile run -- flutter …` then gives the app the values of its environment, and Dart reads them as usual:

```dart
const api = String.fromEnvironment('API_BASE_URL');
```

**Whoever has the app can read these values.** So Hirz gives it only the names on this list, and never a file or anything that signs the app. A password or the key of a server does not belong into an app. A name on the list that has no value stops the build.

For one build more, use `--define NAME`. fastlane starts flutter itself, so there you pass on the file: `--dart-define-from-file=#{ENV["HIRZ_DART_DEFINES"]}`.

## Send it to the stores

Bring the key of the store as well:

```sh
hirz mobile add play-account.json
hirz mobile add AuthKey_2X9R4HXF34.p8 --issuer 69a6de70-0000-47e3-e053-5b8c7c11a4d1
```

- The first is the JSON key of a Google service account that may upload to Google Play.
- The second is a key of App Store Connect. The issuer is shown there under **Users and Access**, then **Integrations**.

fastlane finds both under the names that it knows, so `upload_to_play_store`, `upload_to_testflight` and `deliver` need no settings:

```sh
hirz mobile run -- bundle exec fastlane beta
```

## See what is there

```sh
hirz mobile
```

It shows whose name is on the app, until when, and what a build would trip over: a wrong password, a profile that was made for another certificate, something that has ended. It fails when a build would fail, so a pipeline can ask before it starts.

In the dashboard this is **Mobile apps**. There you can also drop the files, and copy the fingerprints that Google and Apple ask for.

The administrators of the project hear 30, 14, 7 and 1 days before a certificate or a profile ends, and once more when it has ended. The project chooses [other days](certificates.md) for both kinds of certificates at once.

## Several apps and several environments

One app is one folder. Give each its own with `--path`:

```sh
hirz mobile add driver.jks --path /driver --password-stdin < driver-password.txt
hirz mobile --path /driver
```

- What the apps share, like the certificate of the team, stays in one folder. The others [import](secrets.md#folders-and-imports) it.
- Keep the certificate for development in one environment and the one for the stores in another. Then a developer can start the app on a phone and cannot make a release.

## In a build

A pipeline signs in with [the token of its job](ci.md), so no keystore is in the settings of the repository:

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

For iOS use a runner with macOS.

## The names

`hirz mobile add` writes ordinary secrets. You can also write them yourself with [`hirz set --file`](secrets.md#a-secret-that-is-a-file).

| Name                                          | What it is                                 |
| --------------------------------------------- | ------------------------------------------ |
| `ANDROID_KEYSTORE`                            | The keystore, a file                       |
| `ANDROID_KEYSTORE_PASSWORD`                   | Its password                               |
| `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`   | The key in it, and the password of the key |
| `PLAY_SERVICE_ACCOUNT`                        | The key for Google Play, a file            |
| `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD` | The `.p12`, a file, and its password       |
| `IOS_PROFILE`, and more that begin with it    | The provisioning profiles, a file for each |
| `APP_STORE_CONNECT_KEY`                       | The `.p8`, a file                          |
| `APP_STORE_CONNECT_KEY_ID`, `…_ISSUER_ID`     | Which key it is, and whose                 |
