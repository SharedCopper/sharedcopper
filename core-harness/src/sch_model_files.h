/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the simulation model files of the open schematic's project, as the core has them (sch_simulation.h).
 */

#ifndef SHAREDCOPPER_SCH_MODEL_FILES_H
#define SHAREDCOPPER_SCH_MODEL_FILES_H

#include <paths.h>
#include <project.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <fstream>
#include <map>
#include <regex>
#include <set>
#include <sstream>
#include <string>

namespace SHAREDCOPPER
{
/// The files that a circuit is made of: those that the simulator will read, and those that aren't here.
class MODEL_FILES
{
public:
    MODEL_FILES( const PROJECT& aProject, const nlohmann::json& aAbsent ) :
            m_directory( utf8( wxFileName( aProject.GetProjectPath(), wxEmptyString ).GetPath() ) ),
            m_library( utf8( wxFileName( PATHS::GetStockSymbolsPath(), wxEmptyString ).GetPath() ) )
    {
        for( const nlohmann::json& path : aAbsent )
            m_absent.insert( path.get<std::string>() );
    }

    const std::string& Directory() const { return m_directory; }

    /// A file that is named in @a aFrom, a directory: a path from there, or else from the project's directory.
    void Need( std::string aName, const std::string& aFrom )
    {
        std::replace( aName.begin(), aName.end(), '\\', '/' );

        std::vector<std::string> places;

        for( const std::string& from : { aFrom, m_directory } )
        {
            wxFileName file( wxString::FromUTF8( aName ) );

            if( !file.IsAbsolute() )
                file.MakeAbsolute( wxString::FromUTF8( from ) );

            file.Normalize( wxPATH_NORM_DOTS );
            const std::string path = utf8( file.GetFullPath() );

            if( file.FileExists() )
                return Add( path );

            places.push_back( path );
        }

        for( const std::string& path : places )
        {
            if( m_absent.contains( path ) )
                continue;

            for( const auto& [directory, library] : { std::pair{ m_directory, false }, std::pair{ m_library, true } } )
            {
                if( !path.starts_with( directory + "/" ) )
                    continue;

                nlohmann::json want{ { "path", path }, { "name", path.substr( directory.size() + 1 ) } };

                if( library )
                    want["library"] = true;

                m_wants[path] = std::move( want );
                return;
            }
        }

        m_missing.insert( aName );
    }

    /// What is in a file of the project's that isn't for the simulator ("": there is none, or not yet).
    std::string Read( const std::string& aName )
    {
        const std::string path = m_directory + "/" + aName;

        if( wxFileExists( wxString::FromUTF8( path ) ) )
            return readFile( path );

        if( !m_absent.contains( path ) )
            m_wants[path] = { { "path", path }, { "name", aName } };

        return "";
    }

    /// Take in the file at @a aPath, and what it names.
    void Add( const std::string& aPath )
    {
        const auto [file, added] = m_files.try_emplace( aPath );

        if( added )
        {
            file->second = readFile( aPath );
            Scan( file->second, aPath.substr( 0, aPath.rfind( '/' ) ) );
        }
    }

    /// What a netlist or a model file names: other files to include, and the data that some of XSPICE's models read.
    void Scan( const std::string& aText, const std::string& aFrom )
    {
        static const std::regex s_include( R"re(^\s*\.(include|inc|lib)\s+("[^"]+"|'[^']+'|\S+)\s*(\S*))re",
                                           std::regex::icase );
        static const std::regex s_data( R"re(\b[a-z_]*file\s*=\s*"([^"]+)")re", std::regex::icase );

        std::istringstream lines( aText );
        std::string        line;

        while( std::getline( lines, line ) )
        {
            // (Only the lines that can name one: a regex is slow on a library of thousands of lines)
            const size_t start = line.find_first_not_of( " \t" );

            if( start == std::string::npos || line[start] == '*' )
                continue;

            std::smatch found;

            if( line[start] == '.' && std::regex_search( line, found, s_include ) )
            {
                std::string name = found[2];
                const bool  quoted = name.front() == '"' || name.front() == '\'';

                if( quoted )
                    name = name.substr( 1, name.size() - 2 );

                // (".lib tt" starts the section tt of a library; ".lib models.lib tt" takes it in)
                const bool section = ( found[1].str()[0] | 0x20 ) == 'l' && !quoted && !found[3].length()
                                     && name.find( '.' ) == std::string::npos;

                if( !section )
                    Need( name, aFrom );
            }
            else if( line.find( "=" ) != std::string::npos && line.find( '"' ) != std::string::npos )
            {
                for( std::sregex_iterator it( line.begin(), line.end(), s_data ), end; it != end; ++it )
                    Need( ( *it )[1], aFrom );
            }
        }
    }

    nlohmann::json Wants() const
    {
        nlohmann::json wants = nlohmann::json::array();

        for( const auto& [path, want] : m_wants )
            wants.push_back( want );

        return wants;
    }

    const std::map<std::string, std::string>& Files() const { return m_files; }
    const std::set<std::string>&              Missing() const { return m_missing; }

private:
    static std::string utf8( const wxString& aText ) { return aText.ToStdString( wxConvUTF8 ); }

    static std::string readFile( const std::string& aPath )
    {
        std::ifstream      in( aPath, std::ios::binary );
        std::ostringstream text;
        text << in.rdbuf();
        return text.str();
    }

    std::string                        m_directory;
    std::string                        m_library;
    std::set<std::string>              m_absent;
    std::map<std::string, nlohmann::json>        m_wants;
    std::map<std::string, std::string> m_files;
    std::set<std::string>              m_missing;
};
} // namespace SHAREDCOPPER

#endif
