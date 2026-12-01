# Diagram 08 — Independent Android & Apple CI/CD and Release Pipelines

Shows how `maimap` (backend contracts), `rhyvia-android/`, and `rhyvia-apple/` build, verify, sign, and release independently while honoring shared OpenAPI compatibility and staged store rollouts.

```mermaid
flowchart LR
    subgraph BackendCI["maimap Backend CI (ubuntu-latest)"]
        B_PR["PR: lint + typecheck + vitest (RLS/SQL) + redocly/oasdiff"]
        B_DEP["Deploy Additive SQL Migration & Edge Functions First"]
        B_PR --> B_DEP
    end

    subgraph AndroidCI["rhyvia-android CI/CD (ubuntu-latest)"]
        A_PR["PR: ktlint + detekt + Android Lint + Unit Tests + assembleDebug"]
        A_ELF["ABI & ELF Gate: 4 ABIs + check_elf_alignment.sh (16 KB)"]
        A_REL["Tag android-vX.Y.Z: Ephemeral Keystore -> Signed AAB + Split APKs"]
        A_PLAY["Google Play: Internal -> Closed Beta -> Staged Rollout (10%-100%)"]
        A_HALT["Rollback: Halt Rollout + app_config Flag + Forward Hotfix"]
        A_PR --> A_ELF --> A_REL --> A_PLAY
        A_PLAY -.->|"Crash / ANR Alert"| A_HALT
    end

    subgraph AppleCI["rhyvia-apple CI/CD (GitHub Actions macos-15, Pinned Xcode)"]
        I_PR["PR: SwiftLint + Swift 6 Strict Concurrency + Swift Testing (iPhone & iPad)"]
        I_PRIV["Policy Gate: PrivacyInfo.xcprivacy + Info.plist + rhyvia.app AASA + No ATS Bypass"]
        I_REL["Tag apple-vX.Y.Z: Ephemeral Keychain + ASC .p8 -> Archive, Validate & Attest"]
        I_STORE["App Store Connect: TestFlight Internal/External -> 7-Day Phased Release"]
        I_HALT["Rollback: Pause Phased Release + app_config Flag + Expedited Patch"]
        I_PR --> I_PRIV --> I_REL --> I_STORE
        I_STORE -.->|"Crash / MetricKit Alert"| I_HALT
    end

    B_DEP -.->|"OpenAPI & Expand-Contract Window (90d / 2 Minor Versions)"| A_PR
    B_DEP -.->|"OpenAPI & Expand-Contract Window (90d / 2 Minor Versions)"| I_PR
```
