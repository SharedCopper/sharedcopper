/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * ngspice's config.h for a browser, in place of what its configure would write: the shared library's interface, with
 * XSPICE and S-parameters as KiCad's own ngspice has them; without threads, OpenMP, a terminal, other programs, or
 * libraries loaded at run time (OSDI). CIDER's device simulation is left out for its size.
 */
#pragma once

/* (VERSION comes from ngspice.lock, through scripts/wasm/spice.sh) */
#define PACKAGE "ngspice"
#define PACKAGE_BUGREPORT ""
#define PACKAGE_NAME "ngspice"
#define PACKAGE_STRING "ngspice-" VERSION
#define PACKAGE_TARNAME "ngspice"
#define PACKAGE_VERSION VERSION
#define NGSPICEBINDIR "/spice/bin"
#define NGSPICEDATADIR "/spice/share"
#define NGSPICELIBDIR "/spice/lib"
#define NGSPICEBUILDDATE ""

#define SHARED_MODULE 1
#define XSPICE 1
#define RFSPICE 1
#define WITH_PSS 1
#define X_DISPLAY_MISSING 1
#define NOINTHELP 1

#define HAVE_PWD_H 1
#define HAVE_ACCESS 1
#define HAVE_ACOSH 1
#define HAVE_ASINH 1
#define HAVE_ATANH 1
#define HAVE_CLOCK_GETTIME 1
#define HAVE_CTYPE_H 1
#define HAVE_DECL_ISINF 1
#define HAVE_DECL_ISNAN 1
#define HAVE_DIRENT_H 1
#define HAVE_DIRNAME 1
#define HAVE_DLFCN_H 1
#define HAVE_DUP2 1
#define HAVE_ERFC 1
#define HAVE_FCNTL_H 1
#define HAVE_FINITE 1
#define HAVE_FLOAT_H 1
#define HAVE_GETCWD 1
#define HAVE_GETOPT_H 1
#define HAVE_GETOPT_LONG 1
#define HAVE_GETTIMEOFDAY 1
#define HAVE_INDEX 1
#define HAVE_INTTYPES_H 1
#define HAVE_ISATTY 1
#define HAVE_LIBM 1
#define HAVE_LIMITS_H 1
#define HAVE_LOCALTIME 1
#define HAVE_LOGB 1
#define HAVE_MALLOC_H 1
#define HAVE_MEMMOVE 1
#define HAVE_MEMSET 1
#define HAVE_MODF 1
#define HAVE_QSORT 1
#define HAVE_RINDEX 1
#define HAVE_SCALB 1
#define HAVE_SCALBN 1
#define HAVE_SIGHANDLER_T 1
#define HAVE_SNPRINTF 1
#define HAVE_STDBOOL_H 1
#define HAVE_STDDEF_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDIO_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRCHR 1
#define HAVE_STRDUP 1
#define HAVE_STRERROR 1
#define HAVE_STRINGS_H 1
#define HAVE_STRING_H 1
#define HAVE_STRNCASECMP 1
#define HAVE_STRRCHR 1
#define HAVE_STRSTR 1
#define HAVE_STRTOL 1
#define HAVE_SYS_PARAM_H 1
#define HAVE_SYS_STAT_H 1
#define HAVE_SYS_TIME_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_TIME 1
#define HAVE_UNISTD_H 1
#define HAVE_VPRINTF 1
#define HAVE__BOOL 1
#define STDC_HEADERS 1
