/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's 3D model exports in kicad-web-core-mcad, the core with OpenCASCADE (pcb_exports.h,
 * plans/pcb-3d-export-b3d3.md). kicad-cli's `pcb export step`, `stpz`, `stl`, `glb`, `brep`, `xao`, `ply`, `u3d`
 * and `3dpdf` commands, made as kicad_cli.cpp makes them, send the "3d" job, which KiCad's PCB_EXPORT_JOBS::
 * JobExportStep runs (KiCad patch 0099) with KiCad's STEP exporter on the loaded board. The board's models are
 * read from where KiCad's path resolver finds them, as kicad-cli reads them: the host writes them into the core's
 * filesystem first. Linked into the executable itself, so its static object registers.
 */

#include "pcb_exports.h"

#include <cli/command_pcb_export_3d.h>
#include <jobs/job_export_pcb_3d.h>
#include <pcb_export_jobs.h>
#include <thread_pool.h>

#include <OSD_ThreadPool.hxx>

namespace
{

struct REGISTER_3D_EXPORTS
{
    REGISTER_3D_EXPORTS()
    {
        // kicad_cli.cpp's names and formats. Left out: VRML (its exporter tessellates with GLU, which the browser has
        // none of: web/stubs/GLU_stub.c)
        static const std::pair<const char*, JOB_EXPORT_PCB_3D::FORMAT> formats[] = {
            { "step", JOB_EXPORT_PCB_3D::FORMAT::STEP }, { "stpz", JOB_EXPORT_PCB_3D::FORMAT::STEPZ },
            { "stl", JOB_EXPORT_PCB_3D::FORMAT::STL },   { "glb", JOB_EXPORT_PCB_3D::FORMAT::GLB },
            { "brep", JOB_EXPORT_PCB_3D::FORMAT::BREP }, { "xao", JOB_EXPORT_PCB_3D::FORMAT::XAO },
            { "ply", JOB_EXPORT_PCB_3D::FORMAT::PLY },   { "u3d", JOB_EXPORT_PCB_3D::FORMAT::U3D },
            { "3dpdf", JOB_EXPORT_PCB_3D::FORMAT::PDF },
        };

        for( const auto& entry : formats )
        {
            const char*               name = entry.first;
            JOB_EXPORT_PCB_3D::FORMAT format = entry.second;

            SHAREDCOPPER::AddPcbExport(
                    name,
                    [name, format]
                    {
                        // As many threads for OpenCASCADE as KiCad has: by itself it takes one for each processor,
                        // and in a page, which can't start them all, it would wait for the rest forever
                        OSD_ThreadPool::DefaultPool( static_cast<int>( GetKiCadThreadPool().get_thread_count() ) );
                        return std::make_unique<CLI::PCB_EXPORT_3D_COMMAND>( name, name, format );
                    },
                    "3d", &PCB_EXPORT_JOBS::JobExportStep );
        }
    }
};

REGISTER_3D_EXPORTS g_register;

} // namespace
