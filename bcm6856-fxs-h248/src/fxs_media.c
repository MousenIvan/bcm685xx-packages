// SPDX-License-Identifier: GPL-2.0-or-later
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#include "dtmf.h"
#include "g711.h"
#include "fxs_media.h"

#define CHUNK FXS_JBUF_CHUNK_SAMPLES
#define CHUNKS FXS_JBUF_CHUNKS
#define FXS_CED_2100_COEFF_Q15 (-5142) /* round(32768 * 2 * cos(2*pi*2100/8000)) */

static inline int16_t sat16_i32(int32_t v)
{
	if (v > 32767)
		return 32767;
	if (v < -32768)
		return -32768;
	return (int16_t)v;
}

static inline uint16_t abs16_u16(int16_t v)
{
	return (v == INT16_MIN) ? 32768u : (uint16_t)(v < 0 ? -v : v);
}

/* =========================================================================
 * Sequence-Aware Jitter Buffer (40 ms Priming) + Pitch-Hold / Exp-Decay PLC
 * ========================================================================= */

void fxs_jbuf_reset(struct fxs_jbuf *jb)
{
	memset(jb, 0, sizeof(*jb));
	jb->plc_pitch = CHUNK;
}

bool fxs_rtp_parse_g711(const uint8_t *rbuf, size_t len, uint16_t *seq_out,
			uint32_t *ssrc_out, bool *marker_out,
			enum g711_codec *codec_out,
			const uint8_t **payload_out, size_t *plen_out)
{
	if (!rbuf || len < RTP_HDR_LEN)
		return false;
	if ((rbuf[0] >> 6) != 2)
		return false;

	size_t cc = (size_t)(rbuf[0] & 0x0f);
	size_t hdr = RTP_HDR_LEN + cc * 4u;
	if (len < hdr)
		return false;

	if (rbuf[0] & 0x10) {
		if (len < hdr + 4u)
			return false;
		size_t ext_w = ((size_t)rbuf[hdr + 2u] << 8) | rbuf[hdr + 3u];
		hdr += 4u + ext_w * 4u;
		if (len < hdr)
			return false;
	}

	size_t end = len;
	if (rbuf[0] & 0x20) {
		size_t pad = rbuf[end - 1u];
		if (pad == 0 || end - hdr < pad)
			return false;
		end -= pad;
	}

	uint8_t pt = rbuf[1] & 0x7fu;
	if (pt != 8u && pt != 0u)
		return false;

	size_t plen = end - hdr;
	if (plen < CHUNK || (plen % CHUNK) != 0)
		return false;

	if (seq_out)
		*seq_out = (uint16_t)(((uint16_t)rbuf[2] << 8) | rbuf[3]);
	if (ssrc_out)
		*ssrc_out = ((uint32_t)rbuf[8] << 24) | ((uint32_t)rbuf[9] << 16) |
			    ((uint32_t)rbuf[10] << 8) | (uint32_t)rbuf[11];
	if (marker_out)
		*marker_out = (rbuf[1] & 0x80u) != 0;
	if (codec_out)
		*codec_out = (pt == 0u) ? G711_PCMU : G711_PCMA;
	if (payload_out)
		*payload_out = rbuf + hdr;
	if (plen_out)
		*plen_out = plen;
	return true;
}

static void jbuf_clear_slots(struct fxs_jbuf *jb, uint16_t seq, uint32_t ssrc, uint8_t nchunks)
{
	memset(jb->present, 0, sizeof(jb->present));
	jb->read_idx = 0;
	jb->valid_count = 0;
	jb->base_idx = 0;
	jb->base_seq = seq;
	jb->pkt_chunks = nchunks;
	jb->last_ssrc = ssrc;
	jb->seeded = true;
	jb->primed = false;
}

void fxs_jbuf_push(struct fxs_jbuf *jb, uint16_t seq, uint32_t ssrc,
		   bool marker, enum g711_codec codec,
		   const uint8_t *payload, size_t plen, uint64_t *drops)
{
	size_t nchunks = plen / CHUNK;
	if (!jb || !payload || nchunks == 0 || nchunks > CHUNKS)
		return;

	if (!jb->seeded || ssrc != jb->last_ssrc) {
		jbuf_clear_slots(jb, seq, ssrc, (uint8_t)nchunks);
	} else if (nchunks != jb->pkt_chunks) {
		if (jb->valid_count == 0) {
			jbuf_clear_slots(jb, seq, ssrc, (uint8_t)nchunks);
		} else {
			int16_t prev_d = (int16_t)(seq - jb->base_seq);
			int64_t est = (int64_t)jb->base_idx + (int64_t)prev_d * (int64_t)jb->pkt_chunks;
			if (est < (int64_t)jb->read_idx)
				est = (int64_t)jb->read_idx;
			jb->base_idx = (uint32_t)est;
			jb->base_seq = seq;
			jb->pkt_chunks = (uint8_t)nchunks;
		}
	}

	int16_t dseq = (int16_t)(seq - jb->base_seq);
	int64_t target64 = (int64_t)jb->base_idx + (int64_t)dseq * (int64_t)jb->pkt_chunks;

	/* Talkspurt Marker bit (M=1) or massive sequence discontinuity resync */
	if (marker) {
		if (jb->valid_count == 0 || dseq < -2 || dseq > 8 ||
		    target64 > (int64_t)(jb->read_idx + CHUNKS / 2u)) {
			jbuf_clear_slots(jb, seq, ssrc, (uint8_t)nchunks);
			dseq = 0;
			target64 = 0;
		}
	} else if (dseq < -32 || dseq > 32) {
		jbuf_clear_slots(jb, seq, ssrc, (uint8_t)nchunks);
		dseq = 0;
		target64 = 0;
	}

	/* Drop late packets whose playout deadline has already passed */
	if (target64 + (int64_t)nchunks <= (int64_t)jb->read_idx) {
		if (drops)
			(*drops)++;
		return;
	}

	/* Drop duplicate packets already occupying all target chunk slots */
	if (target64 >= (int64_t)jb->read_idx &&
	    (target64 + (int64_t)nchunks - (int64_t)jb->read_idx) <= CHUNKS) {
		bool all_present = true;
		for (size_t c = 0; c < nchunks; c++) {
			uint32_t slot = ((uint32_t)target64 + (uint32_t)c) & (CHUNKS - 1u);
			if (!jb->present[slot]) {
				all_present = false;
				break;
			}
		}
		if (all_present) {
			if (drops)
				(*drops)++;
			return;
		}
	}

	/* Evict oldest buffered chunks if burst exceeds 160 ms ring capacity */
	while ((target64 + (int64_t)nchunks) - (int64_t)jb->read_idx > CHUNKS) {
		uint32_t ev_slot = jb->read_idx & (CHUNKS - 1u);
		if (jb->present[ev_slot]) {
			jb->present[ev_slot] = false;
			jb->valid_count--;
			if (drops)
				(*drops)++;
		}
		jb->read_idx++;
	}

	/* Decode and place chunks at exact sequence-ordered positions */
	for (size_t c = 0; c < nchunks; c++) {
		int64_t cidx = target64 + (int64_t)c;
		if (cidx < (int64_t)jb->read_idx)
			continue;
		uint32_t slot = (uint32_t)cidx & (CHUNKS - 1u);
		if (!jb->present[slot]) {
			g711_decode_buf(codec, payload + c * CHUNK, jb->pcm[slot], CHUNK);
			jb->present[slot] = true;
			jb->valid_count++;
		}
	}

	/* Advance reference anchor monotonically so 16-bit seq never wrap-drifts */
	if (dseq > 0) {
		jb->base_idx = (uint32_t)target64;
		jb->base_seq = seq;
	}

	/* Prime with 40 ms (4 x 10 ms chunks) initial playout cushion */
	if (!jb->primed && jb->valid_count >= FXS_JBUF_PRIME_CHUNKS)
		jb->primed = true;
}

