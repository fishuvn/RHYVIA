# Security Policy

## Scope & Supported Components

This repository ([`fishuvn/RHYVIA`](https://github.com/fishuvn/RHYVIA)) contains the RHYVIA Web application, API routes, media-processing pipeline, and Supabase database/Edge Function backend:

| Component | Paths | Notes |
| --- | --- | --- |
| Next.js Web application & server actions | `app/`, `components/`, `actions/`, `lib/`, `proxy.ts` | Web UI, auth/session proxy, maintenance gate, Markdown sanitization |
| HTTP API routes & media pipeline | `app/api/**`, `app/auth/callback/**`, `lib/media/**` | Upload authorization, EXIF stripping, R2 signing, outbox worker auth |
| Supabase database schema, RLS & RPCs | `supabase/migrations/**`, `supabase/ops/**` | PostgreSQL/PostGIS tables, RLS policies, mobile write & moderation `SECURITY DEFINER` RPCs |
| Supabase Edge Functions | `supabase/functions/**` | Account export/deletion and push dispatch |

**Out of scope for this repository:**

- Native Android and Apple companion clients are maintained in separate repositories.
- Third-party infrastructure and upstream tile/geocoding providers (Supabase platform, Vercel, Cloudflare, OpenFreeMap/OpenStreetMap, Photon).
- RHYVIA is currently in pre-release readiness; production infrastructure has not yet been generally launched.

## Responsible Disclosure & Reporting Channel

> **Current Reporting-Channel Limitation (Owner Action Required Before Launch):**
> GitHub Private Vulnerability Reporting is **not yet enabled** on `fishuvn/RHYVIA`, and no dedicated monitored security email address or external disclosure portal is currently configured in this repository.
>
> **Maintainer action required:** Before public launch, enable GitHub Private Vulnerability Reporting in `fishuvn/RHYVIA` (**Settings -> Code security -> Private vulnerability reporting**) and/or publish a verified, monitored security mailbox here and update the placeholder in `app/privacy/page.tsx`.

### How to Report a Vulnerability

1. **Do not disclose vulnerabilities publicly.** Never publish exploit steps, proof-of-concept payloads, or unpatched vulnerability details in public GitHub issues, pull requests, discussions, or external forums before coordinated remediation.
2. **Use GitHub Private Vulnerability Reporting once enabled:** Navigate to **Security -> Advisories -> Report a vulnerability** on [`fishuvn/RHYVIA`](https://github.com/fishuvn/RHYVIA).
3. **While Private Vulnerability Reporting is disabled:** Do **not** post vulnerability details in a public issue. If you need to reach the maintainer urgently, open a minimal GitHub issue requesting a private security contact channel **only** (for example: *"Requesting private contact for a security report"*) with zero technical details, exploit clues, or affected endpoints, and wait for a private channel to be established.

### Strictly Prohibited in Public Issues

Never include any of the following in a public GitHub issue, pull request, or comment:

- Secrets, API keys, service-role keys, R2 credentials, webhook/worker secrets, or signing keys
- Passwords, session cookies, JWTs, OAuth tokens, or device push tokens
- Personal data (PII), user email addresses, private `report_media` objects, or live user records
- Working exploits or instructions that enable unauthorized access or data destruction

### Safe Research Guidelines

- Test only against local or disposable environments, or accounts you exclusively own.
- Do not access, modify, or delete another user's data, and do not perform denial-of-service or automated stress testing against hosted services.

## What to Include in a Private Report

Once a private channel is available, please include:

- **Affected component:** Route, API endpoint, RPC, table/policy, Edge Function, or file path (plus commit SHA or branch if known).
- **Impact & privilege boundary:** What an attacker can achieve and which role is required (`anon`, `authenticated`, `banned`, `moderator`, `admin`).
- **Reproduction steps:** Minimal, deterministic steps or a sanitized proof of concept using synthetic test data.
- **Suggested mitigation (optional):** Any recommended patch or configuration change.

## Acknowledgement & Update Process

- Reports received through a private channel are reviewed on a **best-effort maintainer basis**. There is no guaranteed response SLA and no active bug bounty program during pre-release.
- The maintainer will aim to acknowledge receipt, confirm reproducibility, and share status updates as a fix is developed and verified.
- Please allow reasonable time to verify and ship a remediation before any public disclosure.
