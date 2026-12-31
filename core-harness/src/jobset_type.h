/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the jobs of KiCad's jobsets (`.kicad_jobset`), by the names that KiCad's registry has for them
 * (pcb_exports.h PcbJobsetJob(), sch_exports.h SchJobsetJob()).
 */

#ifndef SHAREDCOPPER_JOBSET_TYPE_H
#define SHAREDCOPPER_JOBSET_TYPE_H

#include <jobs/job.h>
#include <jobs/job_registry.h>

#include <nlohmann/json.hpp>

#include <memory>
#include <string>
#include <typeinfo>

namespace SHAREDCOPPER
{
/// The job of a jobset's entry, {"type", "settings"}: of one of @a aFace's types, with its settings. Null with
/// @a aError when there is none.
inline std::unique_ptr<JOB> MakeJobsetJob( const nlohmann::json& aEntry, KIWAY::FACE_T aFace, std::string* aError )
{
    const std::string type = aEntry.is_object() ? aEntry.value( "type", std::string() ) : std::string();
    const auto&       registry = JOB_REGISTRY::GetRegistry();
    const auto        it = registry.find( wxString::FromUTF8( type ) );

    if( it == registry.end() || it->second.kifaceType != aFace )
    {
        *aError = "The \"" + type + "\" job isn't known here.";
        return nullptr;
    }

    std::unique_ptr<JOB> job( it->second.createFunc() );

    try
    {
        job->FromJson( aEntry.value( "settings", nlohmann::json::object() ) );
    }
    catch( const std::exception& e )
    {
        *aError = std::string( "The job's settings can't be read: " ) + e.what();
        return nullptr;
    }

    return job;
}


/// A jobset's entry for @a aJob: {"ok", "type", "settings"}
inline nlohmann::json JobsetEntry( const JOB& aJob, KIWAY::FACE_T aFace )
{
    for( const auto& [name, entry] : JOB_REGISTRY::GetRegistry() )
    {
        if( entry.kifaceType != aFace || entry.deprecated )
            continue;

        const std::unique_ptr<JOB> other( entry.createFunc() );
        const JOB&                 like = *other;

        if( typeid( like ) != typeid( aJob ) )
            continue;

        nlohmann::json settings = nlohmann::json::object();
        aJob.ToJson( settings );
        return { { "ok", true }, { "type", std::string( name.utf8_str() ) }, { "settings", settings } };
    }

    return { { "ok", false }, { "error", "KiCad's jobsets have no job for this." } };
}
} // namespace SHAREDCOPPER

#endif
