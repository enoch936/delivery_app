# Threat model

| Threat | Initial control | Verification required before release |
| --- | --- | --- |
| Account takeover / OTP abuse | Provider abstraction, server-side rate limits, session revocation, no OTP logs | Auth integration and abuse tests |
| IDOR and privilege escalation | Scoped authorization policy, opaque IDs, audit events | Cross-user / merchant / organization tests |
| Payment manipulation or webhook replay | Server recalculation, signature validation, idempotency keys, durable ledger | Provider sandbox and duplicate webhook tests |
| Malicious courier or false proof | Verification status, evidence retention policy, signed proof uploads | Operations policy and proof workflow tests |
| Location spoofing or exposure | Freshness labels, least-privilege location views, server timestamps | Device and authorization tests |
| Insider abuse | Role scope, immutable audit records, export controls | Audit review and admin authorization tests |
| Unsafe upload | Allow-list, size limits, object quarantine, malware scan integration | Storage and scanner tests |
| Secrets exposure | `.env` ignored, CI secrets, redaction policy | Secret scanning and deployment review |

This is a design threat model, not a security certification. Map release evidence to OWASP ASVS/MASVS when mobile and authenticated workflows are implemented.

## Secret scan evidence (2026-12-25)

- `git grep -n -E '(BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|sk_live_|rk_live_|whsec_|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|ghp_[0-9A-Za-z]{36}|xox[baprs]-)' -- .` matched only the `whsec_...` documentation placeholder in `docs/operations/deployment.md` and the `whsec_example` test literal in `services/api/test/runtime-config.test.ts`.
- `git log --all -p -S "sk_live"`, `-S "AKIA"`, and `-S "AIza"` returned no history matches.
- `git ls-files .env` and `git log --all --oneline -- .env` returned no tracked local environment file.
- Continue to use deployment-managed secret injection and rerun provider-specific scans before any production release.
