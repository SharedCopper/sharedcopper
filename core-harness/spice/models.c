/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * ngspice's XSPICE code models (digital gates, SPICE's POLY sources, tables, ...), linked in: ngspice loads each of its
 * libraries of them at run time, which a browser's module can't. The lists are the ones cmpp writes for each library.
 */
#include "ngspice/ngspice.h"
#include "ngspice/devdefs.h"
#include "ngspice/evtudn.h"
#include "ngspice/cm.h"
#include "ngspice/cpextern.h"
#include "ngspice/inertial.h"

#include <stdarg.h>

#include "analog/cmextrn.h"
#include "digital/cmextrn.h"
#include "spice2poly/cmextrn.h"
#include "table/cmextrn.h"
#include "tlines/cmextrn.h"
#include "xtradev/cmextrn.h"
#include "xtraevt/cmextrn.h"
#include "xtraevt/udnextrn.h"

extern int add_device(int n, SPICEdev **devs, int flag);
extern int add_udn(int n, Evt_Udn_Info_t **udns);
void add_code_models(void);

/* What each library has a copy of beside its models (ngspice's src/xspice/icm/dlmain.c): */

/** A file that a model reads. Its circuit's folder is the working directory (spice.c). */
FILE *fopen_with_path(const char *path, const char *mode)
{
    return fopen(path, mode);
}

int cm_message_printf(const char *fmt, ...)
{
    char text[1024];
    va_list ap;

    va_start(ap, fmt);
    vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    return cm_message_send(text);
}

/** Does a digital model drop a pulse that is shorter than its delay? */
Mif_Boolean_t cm_is_inertial(enum param_vals param)
{
    int all;

    if (cp_getvar("digital_delay_type", CP_NUM, &all, sizeof all)) {
        if (all >= OVERRIDE_TRANSPORT)
            return all > OVERRIDE_TRANSPORT;
        if (param == Not_set)
            return all != DEFAULT_TRANSPORT;
        return param != Off;
    }
    return param == On;
}

/* (In the order of ngspice's own spinit) */
static SPICEdev *devices[] = {
#include "spice2poly/cminfo.h"
#include "analog/cminfo.h"
#include "digital/cminfo.h"
#include "xtradev/cminfo.h"
#include "xtraevt/cminfo.h"
#include "table/cminfo.h"
#include "tlines/cminfo.h"
};

static Evt_Udn_Info_t *nodes[] = {
#include "xtraevt/udninfo.h"
};

void add_code_models(void)
{
    add_device((int) (sizeof(devices) / sizeof(*devices)), devices, 1);
    add_udn((int) (sizeof(nodes) / sizeof(*nodes)), nodes);
}