static uint16_t plc_estimate_pitch(const int16_t hist[FXS_PLC_HIST_SAMPLES])
{
	/* Search voice fundamental period in [40..160] samples (50..200 Hz @ 8 kHz) */
	const int16_t *tail = &hist[FXS_PLC_HIST_SAMPLES - 80];
	int64_t best_corr = -1;
	uint16_t best_lag = 80;

	for (uint16_t lag = 40; lag <= 160; lag += 2) {
		const int16_t *cand = &hist[FXS_PLC_HIST_SAMPLES - 80 - lag];
		int64_t corr = 0;
		for (int i = 0; i < 80; i += 2)
			corr += (int64_t)tail[i] * (int64_t)cand[i];
		if (corr > best_corr) {
			best_corr = corr;
			best_lag = lag;
		}
	}
	return best_lag;
}

static void plc_prepare_cycle(struct fxs_jbuf *jb)
{
	uint16_t p = jb->hist_valid ? plc_estimate_pitch(jb->hist) : 80;
	const int16_t *tail = &jb->hist[FXS_PLC_HIST_SAMPLES - p];

	jb->plc_pitch = p;
	jb->plc_pos = 0;
	memcpy(jb->plc_cycle, tail, p * sizeof(int16_t));

	/* 16-sample (2 ms) seam crossfade so periodic pitch replay is click-free */
	uint16_t blend = (p >= 32) ? 16 : (p / 2);
	if (jb->hist_valid && FXS_PLC_HIST_SAMPLES >= (size_t)(p + blend)) {
		const int16_t *prev = &jb->hist[FXS_PLC_HIST_SAMPLES - p - blend];
		for (uint16_t i = 0; i < blend; i++) {
			int32_t w_new = (int32_t)(i + 1u);
			int32_t w_old = (int32_t)(blend - i - 1u);
			int32_t s = ((int32_t)jb->plc_cycle[p - blend + i] * w_old +
				     (int32_t)prev[i] * w_new) / (int32_t)blend;
			jb->plc_cycle[p - blend + i] = sat16_i32(s);
		}
	}
}

static void jbuf_push_hist(struct fxs_jbuf *jb, const int16_t chunk[CHUNK])
{
	memmove(jb->hist, jb->hist + CHUNK, (FXS_PLC_HIST_SAMPLES - CHUNK) * sizeof(int16_t));
	memcpy(jb->hist + (FXS_PLC_HIST_SAMPLES - CHUNK), chunk, CHUNK * sizeof(int16_t));
	jb->hist_valid = true;
}

static void plc_synthesize_chunk(struct fxs_jbuf *jb, int16_t out[CHUNK])
{
	if (jb->plc_loss_chunks == 0) {
		plc_prepare_cycle(jb);
		jb->plc_gain_q15 = jb->hist_valid ? 30146 : 0; /* ~0.92 initial attenuation */
	}

	jb->plc_loss_chunks++;
	jb->plc_was_active = true;

	/* Smooth exponential decay (~-4 dB per 10 ms; fades cleanly to 0 by 60 ms) */
	if (jb->plc_loss_chunks > 6 || jb->plc_gain_q15 < 128) {
		jb->plc_gain_q15 = 0;
		memset(out, 0, CHUNK * sizeof(int16_t));
		return;
	}

	uint16_t pitch = jb->plc_pitch ? jb->plc_pitch : 80;
	uint16_t pos = jb->plc_pos;
	int32_t gain = jb->plc_gain_q15;

	for (size_t i = 0; i < CHUNK; i++) {
		int32_t s = ((int32_t)jb->plc_cycle[pos] * gain + 16384) >> 15;
		out[i] = sat16_i32(s);
		pos++;
		if (pos >= pitch)
			pos = 0;
		gain = (gain * 32580) >> 15; /* 0.99426^80 = 0.631 (-4 dB / 10 ms) */
	}
	jb->plc_pos = pos;
	jb->plc_gain_q15 = gain;
}

