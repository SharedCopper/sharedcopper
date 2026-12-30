/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: 3D model files as scenes (model_load.h).
 */

#include "model_load.h"

#include <plugins/3d/model_import_internal.h>
#include <plugins/3d/oce/loadmodel.h>
#include <plugins/3d/vrml/loadmodel.h>
#include <plugins/3dapi/ifsg_api.h>

#include <wx/filename.h>
#include <wx/log.h>

#include <cstring>
#include <fstream>


SCENEGRAPH* SHAREDCOPPER::LoadModelScene( const std::string& aPath, std::string* aError )
{
    wxFileName  fileName( wxString::FromUTF8( aPath ) );
    std::string ext = fileName.GetExt().Lower().ToStdString();
    std::string name = fileName.GetFullName().Lower().ToStdString();

    bool occ = ext == "stp" || ext == "step" || ext == "stpz" || ext == "stepz" || ext == "igs" || ext == "iges"
               || name.ends_with( ".stp.gz" ) || name.ends_with( ".step.gz" );
    bool vrml = ext == "wrl" || ext == "wrz" || ext == "x3d";

    if( vrml )
    {
        static constexpr char STEP[] = "ISO-10303-21";
        char                  start[sizeof( STEP )] = {};

        std::ifstream( aPath, std::ios::binary ).read( start, sizeof( STEP ) - 1 );
        occ = strcmp( start, STEP ) == 0;
    }

    if( !occ && !vrml )
    {
        *aError = "not a 3D model format KiCad reads: " + std::string( fileName.GetFullName().utf8_str() );
        return nullptr;
    }

    S3D::MODEL_IMPORT_OPTIONS options;    // the loader plugins' defaults
    MODEL_IMPORT_STATUS       status;
    SCENEGRAPH*               graph = nullptr;

    {
        S3D::MODEL_IMPORT_LOCK      lock;
        MODEL_IMPORT_NUMERIC_LOCALE locale;
        wxLogNull                   quiet;

        graph = occ ? LoadModel( aPath.c_str(), &options, &status )
                    : LoadVRMLModel( aPath.c_str(), &options, &status );
    }

    if( !graph )
        *aError = status.diagnostic.empty() ? "the file is damaged, or isn't what its name says" : status.diagnostic;

    return graph;
}
