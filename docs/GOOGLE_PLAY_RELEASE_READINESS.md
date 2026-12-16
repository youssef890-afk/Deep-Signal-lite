# Deep-Signal Lite — Google Play Release Readiness

**Checked:** 24 November 2026  
**Status:** Not ready to submit yet.  
**Scope:** Local Lite repository only. Production Supabase and Play Console were not changed or verified.
**Target audience:** 13+ (requested by the app owner; content and UGC safety still require review before store classification).

This checklist records repository evidence and release blockers. It does not claim legal, policy, or production approval.

## Verified in the repository

- Android package: `com.deep_signal.lite` in `capacitor.config.ts` and `android/app/build.gradle`.
- `minSdkVersion = 24`, `compileSdkVersion = 36`, and `targetSdkVersion = 36` in `android/variables.gradle`. API 36 meets the current API-level requirement for new Play apps and updates submitted from 31 August 2026. See [Google Play target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878).
- Android release enables code shrinking and resource shrinking.
- The release build now supports an upload-key signing configuration and fails `bundleRelease` / `packageRelease` if signing credentials or the keystore file are missing. No local keystore file was found. Configure these protected Gradle properties or environment variables: `DEEP_SIGNAL_UPLOAD_KEYSTORE`, `DEEP_SIGNAL_UPLOAD_STORE_PASSWORD`, `DEEP_SIGNAL_UPLOAD_KEY_ALIAS`, and `DEEP_SIGNAL_UPLOAD_KEY_PASSWORD`. Do not commit a key or passwords. Use Play App Signing. See [Android app signing](https://developer.android.com/studio/publish/app-signing).
- Android version is `versionCode 1` / `versionName 1.0`; confirm this is the first Play submission. Every later upload needs a new version code.
- `/terms` now shows translated community rules, and Settings links to the Terms and Privacy routes. The `/privacy` route remains a placeholder; complete privacy details still need owner/provider/retention information and legal review before release.
- The account deletion dialog in `src/pages/SettingsPage.tsx` is explicitly disabled. No account-deletion Edge Function or `auth.admin.deleteUser` implementation was found locally.
- Stories depend on the local draft migration `20261124000200_follower_stories.sql`. The Supabase Table Editor screenshot supplied in this thread does not show `stories` or `story_views`; the app now identifies a missing table and disables story uploads instead of showing a generic error. Story creation and viewing remain unavailable until the migration and private Storage bucket/policies are verified in staging and deliberately deployed.
- Profile safety actions support reporting a user and blocking. Post cards now expose report/block actions for other users' posts. These UI paths still need staging checks against the actual production-equivalent RLS policies and a staffed moderation process.
- Authenticated app access is now gated by explicit community-rules acceptance. The accepted rules version and timestamp are recorded in Supabase Auth `user_metadata`; this is an acknowledgement record, not an authorization control. The policy page and acceptance flow still need staging verification.
- Sign-up requires a self-declared birth date and rejects users younger than 13 in both the client UI and the local database signup trigger. This is not proof of age: a user can submit a fabricated birth date. Review content and UGC safety for a 13+ audience, and use an approved age-assurance provider if stronger age verification is required.
- The app manifest requests Internet, Camera, and Record Audio permissions. Verify the in-app disclosure and Data safety answers against the actual avatar, room, call, AI, and upload flows.
- `google-services.json` and local Android signing-key files are absent. Push notifications will not work through the Google Services setup until configured; this is not itself a submission blocker if push is not advertised.

## Submission blockers

### P0 — Account deletion

Google Play requires an in-app deletion path and a public web resource that lets users request deletion of the account and associated data. The current UI says deletion is unavailable, and there is no local server-side deletion implementation. Do not replace this with a client-side Auth deletion attempt: it would be unsafe and cannot remove all associated records reliably.

Before release, implement and test a server-authorized deletion workflow, provide the external request URL, define any legally required retention exceptions, and complete the Play Console data-deletion answers. See [Google Play account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111).

### P0 — Publish real Terms and Privacy pages

Replace the placeholder pages with reviewed, accurate text and host them at stable public URLs. The text must name the developer or app, explain data collection and sharing (including Supabase, AI providers, LiveKit, camera/microphone and media uploads), retention and deletion, and give a working support contact. These details must be confirmed against the deployed service and Play Console declarations; do not infer them from local code alone.

### P0 — Release signing and Android bundle

Create and protect an upload key, add it to the release environment, and build a signed Android App Bundle (`.aab`). Keep the private key and passwords out of Git and chat. Play Console must enroll the app in Play App Signing. The local debug APK build succeeded. A signed release bundle still requires the app owner's upload keystore and protected signing values; no key was generated or read during this work. A local preflight confirmed the release signing guard refuses to run without those values.

### P1 — UGC consent and moderation

Before users can post or upload UGC, present and record acceptance of the real Terms / user policy. Confirm the report and block paths work for posts, profiles, and direct interactions; test submission, moderator access, action, and appeal/escalation procedures. Google Play's [UGC policy](https://support.google.com/googleplay/android-developer/answer/18265346) requires terms acceptance, moderation, and in-app reporting/blocking for publicly accessible social UGC.

### P1 — Play Console declarations and review materials

Complete these with accurate information in the developer-owned Play Console:

- Data safety and account/data deletion declarations.
- Target audience and age/content rating, with appropriate UGC safeguards.
- App access instructions and a review account that remains usable during review.
- Store description, screenshots, feature graphic, app icon, support email, and public privacy/deletion URLs.
- Android developer verification and package registration for the developer account.
- Confirm the package name is available to or registered for the intended developer account before release.

### P2 — Release hardening and device QA

- Decide whether Android backup should include app data. The manifest currently sets `allowBackup="true"`; review this against locally persisted authentication and cached data before shipping.
- Test the signed release bundle on Android 7/API 24, current Android, narrow and large screens, camera/microphone permission denial and grant, account recovery, offline startup, media uploads, private messages, reports/blocks, and account deletion.
- Test with a production-equivalent staging project first. Do not apply local draft migrations to production as part of this checklist.
- Confirm the Settings “Contact” and “Rate app” actions after the support address and Play listing URL exist.

## Build checks already run

- `npm run typecheck`: passed.
- `npm run build`: passed; Vite reports that `DEEP_SIGNAL_VERCEL_DOMAIN` is unset for the local `/api` proxy.
- ESLint: passed with zero errors and zero warnings after making the audio cleanup use the effect's captured Maps.
- `npm test`: the Node test runner failed to spawn child processes (`EPERM`) in this environment. Running the five test files directly passed all 21 tests.
- `npx cap copy android` synced the latest built web app into the local Capacitor Android project.
- Android `:app:assembleDebug --offline`: Gradle build succeeded with the latest synced assets. `:app:verifyReleaseSigning` correctly stops and names the four missing protected settings. The full `:app:bundleRelease --offline` task could not finish because `com.android.tools.lint:lint-gradle:32.5.2` is not cached; an online dependency resolution or populated Gradle cache is needed for a complete AAB build.

## Ready-to-submit decision

**Do not submit this repository build to Google Play yet.** The highest-risk gaps are the disabled account deletion flow, placeholder privacy page, missing public support/contact and deletion URLs, and unconfigured release signing. Production RLS, deployed Edge Functions, Play Console declarations, and the signed `.aab` still need verification by the app owner on staging and in their developer account.
