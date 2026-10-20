# TLS fixtures for the CertSentry tests

Local-only certificates so `tests/hardening.test.mjs` can hand CertSentry a
trusted, an expired and a self-signed certificate without contacting any real
host. Nothing here protects anything: the keys are public test keys.

| File | What it is |
| --- | --- |
| `ca.crt`, `ca.key` | "CertSentry Test Root CA", valid 100 years. Passed to CertSentry as its only trust root in the tests. |
| `leaf.key` | The one key every leaf below uses. |
| `valid.crt` | `valid.certsentry.test`, signed by the test CA, valid 100 years. |
| `expired.crt` | `expired.certsentry.test`, signed by the test CA, valid 2020-01-01 to 2020-02-01. |
| `selfsigned.crt` | `self.certsentry.test`, self-signed, valid 100 years. |

Regenerate with OpenSSL (`openssl ca` for the expired one, which needs explicit
`-startdate`/`-enddate`); the tests read the files, they never run OpenSSL.
