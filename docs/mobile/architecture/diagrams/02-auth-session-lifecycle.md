# Diagram 02 — Authentication & Session Lifecycle

Shows Guest startup, Email/Password sign-in, OAuth 2.0 PKCE (Discord/Google via system browser + Universal Link / App Link callback), automatic JWT refresh, encrypted local persistence (DataStore + Tink on Android, Keychain on Apple), and Store-compliant in-app Account Deletion.

```mermaid
sequenceDiagram
    actor User
    participant App as Mobile App (Android / Apple)
    participant Store as Secure Store (Tink+DataStore / Keychain)
    participant Browser as System Auth Sheet (Custom Tabs / ASWebAuth)
    participant Auth as Supabase Auth
    participant DB as Postgres RLS & profiles
    participant EF as Edge Function (account-delete)

    Note over App,Store: Cold Launch & Session Restore
    App->>Store: Read encrypted session (access + refresh token)
    alt No stored session
        App->>User: Enter Guest Mode (public read-only access)
    else Stored session found
        App->>Auth: Validate or refresh JWT (auto-refresh if near expiry)
        Auth-->>App: Fresh access_token + rotated refresh_token
        App->>Store: Persist rotated tokens (ThisDeviceOnly / Tink AES256-GCM)
        App->>DB: Fetch profiles (role, banned_until, display_name)
        DB-->>App: Profile summary
    end

    Note over User,Auth: OAuth PKCE Sign-In (Discord or Google)
    User->>App: Tap "Continue with Discord / Google"
    App->>App: Generate PKCE code_verifier & code_challenge
    App->>Browser: Open Supabase OAuth URL with code_challenge
    Browser->>Auth: Provider login & consent
    Auth-->>Browser: Redirect to https://rhyvia.app/auth/callback?code=...
    Browser-->>App: Deep link handoff (App Link / Universal Link / rhyvia://)
    App->>Auth: Exchange auth code + code_verifier
    Auth-->>App: access_token + refresh_token
    App->>Store: Save encrypted session
    App->>DB: Load profile & enable authenticated actions

    Note over User,EF: In-App Account Deletion (CAP-1)
    User->>App: Confirm "Delete Account" in Profile Security
    App->>EF: POST /functions/v1/account-delete (Bearer access_token)
    EF->>Auth: Verify JWT & extract auth.uid()
    EF->>DB: Delete/anonymize owned records + remove Storage objects
    EF->>Auth: Admin delete auth.users row (service_role server-side)
    EF-->>App: 200 OK
    App->>Store: Wipe tokens, local DB cache & image cache
    App->>User: Reset cleanly to Guest Mode
```
