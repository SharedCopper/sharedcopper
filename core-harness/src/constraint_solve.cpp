/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: KiCad's constraint solver on this client's edits (constraint_solve.h). Follows
 * EDIT_TOOL::doMoveSelection(), collectConstraintShapes() and CONSTRAINT_EDIT_TOOL::SolveAfterMove() /
 * SolveAfterEdit() / DiagnoseAfterMove(). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "constraint_solve.h"

#include <board.h>
#include <board_commit.h>
#include <constraints/board_constraint_adapter.h>
#include <pcb_shape.h>
#include <snap/snap_resolver.h>

#include <wx/intl.h>

#include <algorithm>
#include <functional>
#include <unordered_set>


void SHAREDCOPPER::StageMoving( BOARD_COMMIT& aCommit, BOARD_ITEM* aItem )
{
    aCommit.Modify( aItem );

    if( aItem->Type() != PCB_GROUP_T && aItem->Type() != PCB_GENERATOR_T )
        return;

    std::vector<BOARD_ITEM*> members;
    aItem->RunOnChildren( [&]( BOARD_ITEM* aChild ) { members.push_back( aChild ); }, RECURSE_MODE::RECURSE );
    std::sort( members.begin(), members.end(),
               []( const BOARD_ITEM* a, const BOARD_ITEM* b ) { return a->m_Uuid < b->m_Uuid; } );

    // (a footprint's child stages as its footprint, once)
    for( BOARD_ITEM* member : members )
        aCommit.Modify( member );
}


std::vector<PCB_SHAPE*> SHAREDCOPPER::ConstraintShapesOf( const std::vector<BOARD_ITEM*>& aItems )
{
    std::vector<PCB_SHAPE*>         shapes;
    std::unordered_set<BOARD_ITEM*> visited;

    std::function<void( BOARD_ITEM* )> collect = [&]( BOARD_ITEM* aItem )
    {
        if( !aItem || !visited.insert( aItem ).second )
            return;

        if( aItem->Type() == PCB_SHAPE_T )
            shapes.push_back( static_cast<PCB_SHAPE*>( aItem ) );

        // (in id order: a group's children come in memory order, which differs between copies)
        std::vector<BOARD_ITEM*> children;
        aItem->RunOnChildren( [&]( BOARD_ITEM* aChild ) { children.push_back( aChild ); }, RECURSE_MODE::NO_RECURSE );
        std::sort( children.begin(), children.end(),
                   []( const BOARD_ITEM* a, const BOARD_ITEM* b ) { return a->m_Uuid < b->m_Uuid; } );

        for( BOARD_ITEM* child : children )
            collect( child );
    };

    for( BOARD_ITEM* item : aItems )
        collect( item );

    return shapes;
}


std::vector<BOARD_ITEM*> SHAREDCOPPER::SolveAfterMove( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems,
                                                       BOARD_COMMIT& aCommit )
{
    std::vector<BOARD_ITEM*> changed;

    if( !aBoard || !BoardHasConstraints( aBoard ) )
        return changed;

    ReSolveShapeClusters( aBoard, ConstraintShapesOf( aItems ), nullptr,
                          [&]( BOARD_ITEM* aItem )
                          {
                              aCommit.Modify( aItem );
                              changed.push_back( aItem );
                          } );
    return changed;
}


std::vector<BOARD_ITEM*> SHAREDCOPPER::SolveAfterEdit( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems,
                                                       BOARD_COMMIT& aCommit )
{
    std::vector<BOARD_ITEM*> changed;

    if( !aBoard || !BoardHasConstraints( aBoard ) )
        return changed;

    ReSolveShapeClustersHoldingEdited( aBoard, ConstraintShapesOf( aItems ), nullptr,
                                       [&]( BOARD_ITEM* aItem )
                                       {
                                           aCommit.Modify( aItem );
                                           changed.push_back( aItem );
                                       } );
    return changed;
}


