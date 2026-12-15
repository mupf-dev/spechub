# Security policy

This policy describes how to report vulnerabilities in SpecHub and how we handle them
(coordinated vulnerability disclosure, EU Cyber Resilience Act Annex I part II, in particular
no. 5 and 6). Technical security documentation: [docs/security.md](docs/security.md).

## Supported versions

Security fixes are made on `main` and shipped with the next release. Only the latest release
receives fixes; please upgrade before reporting.

## Reporting a vulnerability

Please report suspected vulnerabilities **privately**, not in public issues, pull requests or
discussions:

- E-mail: `<SECURITY CONTACT – to be filled in by the maintainers>`
- Optionally encrypted: `<PGP key / fingerprint – to be filled in by the maintainers>`

Include, as far as possible:

- affected version or commit, deployment type (docker compose, image tag),
- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- whether the issue is already known to others or public.

Please do not access, change or delete data that is not yours, do not degrade the service of
others (no load tests against installations you do not operate), and give us reasonable time to
fix the issue before disclosure.

## What happens next

| Step                                   | Target                                         |
| -------------------------------------- | ---------------------------------------------- |
| Acknowledgement of your report         | within 3 working days                          |
| First assessment (severity, affected)  | within 10 working days                         |
| Fix for critical vulnerabilities       | within 7 days of the assessment                |
| Fix for high vulnerabilities           | within 30 days of the assessment               |
| Medium and low                         | with the next regular release (≤ 90 days)      |

We keep you informed about the progress, agree on a disclosure date with you, and credit you in
the advisory unless you prefer otherwise. Fixed vulnerabilities are published as security
advisories with the release notes (affected versions, fixed version, CVSS, workarounds); a CVE
is requested where applicable.

## Supply chain

Every CI run checks the production dependencies (`npm audit`) and the container image (Trivy)
and produces CycloneDX SBOMs for both; each release publishes these SBOMs. Details and
remediation time frames: [docs/security.md](docs/security.md#5-vulnerability-management).
