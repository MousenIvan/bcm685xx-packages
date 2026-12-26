// SPDX-License-Identifier: GPL-2.0-or-later
/*
 * Clean-room pure Q15 fixed-point 8 kHz Goertzel DTMF detector for FXS PCM.
 * Zero floating-point operations, zero runtime cos() calls.
 */
#include "dtmf.h"

#include <string.h>

/* Precomputed Q15 Goertzel coefficients: round(32768 * 2 * cos(2*pi*f/8000)) */
static const int32_t ROW_COEFF_Q15[4]    = {  55959,  53913,  51403,  48438 }; /* 697, 770, 852, 941 Hz */
static const int32_t COL_COEFF_Q15[4]    = {  38145,  32649,  26169,  18630 }; /* 1209, 1336, 1477, 1633 Hz */
static const int32_t ROW_H2_COEFF_Q15[4] = {  30028,  23165,  15099,   6065 }; /* 1394, 1540, 1704, 1882 Hz */
static const int32_t COL_H2_COEFF_Q15[4] = { -21131, -33005, -44637, -54944 }; /* 2418, 2672, 2954, 3266 Hz */

static const char DTMF_MAP[4][4] = {
	{ '1', '2', '3', 'A' },
	{ '4', '5', '6', 'B' },
	{ '7', '8', '9', 'C' },
	{ '*', '0', '#', 'D' },
};

static int64_t goertzel_power_q15(const int16_t *samples, size_t n, int32_t coeff_q15)
{
	int32_t s1 = 0, s2 = 0;

	for (size_t i = 0; i < n; i++) {
		int32_t cs1 = (int32_t)(((int64_t)coeff_q15 * (int64_t)s1 + 16384LL) >> 15);
		int32_t s0 = (int32_t)samples[i] + cs1 - s2;
		s2 = s1;
		s1 = s0;
	}

	int64_t cs1_final = ((int64_t)coeff_q15 * (int64_t)s1 + 16384LL) >> 15;
	int64_t p = (int64_t)s1 * (int64_t)s1 + (int64_t)s2 * (int64_t)s2 - cs1_final * (int64_t)s2;
	return (p > 0) ? p : 0;
}

void dtmf_reset(struct dtmf_detector *det)
{
	memset(det, 0, sizeof(*det));
}

char dtmf_detect_frame(const int16_t *samples, size_t n)
{
	if (!samples || n < 80)
		return 0;
	if (n > 1024)
		n = 1024;

	/* Compute DC-removed frame energy in pure 64-bit integer arithmetic */
	int64_t sum = 0;
	for (size_t i = 0; i < n; i++)
		sum += (int64_t)samples[i];
	int32_t mean = (int32_t)(sum / (int64_t)n);

	int64_t total_e = 0;
	for (size_t i = 0; i < n; i++) {
		int64_t d = (int64_t)samples[i] - (int64_t)mean;
		total_e += d * d;
	}

	/* Minimum RMS threshold (~-32 dBm0) to reject idle line noise */
	int64_t min_frame_e = (int64_t)n * 250LL * 250LL;
	if (total_e < min_frame_e)
		return 0;

	int64_t row_p[4], col_p[4];
	int r_best = 0, c_best = 0;
	int64_t r_max = -1, r_second = 0;
	int64_t c_max = -1, c_second = 0;

	for (int i = 0; i < 4; i++) {
		row_p[i] = goertzel_power_q15(samples, n, ROW_COEFF_Q15[i]);
		if (row_p[i] > r_max) {
			r_second = (r_max > 0) ? r_max : 0;
			r_max = row_p[i];
			r_best = i;
		} else if (row_p[i] > r_second) {
			r_second = row_p[i];
		}

		col_p[i] = goertzel_power_q15(samples, n, COL_COEFF_Q15[i]);
		if (col_p[i] > c_max) {
			c_second = (c_max > 0) ? c_max : 0;
			c_max = col_p[i];
			c_best = i;
		} else if (col_p[i] > c_second) {
			c_second = col_p[i];
		}
	}

	int64_t en = total_e * (int64_t)n;

	/* Both tones must be clearly above noise floor (>= 6% of total_e * n) */
	if (r_max * 100LL < en * 6LL || c_max * 100LL < en * 6LL)
		return 0;

	/* ITU-T Q.24 twist bounds: normal twist <= 8 dB (~6.5x), reverse <= 6 dB (~4.5x) */
	if (c_max * 2LL > r_max * 13LL || r_max * 2LL > c_max * 9LL)
		return 0;

	/* Dominance over next-strongest tone in same group (>= 10 dB = 10x power) */
	if (r_second > 0 && r_max < r_second * 10LL)
		return 0;
	if (c_second > 0 && c_max < c_second * 10LL)
		return 0;

	/* Parseval relation: (r_max + c_max) / (n / 2) >= 0.45 * total_e */
	if ((r_max + c_max) * 40LL < en * 9LL)
		return 0;

	/* Reject speech/square-wave false positives via 2nd harmonic check (<= 25%) */
	int64_t h2_row = goertzel_power_q15(samples, n, ROW_H2_COEFF_Q15[r_best]);
	int64_t h2_col = goertzel_power_q15(samples, n, COL_H2_COEFF_Q15[c_best]);
	if (h2_row * 4LL > r_max || h2_col * 4LL > c_max)
		return 0;

	return DTMF_MAP[r_best][c_best];
}

char dtmf_feed(struct dtmf_detector *det, const int16_t *samples, size_t n)
{
	char d = dtmf_detect_frame(samples, n);

	if (d == 0) {
		det->candidate = 0;
		det->candidate_hits = 0;
		if (det->latched) {
			if (++det->silence_hits >= 2) {
				det->latched = 0;
				det->silence_hits = 0;
			}
		}
		return 0;
	}

	det->silence_hits = 0;
	if (d == det->latched)
		return 0;

	if (d == det->candidate) {
		det->candidate_hits++;
	} else {
		det->candidate = d;
		det->candidate_hits = 1;
	}

	/* 2 consecutive 20 ms frames = 40 ms minimum tone duration (ITU-T Q.24) */
	if (det->candidate_hits >= 2) {
		det->latched = d;
		det->candidate = 0;
		det->candidate_hits = 0;
		return d;
	}

	return 0;
}
