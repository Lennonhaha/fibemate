// SPDX-License-Identifier: Apache-2.0
// Source: pq-crystals/kyber (ref/), originally dual-licensed CC0-1.0 OR Apache-2.0
// Vendored: 2026-07-22 (FIBEMATE commit 59a00bd); upstream ref/ snapshot not pinned to a single commit
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "params.h"
#include "kem.h"
#include "indcpa.h"
#include "verify.h"
#include "symmetric.h"
#include "randombytes.h"
/*************************************************
* Name:        crypto_kem_keypair_derand
*
* Description: Generates public and private key
*              for CCA-secure Kyber key encapsulation mechanism
*
* Arguments:   - uint8_t *pk: pointer to output public key
*                (an already allocated array of KYBER_PUBLICKEYBYTES bytes)
*              - uint8_t *sk: pointer to output private key
*                (an already allocated array of KYBER_SECRETKEYBYTES bytes)
*              - uint8_t *coins: pointer to input randomness
*                (an already allocated array filled with 2*KYBER_SYMBYTES random bytes)
**
* Returns 0 (success)
**************************************************/
int crypto_kem_keypair_derand(uint8_t *pk,
                              uint8_t *sk,
                              const uint8_t *coins)
{
  uint8_t indcpa_sk[KYBER_INDCPA_SECRETKEYBYTES];
  memset(sk, 0, KYBER_SECRETKEYBYTES);
  indcpa_keypair_derand(pk, indcpa_sk, coins);
  /* FIPS 203 §7.1: dk = dkPKE(1152) || ek(1184) || H(ek)(32) || z(32) = 2400 bytes.
     An earlier revision stored a non-standard d || ek || H(ek) || z in the first
     1280 bytes, which no other FIPS 203 implementation (and not even this
     repository's JS/WASM path) could read. */
  memcpy(sk, indcpa_sk, KYBER_INDCPA_SECRETKEYBYTES);
  memcpy(sk + KYBER_INDCPA_SECRETKEYBYTES, pk, KYBER_PUBLICKEYBYTES);
  hash_h(sk + KYBER_INDCPA_SECRETKEYBYTES + KYBER_PUBLICKEYBYTES, pk, KYBER_PUBLICKEYBYTES);
  memcpy(sk + KYBER_INDCPA_SECRETKEYBYTES + KYBER_PUBLICKEYBYTES + KYBER_SYMBYTES,
         coins + KYBER_SYMBYTES, KYBER_SYMBYTES);
  return 0;
}

/*************************************************
* Name:        crypto_kem_keypair
*
* Description: Generates public and private key
*              for CCA-secure Kyber key encapsulation mechanism
*
* Arguments:   - uint8_t *pk: pointer to output public key
*                (an already allocated array of KYBER_PUBLICKEYBYTES bytes)
*              - uint8_t *sk: pointer to output private key
*                (an already allocated array of KYBER_SECRETKEYBYTES bytes)
*
* Returns 0 (success)
**************************************************/
int crypto_kem_keypair(uint8_t *pk,
                       uint8_t *sk)
{
  uint8_t coins[2*KYBER_SYMBYTES];
  if (randombytes(coins, 2*KYBER_SYMBYTES) != RANDOMBYTES_SUCCESS) {
    /* Fail closed: never return a key derived from an unwritten buffer. */
    memset(coins, 0, sizeof(coins));
    if (pk != NULL) memset(pk, 0, KYBER_PUBLICKEYBYTES);
    if (sk != NULL) memset(sk, 0, KYBER_SECRETKEYBYTES);
    return -1;
  }
  crypto_kem_keypair_derand(pk, sk, coins);
  memset(coins, 0, sizeof(coins));
  return 0;
}

/*************************************************
* Name:        crypto_kem_enc_derand
*
* Description: Generates cipher text and shared
*              secret for given public key
*
* Arguments:   - uint8_t *ct: pointer to output cipher text
*                (an already allocated array of KYBER_CIPHERTEXTBYTES bytes)
*              - uint8_t *ss: pointer to output shared secret
*                (an already allocated array of KYBER_SSBYTES bytes)
*              - const uint8_t *pk: pointer to input public key
*                (an already allocated array of KYBER_PUBLICKEYBYTES bytes)
*              - const uint8_t *coins: pointer to input randomness
*                (an already allocated array filled with KYBER_SYMBYTES random bytes)
**
* Returns 0 (success)
**************************************************/
int crypto_kem_enc_derand(uint8_t *ct,
                          uint8_t *ss,
                          const uint8_t *pk,
                          const uint8_t *coins)
{
  uint8_t buf[2*KYBER_SYMBYTES];
  /* Will contain key, coins */
  uint8_t kr[2*KYBER_SYMBYTES];

  memcpy(buf, coins, KYBER_SYMBYTES);

  /* Multitarget countermeasure for coins + contributory KEM */
  hash_h(buf+KYBER_SYMBYTES, pk, KYBER_PUBLICKEYBYTES);
  hash_g(kr, buf, 2*KYBER_SYMBYTES);

  /* coins are in kr+KYBER_SYMBYTES */
  indcpa_enc(ct, buf, pk, kr+KYBER_SYMBYTES);

  memcpy(ss,kr,KYBER_SYMBYTES);
  return 0;
}

