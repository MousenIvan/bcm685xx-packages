# SPDX-License-Identifier: GPL-2.0-or-later
CC ?= gcc
CFLAGS ?= -O2 -std=c11 -Wall -Wextra -Werror
CPPFLAGS += -I../include -I../include/uapi

all: bcm6856-fxs-ctl

bcm6856-fxs-ctl: bcm6856-fxs-ctl.c
	$(CC) $(CPPFLAGS) $(CFLAGS) $(LDFLAGS) -o $@ $<

clean:
	rm -f bcm6856-fxs-ctl
