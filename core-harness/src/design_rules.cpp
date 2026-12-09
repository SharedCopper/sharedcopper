/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: custom design rules in the board's project file (design_rules.h). The check is
 * PANEL_SETUP_RULES::OnCompile() and checkPlausibility(). Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 */

#include "design_rules.h"
#include "harness.h"

#include <board.h>
#include <board_design_settings.h>
#include <common.h>
#include <drc/drc_rule.h>
#include <drc/drc_rule_condition.h>
#include <drc/drc_rule_parser.h>
#include <ki_exception.h>
#include <lset.h>
#include <project.h>
#include <project/net_settings.h>
#include <project/project_file.h>
#include <reporter.h>

#include <nlohmann/json.hpp>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <map>
#include <regex>
#include <vector>

using json = nlohmann::json;

namespace
{
constexpr const char* KEY = "sharedcopper";
constexpr const char* RULES = "design_rules";
constexpr const char* RULES_PATH = "sharedcopper.design_rules";


json parsed( const std::string& aText )
{
    return json::parse( aText, nullptr, false, true );
}


/// JSON_SETTINGS::FormatAsString(): two spaces and a newline
std::string formatted( const json& aDoc )
{
    return aDoc.dump( 2 ) + "\n";
}


std::optional<std::string> rulesOf( const json& aDoc )
{
    if( aDoc.is_object() && aDoc.contains( KEY ) && aDoc[KEY].is_object() && aDoc[KEY].contains( RULES )
        && aDoc[KEY][RULES].is_string() )
    {
        return aDoc[KEY][RULES].get<std::string>();
    }

    return std::nullopt;
}


bool writeFile( const wxString& aPath, const std::string& aText )
{
    wxFFile file( aPath, wxS( "wb" ) );
    return file.IsOpened() && file.Write( aText.data(), aText.size() ) == aText.size();
}


std::string readFile( const wxString& aPath )
{
    if( !wxFileName::FileExists( aPath ) )
        return std::string();

    wxFFile file( aPath, wxS( "rb" ) );

    if( !file.IsOpened() )
        return std::string();

    std::string data( file.Length(), '\0' );

    if( file.Read( data.data(), data.size() ) != data.size() )
        return std::string();

    return data;
}


/// The rules file: written with the rules, or removed when there are none
void writeRules( const wxString& aPath, const std::string& aRules )
{
    if( !aRules.empty() )
        writeFile( aPath, aRules );
    else if( wxFileName::FileExists( aPath ) )
        wxRemoveFile( aPath );
}


/// Collects KiCad's report lines as they come
class MESSAGES : public REPORTER
{
public:
    using REPORTER::Report;

    REPORTER& Report( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        REPORTER::Report( aText, aSeverity );
        const char* severity = aSeverity == RPT_SEVERITY_ERROR     ? "error"
                               : aSeverity == RPT_SEVERITY_WARNING ? "warning"
                                                                   : "info";
        Add( severity, aText );
        return *this;
    }

    bool HasMessage() const override { return !m_list.empty(); }

    void Add( const char* aSeverity, const wxString& aText, int aLine = 0, int aColumn = 0 )
    {
        // The parser reports a place as an <a href='line:column'> link (KiCad's page goes there on a click):
        // the place kept, the text without the markup
        std::string text( aText.utf8_str() );
        std::smatch link;

        if( aLine == 0 && std::regex_search( text, link, std::regex( "href=['\"]([0-9]+):([0-9]+)['\"]" ) ) )
        {
            aLine = std::stoi( link[1].str() );
            aColumn = std::stoi( link[2].str() );
        }

        std::string plain = std::regex_replace( text, std::regex( "<[^>]*>" ), "" );
        json        m = { { "severity", aSeverity }, { "text", plain } };

        if( aLine > 0 )
        {
            m["line"] = aLine;
            m["column"] = aColumn;
        }

        m_list.push_back( m );
    }

