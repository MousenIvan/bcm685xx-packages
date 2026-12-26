/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * bcm6856_pon_crypto.h - Pure-source C11 cryptographic & framing primitives
 *                        for BCM6856 OMCI (G.988) & EPON OAM (CTC/Huawei 0xE7).
 *
 * Zero external library dependencies beyond standard libc.
 * Implements:
 *   - ITU-T I.363.5 / G.988 AAL5 CRC-32 (poly 0x04C11DB7, MSB-first)
 *   - FIPS 197 AES-128 ECB (10-round forward cipher)
 *   - RFC 4493 AES-128-CMAC
 *   - FIPS 180-4 SHA-256 & RFC 2104 HMAC-SHA-256
 *   - RFC 1321 MD5 (for Huawei 10G-EPON 0xE7 key derivation)
 */

#ifndef BCM6856_PON_CRYPTO_H
#define BCM6856_PON_CRYPTO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

static inline uint16_t pon_get_be16(const uint8_t *p)
{
	return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static inline void pon_put_be16(uint8_t *p, uint16_t v)
{
	p[0] = (uint8_t)(v >> 8);
	p[1] = (uint8_t)(v & 0xFFu);
}

static inline uint32_t pon_get_be32(const uint8_t *p)
{
	return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
	       ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static inline void pon_put_be32(uint8_t *p, uint32_t v)
{
	p[0] = (uint8_t)(v >> 24);
	p[1] = (uint8_t)((v >> 16) & 0xFFu);
	p[2] = (uint8_t)((v >> 8) & 0xFFu);
	p[3] = (uint8_t)(v & 0xFFu);
}

/* ITU-T I.363.5 / G.988 AAL5 CRC-32 ("123456789" -> 0xFC891918) */
uint32_t pon_aal5_crc32(const uint8_t *buf, size_t len);

/* FIPS 197 AES-128 ECB */
void pon_aes128_encrypt_block(const uint8_t key[16], const uint8_t in[16],
			      uint8_t out[16]);
void pon_aes128_ecb_encrypt(const uint8_t key[16], const uint8_t *in,
			    uint8_t *out, size_t len);

/* RFC 4493 AES-128-CMAC */
void pon_aes128_cmac(const uint8_t key[16], const uint8_t *msg, size_t len,
		     uint8_t mac[16]);

/* FIPS 180-4 SHA-256 & RFC 2104 HMAC-SHA-256 */
void pon_sha256(const uint8_t *data, size_t len, uint8_t out[32]);
void pon_hmac_sha256(const uint8_t *key, size_t key_len,
		     const uint8_t *data, size_t data_len, uint8_t out[32]);

/* RFC 1321 MD5 */
void pon_md5(const uint8_t *data, size_t len, uint8_t out[16]);

/* Constant-time comparison, hex decoding, CSPRNG helper */
bool pon_ct_memeq(const uint8_t *a, const uint8_t *b, size_t len);
int pon_hex_nibble(char c);
bool pon_decode_hex(const char *hex, uint8_t *out, size_t out_len);
void pon_random_bytes(uint8_t *buf, size_t len);

/* Built-in crypto self-test (returns true iff all RFC/FIPS/ITU vectors pass) */
struct pon_crypto_selftest_res {
	bool passed;
	bool aal5_crc32;
	bool aes128_ecb;
	bool aes128_cmac;
	bool sha256;
	bool hmac_sha256;
	bool md5;
};

bool pon_crypto_selftest(struct pon_crypto_selftest_res *res);

#endif /* BCM6856_PON_CRYPTO_H */
