# CareFlow Practice

CareFlow Practice is a synthetic-data demonstration of outpatient practice-management and clinical workflows. It is not approved for live clinical use.

## Demo scope

The current implementation demonstrates patient registration, scheduling and check-in, encounter documentation, charge capture, payments and adjustments, insurance-claim workflows, and simulated ERA reconciliation and posting.

The application now uses email and password authentication. Passwords are stored as scrypt hashes; staff setup and password resets use temporary passwords that must be changed at first sign-in. Existing synthetic accounts without a credential hash cannot sign in until an administrator credential is provisioned through an approved setup process. Do not use this application or its demo accounts for real users or real records.

Practice administrators can manage staff at `/admin/users`. User records, provider mappings, audit events, and account operations are scoped to the signed-in user's practice. The User Management schema migrations must be applied before activating this feature; this repository change does not apply them or modify existing account credentials. The initial synthetic administrator can be credentialed once through `/setup/first-admin` during the protected bootstrap window.

### Authentication setup and cutover

First-administrator bootstrap is for the synthetic test environment only and is disabled by default. Before deployment, apply the schema migrations and verify that the seeded synthetic administrator exists without a password hash. Enable bootstrap only for the setup window with `CAREFLOW_ADMIN_BOOTSTRAP_ENABLED=1`, a cryptographically random secret containing at least 32 bytes encoded as base64url in `CAREFLOW_ADMIN_BOOTSTRAP_SECRET`, and a UTC ISO timestamp no more than 24 hours ahead in `CAREFLOW_ADMIN_BOOTSTRAP_EXPIRES_AT`. Set these deployment variables just before setup, deliver the secret through a separate trusted channel, serve `/setup/first-admin` over HTTPS, and ensure the proxy and application do not log request bodies. The database transaction checks the deadline at credential commitment and atomically claims a one-time database marker. Remove all three variables immediately after setup; do not leave the bootstrap endpoint enabled for routine operations.

Before applying the password-authentication cutover migration, stop and drain every old application instance and prevent it from receiving traffic. Apply migrations in order before starting the new application. The cutover migration deletes every existing session, and the server accepts only the v2 session cookie backed by a database row whose authentication version is 2. The database constraint rejects old application writes that omit the version (they default to 0), including when an old instance is accidentally left running. Keep the constraint and migration history during rollback: roll back application code only to a cutover-aware release, and never restore a pre-cutover database backup as an application rollback. Removing the constraint or restoring that backup can re-enable legacy authentication. Expect every user to sign in again after cutover.

Login throttling trusts only `X-Real-IP`. The edge proxy must strip any incoming client-supplied `X-Real-IP`, overwrite it with the connection's actual client address, and prevent direct access to the application origin that bypasses this proxy. Do not derive this value from an untrusted `X-Forwarded-For` chain. If the hosting platform cannot guarantee these behaviors, configure an equivalent trusted ingress before activation. IP-based failures are throttled. Account-wide attempts from different addresses share a database-backed reservation queue with a minimum spacing and progressive bounded delays; the account key is never a hard block. Queue waits are capped at four seconds to prevent an attacker from imposing an unbounded delay on a targeted account. Under sustained high-volume distributed traffic, requests beyond that cap can still reach password verification concurrently, so this is a mitigation rather than a substitute for edge-level request capacity controls and monitoring.

## Synthetic-data safety boundary

All development, preview, staging, and demo environments must use synthetic data only. Never enter, import, upload, transmit, or store real patient information or Protected Health Information (PHI), real insurance identifiers, prescriptions, payment details, or confidential clinic information.

Use fictional identities and reserved test contact details. Use external vendor sandboxes and test credentials only. A generated claim is not a submitted claim; a prescription or payment record is not evidence of delivery or settlement. Keep secrets and environment files out of source control and browser bundles.

## Development checks

- Default tests: `npm test`
- TypeScript: `npx tsc --noEmit`
- PostgreSQL tenant integration tests are opt-in and must use an explicitly authorized synthetic test database. They are not run by the default test command.

## Status and limitations

This repository does not provide medical, legal, billing, or compliance advice. The application is not approved to process PHI and makes no HIPAA-compliance or production-readiness claim. Do not enable real clinical, payer, prescription, or payment operations.