void fxs_jbuf_pop_20ms(struct fxs_jbuf *jb, int16_t out_pcm[PCM_FRAME_SAMPLES])
{
	if (!jb || !jb->primed) {
		memset(out_pcm, 0, PCM_FRAME_BYTES);
		return;
	}

	for (size_t c = 0; c < 2u; c++) {
		int16_t *dst = out_pcm + c * CHUNK;
		uint32_t slot = jb->read_idx & (CHUNKS - 1u);

		if (jb->present[slot]) {
			memcpy(dst, jb->pcm[slot], CHUNK * sizeof(int16_t));
			jb->present[slot] = false;
			jb->valid_count--;
			jb->read_idx++;

			/* 2 ms (16-sample) overlap-add crossfade on recovery from PLC */
			if (jb->plc_was_active && jb->plc_gain_q15 > 0) {
				uint16_t pitch = jb->plc_pitch ? jb->plc_pitch : 80;
				uint16_t pos = jb->plc_pos;
				int32_t gain = jb->plc_gain_q15;
				for (int i = 0; i < 16; i++) {
					int32_t plc_s = ((int32_t)jb->plc_cycle[pos] * gain + 16384) >> 15;
					int32_t mix = (plc_s * (16 - i) + (int32_t)dst[i] * i) >> 4;
					dst[i] = sat16_i32(mix);
					if (++pos >= pitch)
						pos = 0;
				}
			}
			jb->plc_was_active = false;
			jb->plc_loss_chunks = 0;
			jbuf_push_hist(jb, dst);
		} else {
			/* Advance read_idx across a lost hole if newer packets are queued ahead */
			if (jb->valid_count > 0)
				jb->read_idx++;
			plc_synthesize_chunk(jb, dst);
			if (jb->valid_count == 0 && jb->plc_loss_chunks >= 6) {
				/* Talkspurt ended: re-arm 40 ms priming cushion for next burst */
				jb->primed = false;
				jb->plc_was_active = false;
				jb->plc_loss_chunks = 0;
			}
		}
	}
}

/* =========================================================================
 * 256-Tap (32 ms) Q15 NLMS Hybrid Echo Canceller with Geigel DTD
 * ========================================================================= */

void fxs_ec_reset(struct fxs_ec *ec)
{
	memset(ec, 0, sizeof(*ec));
}

bool fxs_ec_detect_2100hz(const int16_t *samples, size_t n)
{
	if (!samples || n < 80)
		return false;
	if (n > 512)
		n = 512;

	int64_t total_e = 0;
	int32_t s1 = 0, s2 = 0;
	for (size_t i = 0; i < n; i++) {
		int32_t x = samples[i];
		total_e += (int64_t)x * (int64_t)x;
		int32_t cs1 = (int32_t)(((int64_t)FXS_CED_2100_COEFF_Q15 * s1 + 16384LL) >> 15);
		int32_t s0 = x + cs1 - s2;
		s2 = s1;
		s1 = s0;
	}

	/* Require >= -30 dBm0 active signal and >= 65% narrowband 2100 Hz energy */
	if (total_e < (int64_t)n * 300LL * 300LL)
		return false;

	int64_t cs1_f = ((int64_t)FXS_CED_2100_COEFF_Q15 * s1 + 16384LL) >> 15;
	int64_t p2100 = (int64_t)s1 * s1 + (int64_t)s2 * s2 - cs1_f * s2;
	if (p2100 <= 0)
		return false;

	/* Goertzel power = (n / 2) * tone_energy -> 2 * p2100 / n >= 0.65 * total_e */
	return (p2100 * 40LL) >= (total_e * (int64_t)n * 13LL);
}

void fxs_ec_process(struct fxs_ec *ec, const int16_t *far_ref,
		    const int16_t *near_mic, int16_t *clean_out,
		    size_t n, bool bypass)
{
	if (!ec || !near_mic || !clean_out || n == 0)
		return;

	if (!far_ref) {
		memcpy(clean_out, near_mic, n * sizeof(int16_t));
		return;
	}

	/* ITU-T G.168 2100 Hz fax/modem CED/ANS/ANSam tone disabler */
	if (fxs_ec_detect_2100hz(far_ref, n) || fxs_ec_detect_2100hz(near_mic, n)) {
		if (++ec->tone_2100_hits >= 2) {
			ec->tone_bypass = true;
			memset(ec->w, 0, sizeof(ec->w));
		}
		ec->silence_frames = 0;
	} else {
		ec->tone_2100_hits = 0;
		if (ec->tone_bypass) {
			int64_t e = 0;
			for (size_t i = 0; i < n; i++) {
				e += (int64_t)far_ref[i] * far_ref[i] +
				     (int64_t)near_mic[i] * near_mic[i];
			}
			if (e < (int64_t)n * 120LL * 120LL) {
				if (++ec->silence_frames >= 20) /* 400 ms silence re-enables EC */
					ec->tone_bypass = false;
			} else {
				ec->silence_frames = 0;
			}
		}
	}

	if (bypass || ec->tone_bypass) {
		memcpy(clean_out, near_mic, n * sizeof(int16_t));
		return;
	}

	const int64_t min_adapt_pow = (int64_t)FXS_EC_TAPS * 120LL * 120LL;
	const int64_t nlms_reg = 4096000LL;

	for (size_t i = 0; i < n; i++) {
		int16_t ref = far_ref[i];
		int16_t mic = near_mic[i];

		/* Update O(1) doubled circular delay line and exact sliding L2 norm */
		uint16_t new_pos = (ec->pos == 0) ? (FXS_EC_TAPS - 1u) : (uint16_t)(ec->pos - 1u);
		int16_t old_ref = ec->x[new_pos];
		ec->x_pow += (int64_t)ref * (int64_t)ref - (int64_t)old_ref * (int64_t)old_ref;
		if (ec->x_pow < 0)
			ec->x_pow = 0;
		ec->x[new_pos] = ref;
		ec->x[new_pos + FXS_EC_TAPS] = ref;
		ec->pos = new_pos;

		/* Update 16x16 block peak tracker for Geigel double-talk detector */
		uint16_t aref = abs16_u16(ref);
		if (aref > ec->cur_blk_max)
			ec->cur_blk_max = aref;
		if (++ec->sub_idx >= 16u) {
			memmove(&ec->blk_max[1], &ec->blk_max[0],
				(sizeof(ec->blk_max) / sizeof(ec->blk_max[0]) - 1u) * sizeof(uint16_t));
			ec->blk_max[0] = ec->cur_blk_max;
			ec->cur_blk_max = 0;
			ec->sub_idx = 0;
		}
		uint16_t max_ref = ec->cur_blk_max;
		for (size_t b = 0; b < sizeof(ec->blk_max) / sizeof(ec->blk_max[0]); b++) {
			if (ec->blk_max[b] > max_ref)
				max_ref = ec->blk_max[b];
		}

		/* 256-tap contiguous Q15 FIR echo estimate */
		const int16_t *xp = &ec->x[new_pos];
		int64_t acc = 0;
		for (int k = 0; k < FXS_EC_TAPS; k++)
			acc += (int64_t)ec->w[k] * (int64_t)xp[k];
		int32_t y_hat = (int32_t)((acc + 16384LL) >> 15);
		int32_t err32 = (int32_t)mic - y_hat;
		int16_t err = sat16_i32(err32);
		clean_out[i] = err;

		/* 2 ms (16-sample) zero-latency lookahead Geigel double-talk detector */
		if ((i & 15u) == 0u) {
			uint16_t pre_max_ref = ec->cur_blk_max;
			for (size_t b = 0; b < sizeof(ec->blk_max) / sizeof(ec->blk_max[0]); b++) {
				if (ec->blk_max[b] > pre_max_ref)
					pre_max_ref = ec->blk_max[b];
			}
			size_t look = (n - i < 16u) ? (n - i) : 16u;
			uint16_t pre_mic_max = 0;
			for (size_t j = 0; j < look; j++) {
				uint16_t ar = abs16_u16(far_ref[i + j]);
				uint16_t am = abs16_u16(near_mic[i + j]);
				if (ar > pre_max_ref)
					pre_max_ref = ar;
				if (am > pre_mic_max)
					pre_mic_max = am;
			}
			if (pre_mic_max > 256u &&
			    (uint32_t)pre_mic_max > (((uint32_t)pre_max_ref * 18432u) >> 15))
				ec->dtd_hangover = 240;
		}

		/* Geigel double-talk detector (-5 dB worst-case hybrid ERL threshold, 30 ms hangover) */
		uint16_t amic = abs16_u16(mic);
		if (amic > 256u && (uint32_t)amic > (((uint32_t)max_ref * 18432u) >> 15))
			ec->dtd_hangover = 240;

		if (ec->dtd_hangover > 0) {
			ec->dtd_hangover--;
			continue;
		}

		/* Normalized Q15 LMS tap update (mu = 0.375) when far-end excitation is active */
		if (ec->x_pow > min_adapt_pow && err != 0) {
			int64_t denom = ec->x_pow + nlms_reg;
			int32_t gain_q35 = (int32_t)(((int64_t)err * (12288LL << 20)) / denom);
			if (gain_q35 != 0) {
				for (int k = 0; k < FXS_EC_TAPS; k++) {
					int32_t dw = (int32_t)(((int64_t)gain_q35 * (int64_t)xp[k] +
								(1LL << 19)) >> 20);
					ec->w[k] = sat16_i32((int32_t)ec->w[k] + dw);
				}
			}
		}
	}
}

