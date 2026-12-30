/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: overlapping courtyards during a move (courtyard_conflicts.h).
 */

#include "courtyard_conflicts.h"
#include "harness.h"

#include <board.h>
#include <board_design_settings.h>
#include <drc/drc_engine.h>
#include <drc/drc_interactive_courtyard_clearance.h>
#include <footprint.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>


SHAREDCOPPER::COURTYARD_CONFLICTS::COURTYARD_CONFLICTS( BOARD* aBoard, KIGFX::VIEW* aView,
                                                        const std::vector<BOARD_ITEM*>& aItems ) :
        m_view( aView )
{
    std::shared_ptr<DRC_ENGINE> engine = aBoard->GetDesignSettings().m_DRCEngine;

    if( !aView || !engine || aBoard->IsFootprintHolder() )
        return;

    std::vector<FOOTPRINT*> moving;

    auto add =
            [&]( BOARD_ITEM* aItem )
            {
                if( aItem->Type() == PCB_FOOTPRINT_T )
                    moving.push_back( static_cast<FOOTPRINT*>( aItem ) );
            };

    for( BOARD_ITEM* item : aItems )
    {
        add( item );

        if( item->Type() == PCB_GROUP_T )
            item->RunOnChildren( add, RECURSE_MODE::RECURSE );
    }

    if( moving.empty() )
        return;

    m_test = std::make_unique<DRC_INTERACTIVE_COURTYARD_CLEARANCE>( engine );
    m_test->Init( aBoard );
    m_test->m_FpInMove = std::move( moving );
}


SHAREDCOPPER::COURTYARD_CONFLICTS::~COURTYARD_CONFLICTS()
{
    if( m_test )
        m_test->ClearConflicts( m_view );
}


void SHAREDCOPPER::COURTYARD_CONFLICTS::Update( bool aShowMoving )
{
    if( !m_test )
        return;

    // The test takes every footprint that isn't selected for one that stays; what a host moves may not be selected
    std::vector<FOOTPRINT*> marked;

    for( FOOTPRINT* fp : m_test->m_FpInMove )
    {
        if( !fp->IsSelected() )
        {
            fp->SetSelected();
            marked.push_back( fp );
        }
    }

    m_test->Run();
    m_test->UpdateConflicts( m_view, aShowMoving );

    for( FOOTPRINT* fp : marked )
        fp->ClearSelected();
}


std::string SHAREDCOPPER::CourtyardConflicts( int aBoard )
{
    BOARD*         board = GetBoard( aBoard );
    nlohmann::json kiids = nlohmann::json::array();

    if( !board )
        return "[]";

    for( FOOTPRINT* fp : board->Footprints() )
    {
        if( fp->IsConflicting() )
            kiids.push_back( fp->m_Uuid.AsStdString() );
    }

    for( ZONE* zone : board->Zones() )
    {
        if( zone->IsConflicting() )
            kiids.push_back( zone->m_Uuid.AsStdString() );
    }

    return kiids.dump();
}
