/* SPDX-License-Identifier: GPL-3.0-only
 * Thin harness over libgmssl (GmSSL C) so interoperation tests can drive
 * SM2 with explicit key material. The packaged gmssl CLI crashes in
 * sm2keygen on this Windows/MinGW build (0xC0000005), and it insists on a
 * password-encrypted PEM, so this bypasses both without touching the library.
 *
 * Usage:
 *   sm2tool pub    <privhex>
 *   sm2tool enc    <pubhex> <msgfile> <outhexfile>
 *   sm2tool dec    <privhex> <cipherhexfile> <outfile>
 *   sm2tool sign   <privhex> <msgfile> <outsighexfile>
 *   sm2tool verify <pubhex> <msgfile> <sighexfile>
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <gmssl/sm2.h>
#include <gmssl/sm3.h>

static int hexval(int c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static size_t hex2bin(const char *hex, size_t hexlen, unsigned char *out, size_t outmax) {
    if (hexlen % 2) return (size_t)-1;
    size_t n = hexlen / 2;
    if (n > outmax) return (size_t)-1;
    for (size_t i = 0; i < n; i++) {
        int hi = hexval(hex[2 * i]), lo = hexval(hex[2 * i + 1]);
        if (hi < 0 || lo < 0) return (size_t)-1;
        out[i] = (unsigned char)((hi << 4) | lo);
    }
    return n;
}

static char *read_file(const char *path, size_t *len) {
    FILE *f = fopen(path, "rb");
    if (!f) { fprintf(stderr, "open %s failed\n", path); return NULL; }
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = malloc((size_t)n + 1);
    if (!buf) { fclose(f); return NULL; }
    if (n > 0 && fread(buf, 1, (size_t)n, f) != (size_t)n) { fclose(f); free(buf); return NULL; }
    fclose(f);
    buf[n] = 0;
    *len = (size_t)n;
    return buf;
}

static int load_priv(const char *hex, SM2_KEY *key) {
    unsigned char raw[32];
    if (strlen(hex) != 64 || hex2bin(hex, 64, raw, sizeof(raw)) != 32) return -1;
    sm2_z256_t k;
    sm2_z256_from_bytes(k, raw);
    return sm2_key_set_private_key(key, k);
}

static int load_pub(const char *hex, SM2_KEY *key) {
    unsigned char raw[65];
    size_t n = strlen(hex);
    if (n == 130 && hex[0] == '0' && hex[1] == '4') { hex += 2; n = 128; }
    if (n != 128 || hex2bin(hex, 128, raw, 64) != 64) return -1;
    SM2_Z256_POINT pt;
    if (sm2_z256_point_from_bytes(&pt, raw) != 1) return -1;
    return sm2_key_set_public_key(key, &pt);
}

int main(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "usage: %s <pub|enc|dec|sign|verify> ...\n", argv[0]); return 2; }
    const char *mode = argv[1];
    SM2_KEY key;
    memset(&key, 0, sizeof(key));

    if (strcmp(mode, "pub") == 0) {
        if (load_priv(argv[2], &key) != 1) { fprintf(stderr, "bad private key\n"); return 2; }
        unsigned char oct[65];
        if (sm2_z256_point_to_uncompressed_octets(&key.public_key, oct) != 1) return 2;
        for (int i = 0; i < 65; i++) printf("%02x", oct[i]);
        printf("\n");
        return 0;
    }

    if (strcmp(mode, "enc") == 0) {
        if (argc < 5) return 2;
        if (load_pub(argv[2], &key) != 1) { fprintf(stderr, "bad public key\n"); return 2; }
        size_t mlen = 0;
        char *msg = read_file(argv[3], &mlen);
        if (!msg) return 2;
        SM2_CIPHERTEXT ct;
        memset(&ct, 0, sizeof(ct));
        if (sm2_do_encrypt(&key, (unsigned char *)msg, mlen, &ct) != 1) { fprintf(stderr, "encrypt failed\n"); return 3; }
        FILE *out = fopen(argv[4], "wb");
        if (!out) return 2;
        for (int i = 0; i < 32; i++) fprintf(out, "%02x", ct.point.x[i]);
        for (int i = 0; i < 32; i++) fprintf(out, "%02x", ct.point.y[i]);
        for (int i = 0; i < 32; i++) fprintf(out, "%02x", ct.hash[i]);
        for (int i = 0; i < ct.ciphertext_size; i++) fprintf(out, "%02x", ct.ciphertext[i]);
        fclose(out);
        return 0;
    }

    if (strcmp(mode, "dec") == 0) {
        if (argc < 5) return 2;
        if (load_priv(argv[2], &key) != 1) { fprintf(stderr, "bad private key\n"); return 2; }
        size_t hlen = 0;
        char *hex = read_file(argv[3], &hlen);
        if (!hex) return 2;
        while (hlen && (hex[hlen - 1] == '\n' || hex[hlen - 1] == '\r' || hex[hlen - 1] == ' ')) hex[--hlen] = 0;
        if (hlen < 128 + 64) { fprintf(stderr, "ciphertext too short\n"); return 2; }
        unsigned char raw[32 * 3 + 255];
        size_t n = hex2bin(hex, hlen, raw, sizeof(raw));
        if (n == (size_t)-1 || n < 96) { fprintf(stderr, "bad ciphertext hex\n"); return 2; }
        SM2_CIPHERTEXT ct;
        memset(&ct, 0, sizeof(ct));
        memcpy(ct.point.x, raw, 32);
        memcpy(ct.point.y, raw + 32, 32);
        memcpy(ct.hash, raw + 64, 32);
        ct.ciphertext_size = (unsigned char)(n - 96);
        memcpy(ct.ciphertext, raw + 96, ct.ciphertext_size);
        unsigned char out[255];
        size_t outlen = 0;
        if (sm2_do_decrypt(&key, &ct, out, &outlen) != 1) { fprintf(stderr, "decrypt failed\n"); return 3; }
        FILE *f = fopen(argv[4], "wb");
        if (!f) return 2;
        fwrite(out, 1, outlen, f);
        fclose(f);
        return 0;
    }

    if (strcmp(mode, "sign") == 0) {
        if (argc < 5) return 2;
        if (load_priv(argv[2], &key) != 1) { fprintf(stderr, "bad private key\n"); return 2; }
        size_t mlen = 0;
        char *msg = read_file(argv[3], &mlen);
        if (!msg) return 2;
        SM2_SIGN_CTX ctx;
        if (sm2_sign_init(&ctx, &key, SM2_DEFAULT_ID, SM2_DEFAULT_ID_LENGTH) != 1) return 3;
        if (sm2_sign_update(&ctx, (unsigned char *)msg, mlen) != 1) return 3;
        unsigned char sig[80];
        size_t siglen = 0;
        if (sm2_sign_finish(&ctx, sig, &siglen) != 1) return 3;
        FILE *f = fopen(argv[4], "wb");
        if (!f) return 2;
        for (size_t i = 0; i < siglen; i++) fprintf(f, "%02x", sig[i]);
        fclose(f);
        return 0;
    }

    if (strcmp(mode, "verify") == 0) {
        if (argc < 5) return 2;
        if (load_pub(argv[2], &key) != 1) { fprintf(stderr, "bad public key\n"); return 2; }
        size_t mlen = 0, slen = 0;
        char *msg = read_file(argv[3], &mlen);
        char *sighex = read_file(argv[4], &slen);
        if (!msg || !sighex) return 2;
        while (slen && (sighex[slen - 1] == '\n' || sighex[slen - 1] == '\r' || sighex[slen - 1] == ' ')) sighex[--slen] = 0;
        unsigned char sig[80];
        size_t siglen = hex2bin(sighex, slen, sig, sizeof(sig));
        if (siglen == (size_t)-1) { fprintf(stderr, "bad signature hex\n"); return 2; }
        SM2_VERIFY_CTX ctx;
        if (sm2_verify_init(&ctx, &key, SM2_DEFAULT_ID, SM2_DEFAULT_ID_LENGTH) != 1) return 3;
        if (sm2_verify_update(&ctx, (unsigned char *)msg, mlen) != 1) return 3;
        if (sm2_verify_finish(&ctx, sig, siglen) != 1) { fprintf(stderr, "verify failed\n"); return 1; }
        printf("verify ok\n");
        return 0;
    }

    fprintf(stderr, "unknown mode %s\n", mode);
    return 2;
}