struct sender {
	uint16_t seq;
	uint32_t timestamp, ssrc;
	uint8_t audio[PCM_FRAME_SAMPLES * 3];
	size_t used;
	struct dtmf_detector detector;
	int event, repeats;
	unsigned duration;
	uint32_t onset;
};

static void send_payload(struct fxs_media *st, const struct sockaddr_in *peer,
			 struct sender *tx, unsigned pt, uint32_t ts,
			 const uint8_t *data, size_t bytes)
{
	uint8_t pkt[RTP_HDR_LEN + 2 * PCM_FRAME_SAMPLES];
	pkt[0] = 0x80;
	pkt[1] = (uint8_t)pt;
	uint16_t seq = htons(tx->seq++);
	uint32_t stamp = htonl(ts), ssrc = htonl(tx->ssrc);
	memcpy(pkt + 2, &seq, 2);
	memcpy(pkt + 4, &stamp, 4);
	memcpy(pkt + 8, &ssrc, 4);
	memcpy(pkt + RTP_HDR_LEN, data, bytes);
	if (sendto(st->rtp_sock, pkt, bytes + RTP_HDR_LEN, 0,
		   (const struct sockaddr *)peer, sizeof(*peer)) > 0) {
		atomic_fetch_add_explicit(&st->rtp_tx, 1ULL, memory_order_relaxed);
	}
}

static void transmit_frame(struct fxs_media *st, const struct sockaddr_in *peer,
			   struct sender *tx, const int16_t *pcm, enum g711_codec codec,
			   size_t samples, int event_pt)
{
	uint32_t now = tx->timestamp;
	tx->timestamp += PCM_FRAME_SAMPLES;
	if (event_pt) {
		char key = dtmf_feed(&tx->detector, pcm, PCM_FRAME_SAMPLES);
		const char *keys = "0123456789*#ABCD";
		const char *match = key ? strchr(keys, key) : NULL;
		if (match) {
			tx->event = (int)(match - keys);
			tx->onset = now;
			tx->duration = 0;
			tx->repeats = 3;
			tx->used = 0;
		}
		if (tx->repeats) {
			/* RFC 4733: one timestamp, cumulative duration, three end packets. */
			bool end = !tx->detector.latched || tx->duration >= 65280;
			if (!end || !tx->duration)
				tx->duration += PCM_FRAME_SAMPLES;
			uint8_t event[4] = { (uint8_t)tx->event, (uint8_t)(10 | (end ? 128 : 0)),
					     (uint8_t)(tx->duration >> 8), (uint8_t)tx->duration };
			send_payload(st, peer, tx, (unsigned)event_pt | (tx->onset == now ? 128u : 0),
				     tx->onset, event, sizeof(event));
			if (end)
				tx->repeats--;
			return;
		}
		/* Suppress the first candidate frame to avoid sending the key twice. */
		if (tx->detector.candidate)
			memset(tx->audio + tx->used, codec == G711_PCMA ? 0xd5 : 0xff, PCM_FRAME_SAMPLES);
		else
			g711_encode_buf(codec, pcm, tx->audio + tx->used, PCM_FRAME_SAMPLES);
	} else {
		g711_encode_buf(codec, pcm, tx->audio + tx->used, PCM_FRAME_SAMPLES);
	}
	tx->used += PCM_FRAME_SAMPLES;
	while (tx->used >= samples) {
		send_payload(st, peer, tx, (unsigned)codec, tx->timestamp - (uint32_t)tx->used,
			     tx->audio, samples);
		tx->used -= samples;
		memmove(tx->audio, tx->audio + samples, tx->used);
	}
}

volatile sig_atomic_t g_stop = 0;

static void on_sig(int sig)
{
	(void)sig;
	g_stop = 1;
}

