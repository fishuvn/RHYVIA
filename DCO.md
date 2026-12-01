# Developer Certificate of Origin (DCO) Policy

RHYVIA requires contributors to certify provenance for every commit using the standard Developer Certificate of Origin (Version 1.1, `https://developercertificate.org/`).

## How to Sign Off Commits

Use Git's built-in `-s` / `--signoff` flag when committing:

```bash
git commit -s -m "feat: describe your change"
```

This appends a trailer to your commit message:

```text
Signed-off-by: Your Name <your.email@example.com>
```

## What Your Sign-Off Certifies

By adding a `Signed-off-by` line to a commit, you certify that:

1. The contribution was created in whole or in part by you and you have the right to submit it under the open-source license indicated in this repository (`AGPL-3.0-only` for `maimap`; `Apache-2.0` for `rhyvia-android` and `rhyvia-apple`); or
2. The contribution is based upon previous work that, to the best of your knowledge, is covered under an appropriate open-source license and you have the right under that license to submit the modified work under this repository's license; or
3. The contribution was provided directly to you by someone who certified (1), (2), or (3) and you have not modified it; and
4. You understand and agree that this project and the contribution are public and that a record of the contribution (including the sign-off) is maintained indefinitely and may be redistributed consistent with the project's license.

> **Important Limitation (Backend Dual Licensing):** A DCO sign-off certifies provenance under the repository's open-source license only. It is **not** a copyright assignment and does **not** by itself grant commercial relicensing rights for `maimap`. See [CONTRIBUTING.md](./CONTRIBUTING.md).
