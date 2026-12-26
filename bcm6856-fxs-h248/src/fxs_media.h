// SPDX-License-Identifier: GPL-2.0-or-later
/* Common FXS line, PCM and RTP support for the voice daemons. */
#ifndef FXS_MEDIA_H
#define FXS_MEDIA_H

#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <linux/bcm6856_fxs.h>
#include "g711.h"

#define FXS_DEFAULT_DEV         "/dev/fxs0"
#define FXS_DEFAULT_SYS         "/sys/class/fxs/fxs0"
#define FXS_RUN_DIR             "/var/run/bcm6856-fxs"
#define FXS_LOCK_PATH           FXS_RUN_DIR "/fxs0.lock"

#define PCM_FRAME_SAMPLES       160     /* 20 ms @ 8 kHz */
#define PCM_FRAME_BYTES         320
#define RTP_HDR_LEN             12
#define JBUF_SLOTS              8       /* 160 ms bounded jitter cap */
#define FXS_JBUF_CHUNK_SAMPLES  80      /* 10 ms @ 8 kHz */
#define FXS_JBUF_CHUNKS         16      /* 16 x 10 ms = 160 ms ring */
#define FXS_JBUF_PRIME_CHUNKS   4       /* 40 ms (4 x 10 ms) initial cushion */
#define FXS_PLC_HIST_SAMPLES    240     /* 30 ms pitch history for PLC */
#define FXS_EC_TAPS             256     /* 32 ms @ 8 kHz Q15 NLMS echo canceller */
#define DTMF_QUEUE_CAP          64
#define MAX_DIAL_DIGITS         32

struct fxs_jbuf {
	int16_t  pcm[FXS_JBUF_CHUNKS][FXS_JBUF_CHUNK_SAMPLES];
	bool     present[FXS_JBUF_CHUNKS];
	uint32_t read_idx;
	uint32_t valid_count;
	uint32_t base_idx;
	uint16_t base_seq;
	uint8_t  pkt_chunks;
	bool     seeded;
	bool     primed;
	uint32_t last_ssrc;

	/* Pitch-hold + exponential attenuation PLC state */
	int16_t  hist[FXS_PLC_HIST_SAMPLES];
	int16_t  plc_cycle[160];
	uint16_t plc_pitch;
	uint16_t plc_pos;
	uint32_t plc_loss_chunks;
	int32_t  plc_gain_q15;
	bool     plc_was_active;
	bool     hist_valid;
};

struct fxs_ec {
	int16_t  w[FXS_EC_TAPS];
	int16_t  x[FXS_EC_TAPS * 2];
	uint16_t blk_max[FXS_EC_TAPS / 16];
	uint16_t pos;
	uint16_t sub_idx;
	uint16_t cur_blk_max;
	int64_t  x_pow;
	int      dtd_hangover;
	int      tone_2100_hits;
	int      silence_frames;
	bool     tone_bypass;
};

struct fxs_media {
	const char *fxs_dev;
	const char *fxs_sys;
	const char *local_ip;
	uint16_t rtp_port;
	bool symmetric_rtp;
	int rtp_sock;
	/* Shared audio/media state (guarded by audio_lock) */
	pthread_mutex_t  audio_lock;
	pthread_cond_t   audio_cond;
	pthread_t        audio_tid;
	bool             audio_thread_started;
	bool             audio_want;
	bool             audio_open;
	bool             ring_active;
	bool             rtp_active;
	bool             transmit, receive;
	int              packet_samples, event_pt;
	uint32_t         rtp_gen;
	struct sockaddr_in rtp_peer;
	char             peer_ip[INET_ADDRSTRLEN];
	uint16_t         peer_port;
	enum g711_codec  rtp_codec;
	bool             dtmf_enabled;
	int              want_tone; /* FXS_TONE_* requested while /dev/fxs0 open */
	bool             tone_dirty;

	/* DTMF digit queue from audio thread -> main thread */
	char             dtmf_q[DTMF_QUEUE_CAP];
	size_t           dtmf_head;
	size_t           dtmf_tail;

	/* Lockless atomic RTP counters (updated without audio_lock) */
	_Atomic uint64_t rtp_tx;
	_Atomic uint64_t rtp_rx;
	_Atomic uint64_t rtp_drops;
	_Atomic uint64_t rtp_bad_src;
	bool             ec_disabled;
};

extern volatile sig_atomic_t g_stop;
extern const char *const daemon_name;
int64_t now_mono_ms(void);
void log_msg(const char *lvl, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
#define LOGI(...) log_msg("INFO", __VA_ARGS__)
#define LOGW(...) log_msg("WARN", __VA_ARGS__)
#define LOGE(...) log_msg("ERR",  __VA_ARGS__)
#define LOGD(st, ...) do { if ((st)->opt.verbose) log_msg("DBG", __VA_ARGS__); } while (0)

int fxs_lock(const char *path);
int bind_udp(const char *ip, uint16_t port, const char *ifname);
int fxs_media_start(struct fxs_media *st, const char *dev, const char *sys,
		    const char *ip, uint16_t port, const char *ifname,
		    bool symmetric, enum g711_codec codec, int profile);
void fxs_media_stop(struct fxs_media *st);
int sysfs_read_hook(const struct fxs_media *st);
void fxs_set_tone(struct fxs_media *st, int tone);
void fxs_set_ring(struct fxs_media *st, bool on);
void fxs_ring_caller(struct fxs_media *st, const char *format, const char *caller);
bool fxs_audio_want(struct fxs_media *st, bool want, bool detect);
void fxs_detect_digits(struct fxs_media *st, bool detect);
char dtmf_queue_pop(struct fxs_media *st);
void dtmf_queue_clear(struct fxs_media *st);
bool is_valid_rtp_peer_ip(const struct fxs_media *st, const struct in_addr *addr);
void media_configure_rtp(struct fxs_media *st, const char *ip, uint16_t port,
			 enum g711_codec codec, bool transmit, bool receive,
			 int ptime_ms, int event_pt);
void media_set_rtp_peer(struct fxs_media *st, const char *ip, uint16_t port,
			enum g711_codec codec);
void media_stop_rtp(struct fxs_media *st);
void json_escape(FILE *f, const char *s);

/* Sequence-aware jitter buffer + pitch-hold/exponential-attenuation PLC */
void fxs_jbuf_reset(struct fxs_jbuf *jb);
bool fxs_rtp_parse_g711(const uint8_t *rbuf, size_t len, uint16_t *seq_out,
			uint32_t *ssrc_out, bool *marker_out,
			enum g711_codec *codec_out,
			const uint8_t **payload_out, size_t *plen_out);
void fxs_jbuf_push(struct fxs_jbuf *jb, uint16_t seq, uint32_t ssrc,
		   bool marker, enum g711_codec codec,
		   const uint8_t *payload, size_t plen, uint64_t *drops);
void fxs_jbuf_pop_20ms(struct fxs_jbuf *jb, int16_t out_pcm[PCM_FRAME_SAMPLES]);

/* 256-tap (32 ms) Q15 NLMS hybrid echo canceller with Geigel DTD & 2100 Hz bypass */
void fxs_ec_reset(struct fxs_ec *ec);
bool fxs_ec_detect_2100hz(const int16_t *samples, size_t n);
void fxs_ec_process(struct fxs_ec *ec, const int16_t *far_ref,
		    const int16_t *near_mic, int16_t *clean_out,
		    size_t n, bool bypass);
#endif