int64_t now_mono_ms(void)
{
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
		return 0;
	return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

void log_msg(const char *lvl, const char *fmt, ...)
{
	va_list ap;
	fprintf(stderr, "%s [%s] ", daemon_name, lvl);
	va_start(ap, fmt);
	vfprintf(stderr, fmt, ap);
	va_end(ap);
	fputc('\n', stderr);
	fflush(stderr);
}

static int ensure_dir_mode(const char *path, mode_t mode)
{
	struct stat st;
	if (lstat(path, &st) == 0) {
		if (S_ISDIR(st.st_mode)) {
			(void)chmod(path, mode);
			return 0;
		}
		return -1;
	}
	if (mkdir(path, mode) != 0 && errno != EEXIST)
		return -1;
	(void)chmod(path, mode);
	return 0;
}

static int sysfs_write(const struct fxs_media *st, const char *attr, const char *val)
{
	char path[256];
	int r = snprintf(path, sizeof(path), "%s/%s", st->fxs_sys, attr);
	if (r <= 0 || (size_t)r >= sizeof(path))
		return -1;
	int fd = open(path, O_WRONLY | O_CLOEXEC);
	if (fd < 0)
		return -1;
	ssize_t n = write(fd, val, strlen(val));
	close(fd);
	return n == (ssize_t)strlen(val) ? 0 : -1;
}

int sysfs_read_hook(const struct fxs_media *st)
{
	char path[256];
	char buf[16];
	int r = snprintf(path, sizeof(path), "%s/hook", st->fxs_sys);
	if (r <= 0 || (size_t)r >= sizeof(path))
		return -1;
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return -1;
	ssize_t n = read(fd, buf, sizeof(buf) - 1);
	close(fd);
	if (n <= 0)
		return -1;
	buf[n] = '\0';
	return (buf[0] == '1') ? 1 : 0;
}

static const char *tone_to_sysfs(int tone)
{
	switch (tone) {
	case FXS_TONE_DIAL:     return "dial";
	case FXS_TONE_US_DIAL:  return "us_dial";
	case FXS_TONE_JP_DIAL:  return "jp_dial";
	case FXS_TONE_BUSY:     return "busy";
	case FXS_TONE_RINGBACK: return "ringback";
	case FXS_TONE_CED:      return "ced";
	case FXS_TONE_1KHZ:     return "1khz";
	default:                return "off";
	}
}

void fxs_set_tone(struct fxs_media *st, int tone)
{
	pthread_mutex_lock(&st->audio_lock);
	st->want_tone = tone;
	st->tone_dirty = true;
	bool open_now = st->audio_want;
	pthread_mutex_unlock(&st->audio_lock);

	if (!open_now)
		(void)sysfs_write(st, "tone", tone_to_sysfs(tone));
}

static void prepare_ring(struct fxs_media *st, bool on)
{
	pthread_mutex_lock(&st->audio_lock);
	st->ring_active = on;
	if (on && !st->audio_want && st->audio_open) {
		/* Wait briefly for audio thread teardown to finish closing /dev/fxs0
		 * so its final STANDBY ioctl cannot race with and cancel incoming ring. */
		struct timespec ts;
		clock_gettime(CLOCK_MONOTONIC, &ts);
		ts.tv_nsec += 100000000L;
		if (ts.tv_nsec >= 1000000000L) {
			ts.tv_sec++;
			ts.tv_nsec -= 1000000000L;
		}
		while (st->audio_open && !st->audio_want && !g_stop) {
			if (pthread_cond_timedwait(&st->audio_cond, &st->audio_lock, &ts) == ETIMEDOUT)
				break;
		}
	}
	pthread_mutex_unlock(&st->audio_lock);
}

void fxs_set_ring(struct fxs_media *st, bool on)
{
	prepare_ring(st, on);
	(void)sysfs_write(st, "ring", on ? "1" : "0");
}

void fxs_ring_caller(struct fxs_media *st, const char *format, const char *caller)
{
	/* Analogue displays accept digits only. Preserve the country code. */
	const char *digits = caller + (*caller == '+');
	if (!*digits || !strcmp(format, "off") || strlen(digits) > 20 ||
	    digits[strspn(digits, "0123456789")]) {
		fxs_set_ring(st, true);
		return;
	}
	prepare_ring(st, true);
	time_t now = time(NULL);
	struct tm local;
	char stamp[9], value[40];
	if (localtime_r(&now, &local) && strftime(stamp, sizeof(stamp), "%m%d%H%M", &local)) {
		int n = snprintf(value, sizeof(value), "%s %s %s", format, stamp, digits);
		if (n > 0 && (size_t)n < sizeof(value) && !sysfs_write(st, "ring_cid", value))
			return;
	}
	LOGW("FXS caller ID unavailable, using plain ringing");
	(void)sysfs_write(st, "ring", "1");
}

static void dtmf_queue_push(struct fxs_media *st, char digit)
{
	size_t next = (st->dtmf_head + 1) % DTMF_QUEUE_CAP;
	if (next != st->dtmf_tail) {
		st->dtmf_q[st->dtmf_head] = digit;
		st->dtmf_head = next;
	}
}

char dtmf_queue_pop(struct fxs_media *st)
{
	char d = 0;
	pthread_mutex_lock(&st->audio_lock);
	if (st->dtmf_tail != st->dtmf_head) {
		d = st->dtmf_q[st->dtmf_tail];
		st->dtmf_tail = (st->dtmf_tail + 1) % DTMF_QUEUE_CAP;
	}
	pthread_mutex_unlock(&st->audio_lock);
	return d;
}

void dtmf_queue_clear(struct fxs_media *st)
{
	pthread_mutex_lock(&st->audio_lock);
	st->dtmf_head = st->dtmf_tail = 0;
	pthread_mutex_unlock(&st->audio_lock);
}

/* Read exact N bytes from /dev/fxs0 with poll timeout so stop/on-hook exits promptly */
static ssize_t fxs_read_frame(int fd, int16_t *pcm, struct fxs_media *st)
{
	uint8_t *dst = (uint8_t *)pcm;
	size_t got = 0;

	while (got < PCM_FRAME_BYTES && !g_stop) {
		pthread_mutex_lock(&st->audio_lock);
		bool want = st->audio_want;
		pthread_mutex_unlock(&st->audio_lock);
		if (!want)
			return 0;

		struct pollfd pfd = { .fd = fd, .events = POLLIN };
		int pr = poll(&pfd, 1, 40);
		if (pr < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		if (pr == 0)
			continue;
		if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL))
			return -1;

		ssize_t n = read(fd, dst + got, PCM_FRAME_BYTES - got);
		if (n < 0) {
			if (errno == EINTR || errno == EAGAIN)
				continue;
			return -1;
		}
		if (n == 0)
			return 0;
		got += (size_t)n;
	}
	return (got == PCM_FRAME_BYTES) ? (ssize_t)got : 0;
}

