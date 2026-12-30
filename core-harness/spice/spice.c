/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * The simulator's engine (plans/m15-simulator.md): ngspice's shared library as a page's Worker calls it. One circuit at a
 * time, and no threads: a run works for as long as it's told and gives the Worker back, so it can say how far it is and be
 * stopped.
 */
#include <emscripten.h>
#include <stdlib.h>
#include <string.h>

#include "ngspice/ngspice.h"
#include "ngspice/bool.h"
#include "ngspice/cktdefs.h"
#include "ngspice/compatmode.h"
#include "ngspice/cpdefs.h"
#include "ngspice/dvec.h"
#include "ngspice/fteext.h"
#include "ngspice/ftedefs.h"
#include "ngspice/plot.h"
#include "ngspice/sharedspice.h"

extern void add_code_models(void);
extern int __real_OUTstopnow(void);
int __wrap_OUTstopnow(void);

/* What ngspice prints: "stdout ..." or "stderr ..." */
EM_JS(void, say, (const char *line), { Module.said(UTF8ToString(line)); });

static int on_char(char *line, int id, void *user)
{
    NG_IGNORE(id);
    NG_IGNORE(user);
    say(line);
    return 0;
}

/* "tran: 23.4%", or a state in words */
static char progress[128];

static int on_stat(char *text, int id, void *user)
{
    NG_IGNORE(id);
    NG_IGNORE(user);
    strncpy(progress, text, sizeof progress - 1);
    return 0;
}

static bool ended;

static int on_exit_wanted(int status, NG_BOOL immediate, NG_BOOL quit, int id, void *user)
{
    NG_IGNORE(status);
    NG_IGNORE(immediate);
    NG_IGNORE(quit);
    NG_IGNORE(id);
    NG_IGNORE(user);
    /* It can't go on after that: the Worker makes a new one */
    ended = TRUE;
    return 0;
}

EMSCRIPTEN_KEEPALIVE int spice_init(void)
{
    ngSpice_nospinit();
    ngSpice_nospiceinit();
    if (ngSpice_Init(on_char, on_stat, on_exit_wanted, NULL, NULL, NULL, NULL))
        return 0;
    add_code_models();
    /* (As when KiCad calls it) */
    newcompat.ki = TRUE;
    /* (It counts a computer's memory, not a page's) */
    bool yes = TRUE;
    cp_vset("no_mem_check", CP_BOOL, &yes);
    return 1;
}

EMSCRIPTEN_KEEPALIVE int spice_ended(void)
{
    return ended;
}

EMSCRIPTEN_KEEPALIVE int spice_command(char *command)
{
    return !ngSpice_Command(command) && !ended;
}

/* The circuit in @a netlist (which this cuts up), in place of the one there was. */
EMSCRIPTEN_KEEPALIVE int spice_circuit(char *netlist)
{
    if (ft_curckt)
        ngSpice_Command("remcirc");
    size_t n = 2;
    for (const char *c = netlist; *c; c++)
        n += *c == '\n';
    char **lines = malloc(n * sizeof *lines);
    size_t i = 0;
    for (char *line = netlist; line;) {
        char *end = strchr(line, '\n');
        if (end)
            *end++ = '\0';
        lines[i++] = line;
        line = end;
    }
    lines[i] = NULL;
    int wrong = ngSpice_Circ(lines);
    free(lines);
    return !wrong && ft_curckt && ft_curckt->ci_ckt && !ended;
}

/* When the run gives the Worker back, ms (emscripten_get_now); 0: when it's done. */
static double until;

static int steps;

/* A transient analysis that stops at time 0 would start again. */
static bool can_stop(const CKTcircuit *ckt)
{
    return ckt->CKTtime > 0 || strcmp(ft_sim->analyses[ckt->CKTcurJob->JOBtype]->name, "TRAN");
}

/* ngspice asks this at each step of an analysis. (A slice has one step at least.) */
int __wrap_OUTstopnow(void)
{
    if (until && ++steps > 1 && emscripten_get_now() > until && can_stop(ft_curckt->ci_ckt))
        return 1;
    return __real_OUTstopnow();
}

/* Run the circuit's analyses, or go on with them, for @a ms (0: to the end). 0: done; 1: there is more to do; -1: it failed. */
EMSCRIPTEN_KEEPALIVE int spice_run(double ms)
{
    if (!ft_curckt)
        return -1;
    steps = 0;
    until = ms ? emscripten_get_now() + ms : 0;
    int wrong = ngSpice_Command(ft_curckt->ci_inprogress ? "resume" : "run");
    until = 0;
    int status = 0;
    if (wrong || ended || (cp_getvar("sim_status", CP_NUM, &status, 0) && status))
        return -1;
    return ft_curckt && ft_curckt->ci_inprogress;
}

EMSCRIPTEN_KEEPALIVE const char *spice_progress(void)
{
    return progress;
}

/* ---- What it worked out. Each analysis leaves a plot with its vectors. */

EMSCRIPTEN_KEEPALIVE char **spice_plots(void)
{
    return ngSpice_AllPlots();
}

EMSCRIPTEN_KEEPALIVE const char *spice_plot(void)
{
    return ngSpice_CurPlot();
}

EMSCRIPTEN_KEEPALIVE char **spice_vectors(char *plot)
{
    return ngSpice_AllVecs(plot);
}

/* A vector for the Worker to copy; valid until the next call. */
static struct {
    int length;
    int complex;
    int type;
    const double *data;
} vector;

EMSCRIPTEN_KEEPALIVE const void *spice_vector(char *name)
{
    pvector_info v = ngGet_Vec_Info(name);
    if (!v)
        return NULL;
    vector.length = v->v_length;
    vector.type = v->v_type;
    vector.complex = !v->v_realdata;
    vector.data = v->v_realdata ? v->v_realdata : (const double *) v->v_compdata;
    return &vector;
}
