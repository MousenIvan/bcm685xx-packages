/* SPDX-License-Identifier: GPL-2.0-or-later */
#ifndef _BCM6856_SYS_H_
#define _BCM6856_SYS_H_

#include <linux/notifier.h>

int bcm6856_dying_gasp_register_notifier(struct notifier_block *nb);
int bcm6856_dying_gasp_unregister_notifier(struct notifier_block *nb);

#endif /* _BCM6856_SYS_H_ */