static void drain_rtp_socket(int sock)
{
	uint8_t tmp[512];
	for (unsigned int i = 0; i < 128; i++) {
		if (recv(sock, tmp, sizeof(tmp), MSG_DONTWAIT) <= 0)
			break;
	}
}

static void *audio_thread_main(void *arg)
{
	struct fxs_media *st = (struct fxs_media *)arg;
	struct fxs_jbuf jbuf;
	struct fxs_ec ec;
	int16_t prev_tx_pcm[PCM_FRAME_SAMPLES];
	struct dtmf_detector dtmf;
	struct sender tx = {
		.seq = (uint16_t)(getpid() ^ (unsigned)time(NULL)),
		.ssrc = ((uint32_t)getpid() << 16) ^ (uint32_t)time(NULL) ^ 0x5A3C9617u
	};
	uint32_t last_rtp_gen = 0;
	int fxs_fd = -1;
	bool tone_cleared_for_rtp = false;

	dtmf_reset(&dtmf);
	fxs_jbuf_reset(&jbuf);
	fxs_ec_reset(&ec);
	memset(prev_tx_pcm, 0, sizeof(prev_tx_pcm));

	while (!g_stop) {
		pthread_mutex_lock(&st->audio_lock);
		while (!g_stop && !st->audio_want) {
			struct timespec ts;
			clock_gettime(CLOCK_MONOTONIC, &ts);
			ts.tv_nsec += 100000000L;
			if (ts.tv_nsec >= 1000000000L) {
				ts.tv_sec++;
				ts.tv_nsec -= 1000000000L;
			}
			(void)pthread_cond_timedwait(&st->audio_cond, &st->audio_lock, &ts);
		}
		bool want = st->audio_want;
		pthread_mutex_unlock(&st->audio_lock);

		if (g_stop || !want)
			continue;

		fxs_fd = open(st->fxs_dev, O_RDWR | O_CLOEXEC);
		if (fxs_fd < 0) {
			LOGE("Cannot open %s: %s", st->fxs_dev, strerror(errno));
			usleep(100000);
			continue;
		}
		pthread_mutex_lock(&st->audio_lock);
		st->audio_open = true;
		pthread_mutex_unlock(&st->audio_lock);

		int active = FXS_STATE_ACTIVE;
		(void)ioctl(fxs_fd, FXS_IOC_SET_STATE, &active);

		dtmf_reset(&dtmf);
		fxs_jbuf_reset(&jbuf);
		fxs_ec_reset(&ec);
		memset(prev_tx_pcm, 0, sizeof(prev_tx_pcm));
		tone_cleared_for_rtp = false;

		while (!g_stop) {
			pthread_mutex_lock(&st->audio_lock);
			want = st->audio_want;
			bool rtp_on = st->rtp_active;
			bool transmit = st->transmit, receive = st->receive;
			size_t samples = (size_t)st->packet_samples;
			int event_pt = st->event_pt;
			uint32_t rgen = st->rtp_gen;
			struct sockaddr_in peer = st->rtp_peer;
			enum g711_codec codec = st->rtp_codec;
			bool dtmf_on = st->dtmf_enabled;
			bool ec_off = st->ec_disabled;
			int req_tone = st->want_tone;
			bool tdirty = st->tone_dirty;
			st->tone_dirty = false;
			pthread_mutex_unlock(&st->audio_lock);

			if (!want)
				break;

			if (tdirty && !rtp_on) {
				(void)ioctl(fxs_fd, FXS_IOC_SET_TONE, &req_tone);
			}

			if (rtp_on && rgen != last_rtp_gen) {
				last_rtp_gen = rgen;
				tx.used = 0;
				tx.repeats = 0;
				dtmf_reset(&tx.detector);
				fxs_jbuf_reset(&jbuf);
				fxs_ec_reset(&ec);
				memset(prev_tx_pcm, 0, sizeof(prev_tx_pcm));
				drain_rtp_socket(st->rtp_sock);
				tone_cleared_for_rtp = false;
			}

			if (rtp_on && !tone_cleared_for_rtp) {
				int off = FXS_TONE_OFF;
				(void)ioctl(fxs_fd, FXS_IOC_SET_TONE, &off);
				tone_cleared_for_rtp = true;
			}

			/* Paced by 8 kHz hardware clock: exactly 160 samples = 20 ms */
			int16_t rx_pcm[PCM_FRAME_SAMPLES];
			ssize_t r = fxs_read_frame(fxs_fd, rx_pcm, st);
			if (r <= 0) {
				if (r < 0)
					LOGW("FXS PCM read error: %s", strerror(errno));
				break;
			}

			if (!rtp_on) {
				/* Pre-media dialing phase: detect DTMF in-process */
				if (dtmf_on) {
					char d = dtmf_feed(&dtmf, rx_pcm, PCM_FRAME_SAMPLES);
					if (d) {
						int off = FXS_TONE_OFF;
						(void)ioctl(fxs_fd, FXS_IOC_SET_TONE, &off);
						pthread_mutex_lock(&st->audio_lock);
						st->want_tone = FXS_TONE_OFF;
						dtmf_queue_push(st, d);
						pthread_mutex_unlock(&st->audio_lock);
					}
				}
				/* Discard any stray RTP packets while idle */
				drain_rtp_socket(st->rtp_sock);
				memset(prev_tx_pcm, 0, sizeof(prev_tx_pcm));
				continue;
			}

			/* Near-end hybrid echo cancellation (bypassed during DTMF / 2100 Hz tones) */
			int16_t clean_rx[PCM_FRAME_SAMPLES];
			bool dtmf_busy = (tx.repeats > 0 || tx.detector.candidate != 0 ||
					  tx.detector.latched != 0 ||
					  dtmf_detect_frame(rx_pcm, PCM_FRAME_SAMPLES) != 0);
			fxs_ec_process(&ec, prev_tx_pcm, rx_pcm, clean_rx,
				       PCM_FRAME_SAMPLES, ec_off || dtmf_busy);

			if (transmit)
				transmit_frame(st, &peer, &tx, clean_rx, codec, samples, event_pt);

			/* Active RTP RX: bounded per-tick drain with strict peer IP/port & RFC 3550 validation */
			uint64_t bad_src_batch = 0;
			uint64_t rx_batch = 0;
			uint64_t drop_batch = 0;
			for (unsigned int pkts = 0; pkts < 64; pkts++) {
				uint8_t rbuf[512];
				struct sockaddr_in from;
				socklen_t flen = sizeof(from);
				ssize_t n = recvfrom(st->rtp_sock, rbuf, sizeof(rbuf), MSG_DONTWAIT,
						     (struct sockaddr *)&from, &flen);
				if (n <= 0)
					break;

				/* Strict peer IP check; port check with optional symmetric-NAT learning */
				if (from.sin_addr.s_addr != peer.sin_addr.s_addr ||
				    (!st->symmetric_rtp && from.sin_port != peer.sin_port)) {
					bad_src_batch++;
					continue;
				}

				if (!receive)
					continue;

				uint16_t seq = 0;
				uint32_t ssrc = 0;
				bool marker = false;
				enum g711_codec rx_c = G711_PCMA;
				const uint8_t *payload = NULL;
				size_t plen = 0;
				if (!fxs_rtp_parse_g711(rbuf, (size_t)n, &seq, &ssrc,
							&marker, &rx_c, &payload, &plen))
					continue;

				/* Only learn symmetric RTP port after validating RFC 3550 G.711 packet */
				if (st->symmetric_rtp && from.sin_port != peer.sin_port && from.sin_port != 0) {
					peer.sin_port = from.sin_port;
					pthread_mutex_lock(&st->audio_lock);
					if (st->rtp_gen == rgen) {
						st->rtp_peer.sin_port = from.sin_port;
						st->peer_port = ntohs(from.sin_port);
					}
					pthread_mutex_unlock(&st->audio_lock);
				}

				fxs_jbuf_push(&jbuf, seq, ssrc, marker, rx_c,
					      payload, plen, &drop_batch);
				rx_batch++;
			}
			if (bad_src_batch)
				atomic_fetch_add_explicit(&st->rtp_bad_src, bad_src_batch, memory_order_relaxed);
			if (rx_batch)
				atomic_fetch_add_explicit(&st->rtp_rx, rx_batch, memory_order_relaxed);
			if (drop_batch)
				atomic_fetch_add_explicit(&st->rtp_drops, drop_batch, memory_order_relaxed);

			/* Play exactly 20 ms to /dev/fxs0 (sequence-ordered RTP or smooth PLC) */
			int16_t tx_pcm[PCM_FRAME_SAMPLES];
			if (receive)
				fxs_jbuf_pop_20ms(&jbuf, tx_pcm);
			else
				memset(tx_pcm, 0, sizeof(tx_pcm));
			memcpy(prev_tx_pcm, tx_pcm, sizeof(prev_tx_pcm));

			ssize_t wn = write(fxs_fd, tx_pcm, sizeof(tx_pcm));
			if (wn < 0 && errno != EINTR && errno != EAGAIN) {
				LOGW("FXS PCM write error: %s", strerror(errno));
				break;
			}
		}

		/* Cleanly stop tones & put SLIC back to standby (unless incoming ring took over) */
		int off = FXS_TONE_OFF;
		int stby = FXS_STATE_STANDBY;
		pthread_mutex_lock(&st->audio_lock);
		bool set_standby = (!st->ring_active && !st->audio_want);
		pthread_mutex_unlock(&st->audio_lock);
		(void)ioctl(fxs_fd, FXS_IOC_SET_TONE, &off);
		if (set_standby)
			(void)ioctl(fxs_fd, FXS_IOC_SET_STATE, &stby);
		close(fxs_fd);
		fxs_fd = -1;
		pthread_mutex_lock(&st->audio_lock);
		st->audio_open = false;
		pthread_cond_broadcast(&st->audio_cond);
		pthread_mutex_unlock(&st->audio_lock);
	}

	return NULL;
}

