# Public TLS test fixtures

These fixtures came from the owner's JARVIS CertSentry tests. They serve only
loopback transport tests; they protect no service or user data.

`leaf.key` is a deliberately public **private test key**, shared by all leaf
certificates here. It is the only private-key exception allowed by the release
audit. Never use it for a real service. The CA private key is not included.

| File | Purpose |
| --- | --- |
| `ca.crt` | Test root certificate, valid 100 years. Passed explicitly to the test transport. |
| `leaf.key` | Public fixture private key for local TLS servers. |
| `valid.crt` | `valid.certsentry.test`, signed by the test CA, valid 100 years. |
| `expired.crt` | `expired.certsentry.test`, valid 2020-01-01 to 2020-02-01. |
| `selfsigned.crt` | `self.certsentry.test`, self-signed, valid 100 years. |

Sentinel's `test/tls.test.ts` reads these files; it does not generate certificates
or contact a real host. Runtime certificate trust is never relaxed by fixtures.