std::string SHAREDCOPPER::ConstraintNotice( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems )
{
    if( !aBoard || !BoardHasConstraints( aBoard ) )
        return "";

    const std::vector<PCB_SHAPE*> shapes = ConstraintShapesOf( aItems );

    if( shapes.empty() )
        return "";

    const BOARD_CONSTRAINT_DIAGNOSTICS diag = DiagnoseBoardConstraints( aBoard );

    const bool overConstrained = std::any_of( shapes.begin(), shapes.end(),
            [&]( const PCB_SHAPE* aShape )
            {
                auto it = diag.shapeStates.find( aShape->m_Uuid );
                return it != diag.shapeStates.end() && it->second == CONSTRAINT_STATE::OVER_CONSTRAINED;
            } );

    if( !overConstrained )
        return "";

    return std::string( _( "A geometric constraint could not be satisfied by this edit." ).utf8_str() );
}


std::unique_ptr<SHAREDCOPPER::CONSTRAINT_MOVE>
SHAREDCOPPER::CONSTRAINT_MOVE::Create( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems, BOARD_COMMIT& aCommit )
{
    if( !aBoard || !BoardHasConstraints( aBoard ) )
        return nullptr;

    std::unique_ptr<CONSTRAINT_MOVE> move( new CONSTRAINT_MOVE( aBoard, aItems, aCommit ) );

    if( move->m_shapes.empty() )
        return nullptr;

    move->start( VECTOR2I() );
    return move;
}


SHAREDCOPPER::CONSTRAINT_MOVE::CONSTRAINT_MOVE( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems,
                                                BOARD_COMMIT& aCommit ) :
        m_board( aBoard ),
        m_items( aItems ),
        m_shapes( ConstraintShapesOf( aItems ) ),
        m_commit( aCommit )
{
}


SHAREDCOPPER::CONSTRAINT_MOVE::~CONSTRAINT_MOVE() = default;


void SHAREDCOPPER::CONSTRAINT_MOVE::start( const VECTOR2I& aOffset )
{
    m_origin = aOffset;
    m_reference = m_shapes.front()->GetPosition();
    m_session = std::make_unique<BOARD_CONSTRAINT_MOVE_SESSION>();

    if( !m_session->Build( m_board, m_shapes, m_reference ) )
        m_session.reset();
}


VECTOR2I SHAREDCOPPER::CONSTRAINT_MOVE::Reach( const VECTOR2I& aOffset )
{
    if( !m_session )
        return aOffset;

    // What the move's grid helper asks of the session with nothing to snap to (SNAP_RESOLVER's feasibility)
    SNAP_SOURCE_CONTEXT context;
    context.sourcePoint = m_reference + aOffset - m_origin;

    const SNAP_RESULT result = m_session->ResolveCandidates( context, {} );

    if( result.status != SNAP_RESULT_STATUS::SUCCESS )
        return aOffset;

    return result.position - m_reference + m_origin;
}


bool SHAREDCOPPER::CONSTRAINT_MOVE::Solve( const VECTOR2I& aOffset, std::vector<BOARD_ITEM*>& aChanged )
{
    auto stage = [&]( BOARD_ITEM* aItem )
    {
        m_commit.Modify( aItem );
        aChanged.push_back( aItem );
    };

    if( m_session )
        return m_session->Solve( m_reference + aOffset - m_origin, nullptr, stage );

    return ReSolveShapeClustersHoldingEdited( m_board, m_shapes, nullptr, stage );
}


void SHAREDCOPPER::CONSTRAINT_MOVE::Transformed( const VECTOR2I& aOffset, std::vector<BOARD_ITEM*>& aChanged )
{
    std::vector<BOARD_ITEM*> changed = SolveAfterMove( m_board, m_items, m_commit );
    aChanged.insert( aChanged.end(), changed.begin(), changed.end() );
    start( aOffset );
}
