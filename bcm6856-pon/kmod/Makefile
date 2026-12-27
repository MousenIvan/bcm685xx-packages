# SPDX-License-Identifier: GPL-2.0-or-later
obj-m += bcm6856_pon.o
bcm6856_pon-y := bcm6856_pon_main.o bcm6856_pon_bob.o bcm6856_pon_serdes.o \
		 bcm6856_pon_ngpon.o bcm6856_pon_epon.o
ccflags-y += -I$(src) -Wall -Wextra -Wno-unused-parameter -Wno-sign-compare -Werror