    json m_list = json::array();
};


/// PANEL_SETUP_RULES::checkPlausibility()
void checkPlausibility( BOARD& aBoard, const std::vector<std::shared_ptr<DRC_RULE>>& aRules, MESSAGES& aOut )
{
    LSET enabledLayers = aBoard.GetEnabledLayers();

    std::map<std::pair<wxString, wxString>, wxString> seenConditions;
    std::regex netclassPattern( "NetClass\\s*[!=]=\\s*'\"?([^\"\\s]+)'\"?" );

    for( const auto& rule : aRules )
    {
        wxString condition;

        if( rule->m_Condition )
            condition = rule->m_Condition->GetExpression();

        condition.Trim( true ).Trim( false );

        auto key = std::make_pair( condition, rule->m_LayerSource );

        if( seenConditions.count( key ) )
        {
            aOut.Add( "warning", wxString::Format( _( "Rules '%s' and '%s' share the same condition." ),
                                                   rule->m_Name, seenConditions[key] ) );
        }
        else
        {
            seenConditions[key] = rule->m_Name;
        }

        std::string          condUtf8 = condition.ToStdString();
        std::sregex_iterator it( condUtf8.begin(), condUtf8.end(), netclassPattern );
        std::sregex_iterator end;

        for( ; it != end; ++it )
        {
            wxString ncName = wxString::FromUTF8( ( *it )[1].str() );

            if( !aBoard.GetDesignSettings().m_NetSettings->HasNetclass( ncName ) )
            {
                aOut.Add( "warning", wxString::Format( _( "Rule '%s' references undefined netclass '%s'." ),
                                                       rule->m_Name, ncName ) );
            }
        }

        const bool isInner = rule->m_LayerSource.IsSameAs( wxT( "'inner'" ), false );
        const bool isOuter = rule->m_LayerSource.IsSameAs( wxT( "'outer'" ), false );

        if( !rule->m_LayerSource.IsEmpty() && !isInner && !isOuter )
        {
            LSET invalid = rule->m_LayerCondition & ~enabledLayers;

            if( invalid.any() )
            {
                wxString badLayers;

                for( PCB_LAYER_ID layer : invalid.Seq() )
                {
                    if( !badLayers.IsEmpty() )
                        badLayers += ", ";

                    badLayers += aBoard.GetLayerName( layer );
                }

                aOut.Add( "warning", wxString::Format( _( "Rule '%s' references undefined layer(s): %s." ),
                                                       rule->m_Name, badLayers ) );
            }
        }
    }
}

} // namespace


std::optional<std::string> SHAREDCOPPER::ProjectFileRules( const std::string& aProjectFile )
{
    return rulesOf( parsed( aProjectFile ) );
}


std::string SHAREDCOPPER::ProjectFileWithRules( const std::string& aProjectFile, const std::string& aRules )
{
    json doc = parsed( aProjectFile );

    if( !doc.is_object() )
        return std::string();

    doc[KEY][RULES] = aRules;
    return formatted( doc );
}


std::string SHAREDCOPPER::ProjectFileSplitRules( const std::string& aProjectFile )
{
    json doc = parsed( aProjectFile );

    if( !doc.is_object() )
        return std::string();

    std::optional<std::string> rules = rulesOf( doc );

    // (a project file without our key is given back as it is, byte for byte)
    std::string text = aProjectFile;

    if( doc.contains( KEY ) )
    {
        doc.erase( KEY );
        text = formatted( doc );
    }

    return json{ { "text", text }, { "rules", rules ? json( *rules ) : json() } }.dump();
}


void SHAREDCOPPER::WriteRulesForBoard( const std::string& aBoardPath )
{
    wxFileName pro( wxString::FromUTF8( aBoardPath ) );
    pro.SetExt( wxS( "kicad_pro" ) );

    if( std::optional<std::string> rules = ProjectFileRules( readFile( pro.GetFullPath() ) ) )
    {
        pro.SetExt( wxS( "kicad_dru" ) );
        writeRules( pro.GetFullPath(), *rules );
    }
}


std::string SHAREDCOPPER::BoardRules( BOARD& aBoard )
{
    if( PROJECT* project = aBoard.GetProject() )
    {
        if( std::optional<std::string> rules = project->GetProjectFile().Get<std::string>( RULES_PATH ) )
            return *rules;
    }

    wxString path = aBoard.GetDesignRulesPath();
    return path.IsEmpty() ? std::string() : readFile( path );
}


void SHAREDCOPPER::SetBoardRules( BOARD& aBoard, const std::string& aRules )
{
    if( PROJECT* project = aBoard.GetProject() )
        project->GetProjectFile().Set<std::string>( RULES_PATH, aRules );

    wxString path = aBoard.GetDesignRulesPath();

    if( !path.IsEmpty() )
        writeRules( path, aRules );
}


std::string SHAREDCOPPER::CheckDesignRules( int aBoard, const std::string& aRules )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return json{ { "ok", false }, { "messages", json::array( { { { "severity", "error" },
                                                                    { "text", "bad board handle" } } } ) } }
                .dump();

    MESSAGES messages;

    try
    {
        std::vector<std::shared_ptr<DRC_RULE>> rules;

        std::function<bool( wxString* )> resolver = [&]( wxString* token ) -> bool
        {
            if( IsComponentClassSelector( *token ) )
                return false;

            return board->ResolveTextVar( token, 0 );
        };

        wxString text = board->ConvertCrossReferencesToKIIDs( wxString::FromUTF8( aRules ) );
        text = ExpandTextVars( text, &resolver, RESOLVED );

        DRC_RULES_PARSER parser( text, _( "DRC rules" ) );
        parser.Parse( rules, &messages );
        checkPlausibility( *board, rules, messages );
    }
    catch( PARSE_ERROR& pe )
    {
        messages.Add( "error", wxString::Format( wxT( "%s %s" ), _( "ERROR:" ), pe.ParseProblem() ), pe.lineNumber,
                      pe.byteIndex );
    }
    catch( const IO_ERROR& e )
    {
        messages.Add( "error", wxString::Format( wxT( "%s %s" ), _( "ERROR:" ), e.What() ) );
    }

    bool ok = true;

    for( const json& m : messages.m_list )
        ok &= m["severity"] != "error";

    return json{ { "ok", ok }, { "messages", messages.m_list } }.dump();
}
