/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a REPORTER that keeps what KiCad reports in the order its dialogs' report panel shows it
 * (WX_HTML_REPORT_PANEL: ReportHead() lines first, newest at the top, then Report() lines, then
 * ReportTail() lines), as JSON for the page: [{"severity": "error"|"warning"|"action"|"info"|...,
 * "text"}]. KiCad's messages carry HTML entities for names (EscapeHTML); the text here is plain.
 */

#ifndef SHAREDCOPPER_REPORT_COLLECTOR_H
#define SHAREDCOPPER_REPORT_COLLECTOR_H

#include <reporter.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <deque>
#include <string>

namespace SHAREDCOPPER
{
class REPORT_COLLECTOR : public REPORTER
{
public:
    REPORTER& Report( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        REPORTER::Report( aText, aSeverity );
        m_body.push_back( { aText, aSeverity } );
        return *this;
    }

    REPORTER& ReportTail( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        REPORTER::Report( aText, aSeverity );
        m_tail.push_back( { aText, aSeverity } );
        return *this;
    }

    REPORTER& ReportHead( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        REPORTER::Report( aText, aSeverity );
        m_head.push_front( { aText, aSeverity } );
        return *this;
    }

    static const char* SeverityName( SEVERITY aSeverity )
    {
        switch( aSeverity )
        {
        case RPT_SEVERITY_ERROR: return "error";
        case RPT_SEVERITY_WARNING: return "warning";
        case RPT_SEVERITY_ACTION: return "action";
        case RPT_SEVERITY_INFO: return "info";
        case RPT_SEVERITY_EXCLUSION: return "exclusion";
        case RPT_SEVERITY_IGNORE: return "ignore";
        case RPT_SEVERITY_DEBUG: return "debug";
        default: return "undefined";
        }
    }

    /// Every line in the panel's order; empty lines (KiCad's spacers before the totals) left out.
    nlohmann::json Json() const
    {
        nlohmann::json out = nlohmann::json::array();

        for( const std::deque<LINE>* part : { &m_head, &m_body, &m_tail } )
        {
            for( const LINE& line : *part )
            {
                if( line.text.IsEmpty() )
                    continue;

                out.push_back( { { "severity", SeverityName( line.severity ) },
                                 { "text", UnescapeHTML( line.text ).ToStdString( wxConvUTF8 ) } } );
            }
        }

        return out;
    }

private:
    struct LINE
    {
        wxString text;
        SEVERITY severity;
    };

    std::deque<LINE> m_head;
    std::deque<LINE> m_body;
    std::deque<LINE> m_tail;
};
} // namespace SHAREDCOPPER

#endif
