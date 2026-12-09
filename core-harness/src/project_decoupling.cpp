/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a project's board resolves its schematic's decoupling claims (decoupling.h
 * ProjectDecouplingAttach). Its own object, apart from decoupling.cpp: only the full core's schematic
 * calls (embind_sch.cpp) use it, so the board module (kicad-web-board) leaves sch_decoupling.cpp and
 * eeschema out.
 */

#include "decoupling.h"
#include "harness.h"
#include "decoupling_common.h"

#include <board.h>
#include <footprint.h>
#include <pad.h>


void SHAREDCOPPER::ProjectDecouplingAttach( int aSch, int aBoard )
{
    if( !aBoard )
    {
        SchDecouplingSetBoard( aSch, 0, nullptr );
        return;
    }

    SchDecouplingSetBoard( aSch, aBoard,
            [aBoard]( const std::map<wxString, wxString>& aSymbolClaims )
                    -> std::optional<std::vector<SCH_DECOUPLING_BOARD_LINK>>
            {
                BOARD* board = GetBoard( aBoard );

                if( !board )
                    return std::nullopt;

                FIELD_DECOUPLING_SOURCE     footprints;
                REFERENCE_DECOUPLING_SOURCE source( aSymbolClaims, &footprints );

                std::vector<SCH_DECOUPLING_BOARD_LINK> out;

                for( const DECOUPLING_LINK& link : DecouplingLinks( *board, source ) )
                {
                    SCH_DECOUPLING_BOARD_LINK l;
                    l.capRef = link.cap->GetReference();
                    l.claim = link.claim;
                    l.fromSymbol = source.Claims( l.capRef );
                    l.partOnBoard = link.part != nullptr;
                    l.partRef = link.part ? link.part->GetReference() : ParseDecouplingClaim( link.claim )->part;
                    l.pin = link.pad ? link.pad->GetNumber() : wxString();
                    l.how = DecouplingPinName( link.pin );
                    l.problem = link.problem;
                    out.push_back( std::move( l ) );
                }

                return out;
            } );
}
