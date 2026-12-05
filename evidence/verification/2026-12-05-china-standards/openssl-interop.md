# OpenSSL interoperation run (SM3 / SM4 core)

Generated: 2026-12-05T04:47:47.610Z
Node: v22.22.3  |  OpenSSL 3.2.3 3 Sep 2024 (Library: OpenSSL 3.2.3 3 Sep 2024)

| algorithm | case | result |
|---|---|---|
| SM3 | GB/T 32905 TV0+TV1 | match |
| SM3 | 200 random inputs vs openssl | 200/200 |
| SM4 | GB/T 32907 A.1 single block | match |
| SM4 | 100 random blocks vs openssl ecb | 100/100 |
| SM3 | one-bit flip changes digest | rejected |
| SM4-GCM | tampered ciphertext + tag | rejected |

Scope limits: - SM2 (reference implementation here is python-gmssl, which generated the KATs; needs GmSSL C / Tongsuo / BouncyCastle) - SM4-GCM vs third party (no OpenSSL CLI AEAD path; pending GmSSL C) - any statement of GB/T conformance - passing means identical bytes on tested inputs only
