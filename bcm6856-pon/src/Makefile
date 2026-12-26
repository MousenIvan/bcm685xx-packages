# SPDX-License-Identifier: GPL-2.0-or-later
CC ?= gcc
CFLAGS ?= -Os -Wall -Wextra -Werror
LDFLAGS ?=

TARGET := bcm6856-omcid
SRCS := bcm6856_pon_crypto.c bcm6856_omci_mib.c bcm6856_oam.c bcm6856_omcid.c
OBJS := $(SRCS:.c=.o)
HDRS := bcm6856_pon_crypto.h bcm6856_omci.h bcm6856_oam.h

.PHONY: all clean

all: $(TARGET)

%.o: %.c $(HDRS)
	$(CC) $(CFLAGS) -std=gnu11 -c -o $@ $<

$(TARGET): $(OBJS)
	$(CC) $(CFLAGS) -std=gnu11 -o $@ $(OBJS) $(LDFLAGS)

clean:
	rm -f $(TARGET) $(OBJS)
