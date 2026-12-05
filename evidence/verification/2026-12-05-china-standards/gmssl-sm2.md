# SM2 interoperation run (GmSSL C)

Counterparty: GmSSL 3.3.0-dev.1183 (guanzhi/GmSSL @24ae482), MinGW gcc, -DENABLE_SM2_AMD64=OFF
Node: v22.22.3

| case | result |
|---|---|
| public-key derivation agrees (0401b9f9ab12... , 65 bytes incl. 04 prefix) | pass |
| GmSSL -> JS: ciphertext 124 B (C1=64 B, C3=32 B, C2=28 B) | pass |
| GmSSL -> JS: decrypted to the original plaintext | pass |
| order assertion: C1C3C2 round-trips; C1C2C3 reinterpretation does not | pass |
| negative control: one flipped C2 byte rejected by both implementations | pass |
| JS -> GmSSL: ciphertext accepted and decrypted to the original plaintext | pass |
| JS -> GmSSL: signature verified (DER r,s; ID 1234567812345678) | pass |
| GmSSL -> JS: signature verified by the JavaScript build | pass |

Build note: Built from guanzhi/GmSSL with MinGW gcc. The default build segfaults on SM2 arithmetic under MinGW on this host (0xC0000005), so the portable path was used with -DENABLE_SM2_AMD64=OFF. SM3 and RNG were unaffected. This is a build-environment finding, not an SM2 semantics difference.

Reproducibility: the keypair, plaintext and ciphertext are generated fresh on every run, so this page records one run rather than a byte-reproducible baseline. Repeating the script produces the same pass set on different values; citing these bytes as fixed vectors would be wrong.

Scope limits: - any claim of GB/T 32918 conformance or certification - SM4-GCM as a standards mode
