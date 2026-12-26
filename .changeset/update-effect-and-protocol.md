---
"effect-cdp": minor
---

Upgrade the Effect peer floor to stable v4.2.2 and CDP definitions to devtools-protocol 0.0.1781925, with 60 domains including BuiltInAI and FindInPage.

The upstream protocol removed `Audits.UserReidentificationIssueType`, `Audits.UserReidentificationIssueDetails`, `Browser.addPrivacySandboxEnrollmentOverride`, `Emulation.setVirtualKeyboardGeometryOverride`, `Storage.RelatedWebsiteSet`, and `Storage.getRelatedWebsiteSets`.

Auth adapters now expose typed failures: `layerWithAuthHeaders` can fail with `WebSocketDependencyMissing`, and `layerCloudflare` can fail with `SocketOpenError`. Reader retry applies to initial opening only, not reconnecting or replaying commands after a disconnect. Commands have no default timeout unless configured; per-command timeouts override it. Events may be dropped when the buffer fills.
