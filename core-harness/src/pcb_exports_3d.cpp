/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's 3D model exports in kicad-web-core-mcad, the core with OpenCASCADE (pcb_exports.h,
 * plans/pcb-3d-export-b3d3.md). kicad-cli's `pcb export step`, `stpz`, `stl`, `glb`, `brep`, `xao`, `ply`, `u3d`
 * and `3dpdf` commands, made as kicad_cli.cpp makes them, send the "3d" job, which KiCad's PCB_EXPORT_JOBS::
 * JobExportStep runs (KiCad patch 0099) with KiCad's STEP exporter on the loaded board. The board's models are
 * read from where KiCad's path resolver finds them, as kicad-cli reads them: the host writes them into the core's
 * filesystem first. VRML draws the models, and IDF (`pcb export idf`) measures how tall they are: this core
 * reads their scenes with KiCad's loaders (model_load.h). Linked into the executable itself, so its
 * static object registers.
 */

#include "model_load.h"
#include "model_scenes.h"
#include "pcb_exports.h"

#include <cli/command_pcb_export_3d.h>
#include <cli/command_pcb_export_idf.h>
#include <jobs/job_export_pcb_3d.h>
#include <pcb_export_jobs.h>
#include <thread_pool.h>

#include <OSD_ThreadPool.hxx>

namespace
{

/// A model file's scene. KiCad's exporters say nothing about a model they can't read, so this does.
SCENEGRAPH* loadModel( const std::string& aPath )
{
    std::string error;
    SCENEGRAPH* scene = SHAREDCOPPER::LoadModelScene( aPath, &error );

    if( !scene )
        SHAREDCOPPER::WarnPcbExport( "Could not read the 3D model " + aPath + ": " + error );

    return scene;
}


struct REGISTER_3D_EXPORTS
{
    REGISTER_3D_EXPORTS()
    {
        SHAREDCOPPER::SetModelLoader( &loadModel );

        // kicad_cli.cpp's names and formats
        static const std::pair<const char*, JOB_EXPORT_PCB_3D::FORMAT> formats[] = {
            { "step", JOB_EXPORT_PCB_3D::FORMAT::STEP }, { "stpz", JOB_EXPORT_PCB_3D::FORMAT::STEPZ },
            { "stl", JOB_EXPORT_PCB_3D::FORMAT::STL },   { "glb", JOB_EXPORT_PCB_3D::FORMAT::GLB },
            { "brep", JOB_EXPORT_PCB_3D::FORMAT::BREP }, { "xao", JOB_EXPORT_PCB_3D::FORMAT::XAO },
            { "ply", JOB_EXPORT_PCB_3D::FORMAT::PLY },   { "u3d", JOB_EXPORT_PCB_3D::FORMAT::U3D },
            { "3dpdf", JOB_EXPORT_PCB_3D::FORMAT::PDF }, { "vrml", JOB_EXPORT_PCB_3D::FORMAT::VRML },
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

        SHAREDCOPPER::AddPcbExport( "idf", [] { return std::make_unique<CLI::PCB_EXPORT_IDF_COMMAND>(); },
                                    "idf", &PCB_EXPORT_JOBS::JobExportIdf );
    }
};

REGISTER_3D_EXPORTS g_register;

} // namespace
