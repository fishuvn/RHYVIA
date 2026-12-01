# Contributing to RHYVIA Web & Backend (`maimap`)

Thank you for your interest in RHYVIA.

## 1. Outbound License & Historical Scope
- New eligible code contributions in this repository are licensed under **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)** (see [LICENSE](./LICENSE)).
- Historical commits up to tag `mit-legacy-final` (`8b6acfa`) remain under the MIT License (see [NOTICE](./NOTICE)).

## 2. Contributor Rights, Certification & Commercial Dual-Licensing Policy
1. **Copyright Retention:** Contributors retain copyright to their own original contributions unless a separate written agreement states otherwise.
2. **DCO Sign-Off Required:** Every pull request commit must include a Developer Certificate of Origin sign-off (`git commit -s`, see [DCO.md](./DCO.md)) certifying that you have the legal right to submit the contribution under `AGPL-3.0-only`.
3. **No Implied Copyright Assignment or Commercial Relicensing Grant:** The DCO does **not** assign copyright to RHYVIA and does **not** grant RHYVIA permission to relicense third-party contributions under a separate commercial/proprietary license.
4. **Commercial Dual Licensing Notice:** RHYVIA reserves the option to offer future commercial licenses for code owned solely by RHYVIA or covered by a separate written inbound licensing agreement. **No attorney-approved Contributor License Agreement (CLA) currently exists.** Until a formal written inbound agreement is established, maintainers may defer merging external code pull requests into core backend modules where future commercial relicensing is required. Bug reports, documentation feedback, and discussions are always welcome.

## 3. Prohibited Content in Pull Requests
- Never commit secrets, API keys, `.env*` files, private operational notes, or user database exports.
- Never upload copyrighted publisher-owned rhythm-game artwork, audio files, or proprietary game assets.
- Follow RHYVIA's brand rules in [TRADEMARKS.md](./TRADEMARKS.md).

## 4. Engineering Checks Before Submitting a PR
```bash
npm run lint
npm run typecheck
npm test
```