/*************************************************
* Name:        crypto_kem_enc
*
* Description: Generates cipher text and shared
*              secret for given public key
*
* Arguments:   - uint8_t *ct: pointer to output cipher text
*                (an already allocated array of KYBER_CIPHERTEXTBYTES bytes)
*              - uint8_t *ss: pointer to output shared secret
*                (an already allocated array of KYBER_SSBYTES bytes)
*              - const uint8_t *pk: pointer to input public key
*                (an already allocated array of KYBER_PUBLICKEYBYTES bytes)
*
* Returns 0 (success)
**************************************************/
int crypto_kem_enc(uint8_t *ct,
                   uint8_t *ss,
                   const uint8_t *pk)
{
  uint8_t coins[KYBER_SYMBYTES];
  if (randombytes(coins, KYBER_SYMBYTES) != RANDOMBYTES_SUCCESS) {
    memset(coins, 0, sizeof(coins));
    if (ct != NULL) memset(ct, 0, KYBER_CIPHERTEXTBYTES);
    if (ss != NULL) memset(ss, 0, KYBER_SSBYTES);
    return -1;
  }
  crypto_kem_enc_derand(ct, ss, pk, coins);
  memset(coins, 0, sizeof(coins));
  return 0;
}

/*************************************************
* Name:        crypto_kem_dec
*
* Description: Generates shared secret for given
*              cipher text and private key
*
* Arguments:   - uint8_t *ss: pointer to output shared secret
*                (an already allocated array of KYBER_SSBYTES bytes)
*              - const uint8_t *ct: pointer to input cipher text
*                (an already allocated array of KYBER_CIPHERTEXTBYTES bytes)
*              - const uint8_t *sk: pointer to input private key
*                (an already allocated array of KYBER_SECRETKEYBYTES bytes)
*
* Returns 0.
*
* On failure, ss will contain a pseudo-random value.
**************************************************/
int crypto_kem_dec(uint8_t *ss,
                   const uint8_t *ct,
                   const uint8_t *sk)
{
  int fail;
  uint8_t buf[2*KYBER_SYMBYTES];
  uint8_t kr[2*KYBER_SYMBYTES];
  uint8_t cmp[KYBER_CIPHERTEXTBYTES];
  uint8_t indcpa_sk[KYBER_INDCPA_SECRETKEYBYTES];

  /* FIPS 203 §7.1: dk = dkPKE || ek || H(ek) || z */
  const uint8_t *pk  = sk + KYBER_INDCPA_SECRETKEYBYTES;
  const uint8_t *hpk = sk + KYBER_INDCPA_SECRETKEYBYTES + KYBER_PUBLICKEYBYTES;
  const uint8_t *z   = sk + KYBER_INDCPA_SECRETKEYBYTES + KYBER_PUBLICKEYBYTES + KYBER_SYMBYTES;

  /* FIPS 203 §7.3: the stored H(ek) has to agree with the ek in the key.
   * Checked before any use of hpk, and before the rejection key is derived, so an
   * inconsistent key is an error rather than a plausible-looking wrong secret.
   * verify() is constant-time and returns 0 when the two agree. */
  {
    uint8_t hpk_cmp[KYBER_SYMBYTES];
    hash_h(hpk_cmp, pk, KYBER_PUBLICKEYBYTES);
    if (verify(hpk, hpk_cmp, KYBER_SYMBYTES)) {
      return -1;
    }
  }

  /* dkPKE is stored directly (no re-derivation from d) */
  memcpy(indcpa_sk, sk, KYBER_INDCPA_SECRETKEYBYTES);

  indcpa_dec(buf, ct, indcpa_sk);

  /* Multitarget countermeasure for coins + contributory KEM */
  memcpy(buf+KYBER_SYMBYTES, hpk, KYBER_SYMBYTES);
  hash_g(kr, buf, 2*KYBER_SYMBYTES);

  /* coins are in kr+KYBER_SYMBYTES */
  indcpa_enc(cmp, buf, pk, kr+KYBER_SYMBYTES);

  fail = verify(ct, cmp, KYBER_CIPHERTEXTBYTES);

  /* Compute rejection key */
  rkprf(ss, z, ct);

  /* Copy true key to return buffer if fail is false */
  cmov(ss, kr, KYBER_SYMBYTES, !fail);

  return 0;
}