void json_escape(FILE *f, const char *s)
{
	fputc('"', f);
	if (s) {
		for (; *s; s++) {
			unsigned char c = (unsigned char)*s;
			if (c == '"' || c == '\\') {
				fputc('\\', f);
				fputc((char)c, f);
			} else if (c >= 0x20 && c < 0x7f) {
				fputc((char)c, f);
			}
		}
	}
	fputc('"', f);
}

bool is_valid_rtp_peer_ip(const struct fxs_media *st, const struct in_addr *addr)
{
	uint32_t ip = ntohl(addr->s_addr);
	uint8_t a = (uint8_t)(ip >> 24);
	uint8_t b = (uint8_t)((ip >> 16) & 0xffu);

	/* Reject 0.0.0.0/8, loopback 127.0.0.0/8, link-local 169.254.0.0/16,
	 * multicast 224.0.0.0/4, reserved/broadcast 240.0.0.0/4. */
	if (a == 0 || a == 127 || a >= 224)
		return false;
	if (a == 169 && b == 254)
		return false;

	struct in_addr local;
	if (inet_pton(AF_INET, st->local_ip, &local) == 1 &&
	    local.s_addr == addr->s_addr)
		return false;

	return true;
}

void media_set_rtp_peer(struct fxs_media *st, const char *ip, uint16_t port,
			enum g711_codec codec)
{
	media_configure_rtp(st, ip, port, codec, true, true, 20, 0);
}

