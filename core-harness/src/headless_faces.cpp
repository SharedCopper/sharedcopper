/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the core's and the command line harness's faces besides pcbnew's (headless_app.h):
 * eeschema and cvpcb's footprint services (which ERC and the netlist exporters ask for), and
 * kicad-cli's board export jobs. Compiled against pcbnew's headers.
 */

#include "headless_app.h"
#include "decoupling_common.h"
#include "pcb_exports.h"
#include "project_libs.h"
#include "sch_netlist.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <kiface_base.h>
#include <pgm_base.h>


const SHAREDCOPPER::HEADLESS_FACES& SHAREDCOPPER::HeadlessFaces()
{
    static const HEADLESS_FACES faces = {
        []( KIWAY::FACE_T aFace ) -> KIFACE*
        {
            switch( aFace )
            {
            case KIWAY::FACE_SCH:   return SchKiface();
            case KIWAY::FACE_CVPCB: return CvpcbKiface();
            default:                return nullptr;
            }
        },
        []( PGM_BASE& aProgram, KIWAY& aKiway )
        {
            return SchKiface()->OnKifaceStart( &aProgram, KFCTL_CLI, &aKiway )
                   && CvpcbKiface()->OnKifaceStart( &aProgram, KFCTL_CLI, &aKiway );
        },
        // kicad-cli's board export commands send their jobs here (pcb_exports.h)
        []( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter )
        {
            return RunPcbJob( aJob, aReporter, aProgressReporter );
        },
        &SchProject,
        &SchSelfCheck,
        &SchDecouplingBoardChanged,
        &SchViewerDrawingSheetsChanged,
        &ReadSchematicNetlist,
    };

    return faces;
}
