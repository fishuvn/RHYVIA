# ADR-0007: Crash-Reporting & Diagnostics Posture (Zero-SDK Retention)

- **Status:** Accepted (`M7.9` — Pre-Release Readiness)
- **Date:** 2026-12-02
- **Scope:** RHYVIA Web (`fishuvn/RHYVIA`), Android (`fishuvn/rhyvia-android`), Apple (`fishuvn/rhyvia-apple`)

---

## 1. Decision

RHYVIA **retains its zero-crash-reporting-SDK posture** for M7.9 and initial launch. No third-party crash-reporting, session-replay, analytics, or telemetry SDK (such as Sentry, Crashlytics, Bugsnag, or Datadog) is added or initialized.

Diagnostics rely strictly on OS-native, user-controlled platform tooling (Google Play Console Android Vitals and Apple Xcode Organizer / App Store Connect crash reports), which require zero embedded third-party SDKs and zero extra network endpoints.

Any future integration of a third-party crash-reporting SDK requires a **separate explicit approval**.

---

## 2. Rationale & Trade-Off Analysis

### Privacy & Data Minimization
- Embedding a third-party crash SDK introduces an external data processor, additional sub-processor disclosures in Privacy Policy / App Store Privacy Nutrition Labels / Google Play Data Safety, and extra supply-chain surface.
- Keeping zero third-party diagnostic SDKs guarantees that **no** automatic diagnostic payloads leave the device to third-party servers.

### Risk of Sensitive Data Leakage in Crash Payloads
- Raw stack traces, breadcrumbs, HTTP request metadata, and memory snapshots from third-party crash SDKs routinely risk capturing:
  - **User-generated content** (draft forum posts, problem-report text, abuse-report details).
  - **Account & session identifiers** (Supabase user UUIDs, email strings, `Authorization` headers, or OAuth callback parameters if URL scrubbing fails).
  - **Location data** (transient `(lat, lng)` coordinates passed to `/api/venues/nearby` or geocoder queries).
- Retaining zero SDK eliminates this accidental leakage vector entirely at launch.

### Operational Benefits vs. Trade-Offs
- **Benefits:** Zero third-party egress, simpler privacy/store compliance, smaller binary size, zero extra JNI/native `.so` binaries on Android (preserving 16 KB ELF alignment margin), and zero extra `PrivacyInfo.xcprivacy` data-collection declarations on Apple.
- **Trade-offs:** No real-time non-fatal error aggregation or custom breadcrumb trails across devices; crash visibility depends on users opting in to OS-level crash sharing via Android / iOS system settings and delayed reporting in Play Console / Xcode Organizer.

### Opt-In vs. Opt-Out Implications
- OS-native crash sharing is already governed by system-level user consent in Android and iOS.
- If a third-party SDK is ever evaluated post-launch, it must default to **explicit opt-in** (disabled until user consent), scrub all PII/UGC/URLs/coordinates before serialization, and never transmit device ad IDs (`IDFA`/`AAID`).

### Data Residency, Retention & Deletion Considerations
- Under the zero-SDK posture, RHYVIA stores zero third-party crash archives and has no external crash-log deletion obligations during `POST /functions/v1/account-delete`.
- Any future SDK proposal must specify EU/regional data residency, bounded retention (e.g., `<= 30`–`90` days), and complete decoupling from persistent user identifiers so account deletion requires zero manual third-party purge.

---

## 3. Launch Recommendation

Keep the **zero-crash-reporting-SDK** posture through initial release. Monitor OS-native Play Vitals and Xcode Organizer crash metrics first; revisit third-party crash reporting only if production crash volume cannot be triaged with OS-native symbols and only after a separate security/privacy approval.