void media_configure_rtp(struct fxs_media *st, const char *ip, uint16_t port,
			 enum g711_codec codec, bool transmit, bool receive,
			 int ptime_ms, int event_pt)
{
	if (!ip || strcmp(ip, "0.0.0.0") == 0 || (!transmit && !receive)) {
		media_stop_rtp(st);
		return;
	}

	struct sockaddr_in peer;
	memset(&peer, 0, sizeof(peer));
	peer.sin_family = AF_INET;
	peer.sin_port = htons(port);
	if (port == 0 || inet_pton(AF_INET, ip, &peer.sin_addr) != 1 ||
	    !is_valid_rtp_peer_ip(st, &peer.sin_addr)) {
		LOGW("Rejected invalid/disallowed RTP peer %s:%u in SDP",
		     ip ? ip : "(null)", (unsigned)port);
		media_stop_rtp(st);
		return;
	}

	pthread_mutex_lock(&st->audio_lock);
	st->rtp_peer = peer;
	snprintf(st->peer_ip, sizeof(st->peer_ip), "%s", ip);
	st->peer_port = port;
	st->rtp_codec = codec;
	st->transmit = transmit;
	st->receive = receive;
	st->packet_samples = (ptime_ms >= 10 && ptime_ms <= 40 && !(ptime_ms % 10)) ?
			     ptime_ms * 8 : PCM_FRAME_SAMPLES;
	st->event_pt = event_pt >= 96 && event_pt <= 127 ? event_pt : 0;
	st->rtp_active = true;
	st->dtmf_enabled = false;
	st->rtp_gen++;
	pthread_cond_signal(&st->audio_cond);
	pthread_mutex_unlock(&st->audio_lock);

	LOGI("RTP media active: %s:%u <-> %s:%u (%s)",
	     st->local_ip, (unsigned)st->rtp_port,
	     ip, (unsigned)port, codec == G711_PCMU ? "PCMU" : "PCMA");
}

void media_stop_rtp(struct fxs_media *st)
{
	pthread_mutex_lock(&st->audio_lock);
	st->rtp_active = false;
	st->peer_ip[0] = '\0';
	st->peer_port = 0;
	memset(&st->rtp_peer, 0, sizeof(st->rtp_peer));
	pthread_mutex_unlock(&st->audio_lock);
}

int bind_udp(const char *ip, uint16_t port, const char *ifname)
{
	int fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	if (fd < 0)
		return -1;

	int one = 1;
	(void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	if (ifname && ifname[0]) {
		if (setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE,
			       ifname, (socklen_t)(strlen(ifname) + 1)) != 0) {
			LOGW("SO_BINDTODEVICE(%s) failed: %s (continuing with IP bind %s:%u)",
			     ifname, strerror(errno), ip ? ip : "*", (unsigned)port);
		}
	}

	struct sockaddr_in addr;
	memset(&addr, 0, sizeof(addr));
	addr.sin_family = AF_INET;
	addr.sin_port = htons(port);
	if (ip && ip[0] && strcmp(ip, "0.0.0.0") != 0) {
		if (inet_pton(AF_INET, ip, &addr.sin_addr) != 1) {
			close(fd);
			return -1;
		}
	} else {
		addr.sin_addr.s_addr = htonl(INADDR_ANY);
	}

	if (bind(fd, (const struct sockaddr *)&addr, sizeof(addr)) != 0) {
		close(fd);
		return -1;
	}
	return fd;
}

int fxs_lock(const char *path)
{
	if (!strcmp(path, FXS_LOCK_PATH) && ensure_dir_mode(FXS_RUN_DIR, 0700))
		return -1;
	int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
	if (fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) != 0) {
		close(fd);
		return -1;
	}
	return fd;
}

bool fxs_audio_want(struct fxs_media *st, bool want, bool detect)
{
	pthread_mutex_lock(&st->audio_lock);
	st->audio_want = want;
	bool ready = st->rtp_active;
	st->dtmf_enabled = want && detect && !ready;
	pthread_cond_signal(&st->audio_cond);
	pthread_mutex_unlock(&st->audio_lock);
	return ready;
}

void fxs_detect_digits(struct fxs_media *st, bool detect)
{
	pthread_mutex_lock(&st->audio_lock);
	st->dtmf_enabled = detect;
	pthread_mutex_unlock(&st->audio_lock);
}

int fxs_media_start(struct fxs_media *st, const char *dev, const char *sys,
		    const char *ip, uint16_t port, const char *ifname,
		    bool symmetric, enum g711_codec codec, int profile)
{
	st->fxs_dev = dev;
	st->fxs_sys = sys;
	st->local_ip = ip;
	st->rtp_port = port;
	st->symmetric_rtp = symmetric;
	st->rtp_codec = codec;
	st->rtp_sock = bind_udp(ip, port, ifname);
	if (st->rtp_sock < 0) {
		LOGE("Failed to bind RTP UDP %s:%u: %s", ip, (unsigned)port, strerror(errno));
		return -1;
	}

	signal(SIGINT, on_sig);
	signal(SIGTERM, on_sig);
	signal(SIGPIPE, SIG_IGN);

	pthread_mutex_init(&st->audio_lock, NULL);
	{
		pthread_condattr_t cattr;
		pthread_condattr_init(&cattr);
		pthread_condattr_setclock(&cattr, CLOCK_MONOTONIC);
		pthread_cond_init(&st->audio_cond, &cattr);
		pthread_condattr_destroy(&cattr);
	}

	/* Take explicit control of SLIC hardware */
	if (sysfs_write(st, "auto_mode", "0") < 0)
		LOGW("Could not set %s/auto_mode=0", sys);
	(void)sysfs_write(st, "ac_profile",
			  profile == FXS_AC_PROFILE_600R ? "600r" :
			  profile == FXS_AC_PROFILE_RAW ? "raw" : "cn");
	(void)sysfs_write(st, "highpass", "1");
	(void)sysfs_write(st, "ring", "0");
	(void)sysfs_write(st, "tone", "off");
	(void)sysfs_write(st, "state", "standby");

	int err = pthread_create(&st->audio_tid, NULL, audio_thread_main, st);
	if (err != 0) {
		LOGE("Failed to start audio thread: %s", strerror(err));
		fxs_media_stop(st);
		return -1;
	}
	st->audio_thread_started = true;
	return 0;
}

void fxs_media_stop(struct fxs_media *st)
{
	g_stop = 1;
	pthread_mutex_lock(&st->audio_lock);
	st->audio_want = false;
	st->rtp_active = false;
	pthread_cond_signal(&st->audio_cond);
	pthread_mutex_unlock(&st->audio_lock);

	if (st->audio_thread_started)
		pthread_join(st->audio_tid, NULL);

	(void)sysfs_write(st, "ring", "0");
	(void)sysfs_write(st, "tone", "off");
	(void)sysfs_write(st, "state", "standby");
	(void)sysfs_write(st, "auto_mode", "1");
	pthread_cond_destroy(&st->audio_cond);
	pthread_mutex_destroy(&st->audio_lock);

	if (st->rtp_sock >= 0)
		close(st->rtp_sock);
}
