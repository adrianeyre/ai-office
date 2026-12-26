# Previews' own certificate

With `AI_OFFICE_PREVIEW_TLS=files`, Caddy serves Previews with the wildcard
certificate in this directory (or in `AI_OFFICE_PREVIEW_CERT_DIR`):
`cert.pem`, for `*.<your preview domain>` with its chain, and `key.pem`. See
[Deploying to EC2](../../../docs/processes/deploying-to-ec2.md#previews).
Neither file is ever committed: Git ignores everything here but this page.
