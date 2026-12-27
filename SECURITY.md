# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch. Older commits are not maintained.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report privately through the repository's **Security → Report a vulnerability** flow (GitHub private vulnerability reporting), if it is enabled for this repository.

Please include:

- A description of the issue and its potential impact
- Steps to reproduce, or a proof of concept
- The affected file(s), endpoint(s), or commit
- Any suggested mitigation

Do not include real credentials, customer data, or live OAuth client secrets in a report. If you encounter a secret, report its location and rotate it rather than sharing its value.

## Response

Reports are reviewed as time allows. Valid issues will be acknowledged, fixed on `main`, and disclosed once a fix is available.

## Scope

In scope: the backend API (`backend/`), the storefront and admin frontend (`frontend/`), the Vercel proxy (`api/`), database migrations (`database/`), and the configuration in this repository.

Out of scope: third-party services (Google, Neon, Render, Vercel, Cloudinary) themselves, and findings that depend on a misconfigured deployment (for example, a weak `JWT_ACCESS_SECRET` set by the operator).

## Security Documentation

- [Security architecture and controls](docs/SECURITY_ARCHITECTURE.md)
- [Security baseline (headers, CORS, rate limiting, secret handling)](docs/security-baseline.md)
- [Authentication and identity (Google-only customer sign-in)](docs/AUTHENTICATION.md)
- [Admin authorization and audit trail](docs/ADMIN_SECURITY.md)
