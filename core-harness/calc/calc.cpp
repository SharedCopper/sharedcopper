// SPDX-License-Identifier: GPL-3.0-or-later
//
// The formulas of KiCad's PCB Calculator that have no window in them, as a WebAssembly module of its own
// (scripts/wasm/calc.sh) for the PCB Calculator plugin (plugins/calculator/src/engine.ts): the transmission lines,
// resistors and dividers from E series, IEC 60664 spacing, and track widths. KiCad's sources are compiled as they are.
//
// No Embind and no threads: the plugin runs where there is no shared memory. Numbers go in and out through one array,
// texts come out through one buffer. Everything is in SI units, except where IEC 60664's tables have their own.

#include <algorithm>
#include <cmath>
#include <limits>
#include <string>
#include <type_traits>
#include <vector>

#include <transline_calculations/coax.h>
#include <transline_calculations/coplanar.h>
#include <transline_calculations/coupled_microstrip.h>
#include <transline_calculations/coupled_stripline.h>
#include <transline_calculations/microstrip.h>
#include <transline_calculations/rectwaveguide.h>
#include <transline_calculations/stripline.h>
#include <transline_calculations/twistedpair.h>
#include <transline_calculations/units.h>

#include <r_divider_solver.h>
#include <track_width_calculations.h>

#include "calculator_panels/iec60664.h"
#include "eseries.h"
#include "resistor_substitution_utils.h"

#define EXPORT( name ) extern "C" __attribute__( ( export_name( #name ) ) )

using TCP = TRANSLINE_PARAMETERS;

namespace
{
constexpr double METERS_PER_MIL = 2.54e-5;

double      g_numbers[4096];
std::string g_text;

/// The parameters a page can give or read, by the names it knows them by
struct NAMED
{
    const char* name;
    TCP         id;
};

constexpr NAMED PARAMS[] = {
    { "er", TCP::EPSILONR },
    { "tand", TCP::TAND },
    { "rho", TCP::RHO },
    { "h", TCP::H },
    { "hTop", TCP::H_T },
    { "t", TCP::T },
    { "w", TCP::PHYS_WIDTH },
    { "dIn", TCP::PHYS_DIAM_IN },
    { "s", TCP::PHYS_S },
    { "dOut", TCP::PHYS_DIAM_OUT },
    { "len", TCP::PHYS_LEN },
    { "rough", TCP::ROUGH },
    { "mur", TCP::MUR },
    { "murc", TCP::MURC },
    { "f", TCP::FREQUENCY },
    { "a", TCP::STRIPLINE_A },
    { "twists", TCP::TWISTEDPAIR_TWIST },
    { "erEnv", TCP::TWISTEDPAIR_EPSILONR_ENV },
    { "z0", TCP::Z0 },
    { "zEven", TCP::Z0_E },
    { "zOdd", TCP::Z0_O },
    { "angle", TCP::ANG_L },
    { "skin", TCP::SKIN_DEPTH },
    { "lossDielectric", TCP::LOSS_DIELECTRIC },
    { "lossConductor", TCP::LOSS_CONDUCTOR },
    { "cutoff", TCP::CUTOFF_FREQUENCY },
    { "erEff", TCP::EPSILON_EFF },
    { "erEffEven", TCP::EPSILON_EFF_EVEN },
    { "erEffOdd", TCP::EPSILON_EFF_ODD },
    { "delay", TCP::UNIT_PROP_DELAY },
    { "delayEven", TCP::UNIT_PROP_DELAY_EVEN },
    { "delayOdd", TCP::UNIT_PROP_DELAY_ODD },
    { "attenCond", TCP::ATTEN_COND },
    { "attenCondEven", TCP::ATTEN_COND_EVEN },
    { "attenCondOdd", TCP::ATTEN_COND_ODD },
    { "attenDielectric", TCP::ATTEN_DILECTRIC },
    { "attenDielectricEven", TCP::ATTEN_DILECTRIC_EVEN },
    { "attenDielectricOdd", TCP::ATTEN_DILECTRIC_ODD },
    { "zDiff", TCP::Z_DIFF },
    { "zCommon", TCP::Z_COMM },
    { "coupling", TCP::COUPLING_K },
    { "backMetal", TCP::CPW_BACKMETAL },
    { "model", TCP::DIELECTRIC_MODEL_SEL },
    { "specF", TCP::EPSILONR_SPEC_FREQ },
    { "mask", TCP::SOLDERMASK_PRESENT },
    { "maskT", TCP::SOLDERMASK_THICKNESS },
    { "maskEr", TCP::SOLDERMASK_EPSILONR },
    { "maskTand", TCP::SOLDERMASK_TAND },
    { "maskGaps", TCP::SOLDERMASK_FILLS_GAPS },
};

constexpr int PARAM_COUNT = sizeof( PARAMS ) / sizeof( PARAMS[0] );
static_assert( PARAM_COUNT * 2 <= sizeof( g_numbers ) / sizeof( g_numbers[0] ) );


/// The modes that propagate, where the kind of line has any
template <typename LINE>
std::string modes( const LINE& aLine )
{
    if constexpr( requires { aLine.GetTEModes(); } )
        return aLine.GetTEModes() + "\n" + aLine.GetTMModes();
    else
        return "";
}


/**
 * One line, as PANEL_TRANSLINE does it (TRANSLINE::getProperties, then analyze or synthesize).
 *
 * @param aTarget the index of the parameter to solve for (the kind of line's own choice when it isn't one it solves for).
 *                Two coupled lines: the width or the gap, for the odd impedance; without one both, for the even one too
 */
template <typename LINE>
int solve( bool aSynthesize, int aTarget )
{
    // (Which parameters a kind of line has is its own business)
    struct OPEN : LINE
    {
        bool Has( TCP aId ) const { return this->m_parameters.contains( aId ); }
    } line;

    double in[static_cast<int>( TCP::EXTRAS_COUNT )] = {};

    for( int i = 0; i < PARAM_COUNT; ++i )
        in[static_cast<int>( PARAMS[i].id )] = g_numbers[i];

    const auto value = [&]( TCP aId ) -> double& { return in[static_cast<int>( aId )]; };

    value( TCP::SIGMA ) = 1.0 / value( TCP::RHO );
    value( TCP::EPSILON_EFF ) = 1.0;
    value( TCP::SKIN_DEPTH ) = 1.0
                               / std::sqrt( M_PI * value( TCP::FREQUENCY ) * value( TCP::MURC )
                                            * TRANSLINE_CALCULATIONS::MU0 * value( TCP::SIGMA ) );

    for( int id = 0; id < static_cast<int>( TCP::EXTRAS_COUNT ); ++id )
    {
        if( line.Has( static_cast<TCP>( id ) ) )
            line.SetParameter( static_cast<TCP>( id ), in[id] );
    }

    bool found = true;

    if( aSynthesize )
    {
        SYNTHESIZE_OPTS how = SYNTHESIZE_OPTS::DEFAULT;

        if( aTarget >= 0 && aTarget < PARAM_COUNT )
        {
            const TCP target = PARAMS[aTarget].id;

            line.SetSynthesizeTarget( target );

            if constexpr( std::is_same_v<LINE, COUPLED_MICROSTRIP> || std::is_same_v<LINE, COUPLED_STRIPLINE> )
                how = target == TCP::PHYS_S ? SYNTHESIZE_OPTS::FIX_WIDTH : SYNTHESIZE_OPTS::FIX_SPACING;
        }

        found = line.Synthesize( how );
    }
    else
    {
        line.Analyse();
    }

    for( int i = 0; i < PARAM_COUNT; ++i )
    {
        g_numbers[i] = std::numeric_limits<double>::quiet_NaN();
        g_numbers[PARAM_COUNT + i] = 0;
    }

    const auto take = [&]( const auto& aResults )
    {
        for( int i = 0; i < PARAM_COUNT; ++i )
        {
            const auto it = aResults.find( PARAMS[i].id );

            if( it == aResults.end() )
                continue;

            g_numbers[i] = it->second.first;
            g_numbers[PARAM_COUNT + i] = static_cast<double>( it->second.second );
        }
    };

    take( line.GetAnalysisResults() );

    if( aSynthesize )
        take( line.GetSynthesisResults() );

    g_text = modes<LINE>( line );
    return found;
}


std::vector<double> decades( int aSeries, int aFirst, int aLast )
{
    std::vector<double> all;

    for( int decade = aFirst; decade <= aLast; ++decade )
    {
        ESERIES::ESERIES_IN_DECADE values( aSeries, decade );
        all.insert( all.end(), values.begin(), values.end() );
    }

    return all;
}
} // namespace


/// The array that numbers go in and come out by
EXPORT( numbers ) double* numbers()
{
    return g_numbers;
}


/// The text of the last call (UTF-8, ends with 0)
EXPORT( text ) const char* text()
{
    return g_text.c_str();
}


/// text(): the names of a line's parameters, in the order that line() has them in numbers()
EXPORT( params ) int params()
{
    g_text.clear();

    for( const NAMED& param : PARAMS )
        g_text += std::string( param.name ) + "\n";

    return PARAM_COUNT;
}


/**
 * A transmission line. In: its parameters. Out: those that were worked out (NaN: not of this kind), then the status of
 * each (0: fine, 1: a warning, 2: an error); text(): the TE and the TM modes.
 *
 * @return 0 when no size gives the impedance asked for
 */
EXPORT( line ) int line( int aKind, int aSynthesize, int aTarget )
{
    switch( aKind )
    {
    case 0:  return solve<MICROSTRIP>( aSynthesize, aTarget );
    case 1:  return solve<COUPLED_MICROSTRIP>( aSynthesize, aTarget );
    case 2:  return solve<STRIPLINE>( aSynthesize, aTarget );
    case 3:  return solve<COUPLED_STRIPLINE>( aSynthesize, aTarget );
    case 4:  return solve<COPLANAR>( aSynthesize, aTarget ); // (with and without metal under it: "backMetal")
    case 5:  return solve<RECTWAVEGUIDE>( aSynthesize, aTarget );
    case 6:  return solve<COAX>( aSynthesize, aTarget );
    case 7:  return solve<TWISTEDPAIR>( aSynthesize, aTarget );
    default: return -1;
    }
}


/// The values of an E series (0: E1, 1: E3, ... 7: E192) from 10^aFirst up to under 10^(aLast + 1)
EXPORT( eseries ) int eseries( int aSeries, int aFirst, int aLast )
{
    const std::vector<double> values = decades( aSeries, aFirst, aLast );
    const int                 count = static_cast<int>( std::min( values.size(), std::size( g_numbers ) ) );

    std::copy_n( values.begin(), count, g_numbers );
    return count;
}


/**
 * A resistance from two, three, and four resistors of a series up to E24. In: the resistance, then two values that can't
 * be used (0: none). Out: the three resistances; text(): how each is made, empty when fewer resistors do as well.
 */
EXPORT( resistors ) int resistors( int aSeries )
{
    static RES_EQUIV_CALC calc;

    const double target = g_numbers[0];

    calc.SetSeries( aSeries );
    calc.NewCalc( target );
    calc.Exclude( target );
    calc.Exclude( g_numbers[1] );
    calc.Exclude( g_numbers[2] );
    calc.Calculate();
    g_text.clear();

    int n = 0;

    for( const std::optional<RESISTANCE>& result : calc.GetResults() )
    {
        g_numbers[n++] = result ? result->value : std::numeric_limits<double>::quiet_NaN();
        g_text += ( result ? result->name : "" ) + "\n";
    }

    return n;
}


/**
 * Dividers with a ratio R1 / R2 and an impedance (numbers 0 and 1). Out, for each: R1 (its two resistors, and whether
 * they are in parallel), R2 the same, the impedance, the error of the target, and the error of the impedance.
 */
EXPORT( dividers ) int dividers( int aSeries, int aParallel, int aVoltage )
{
    const std::vector<R_DIVIDER> found = FindResistorDividers(
            g_numbers[0], g_numbers[1], aParallel ? R_DIVIDER_IMPEDANCE::PARALLEL : R_DIVIDER_IMPEDANCE::SERIES,
            decades( aSeries, -3, 12 ), aVoltage ? R_DIVIDER_TARGET::VOLTAGE : R_DIVIDER_TARGET::RESISTOR_RATIO );
    double* out = g_numbers;

    for( const R_DIVIDER& divider : found )
    {
        for( const R_DIVIDER_LEG* leg : { &divider.Top, &divider.Bottom } )
        {
            *out++ = leg->A;
            *out++ = leg->B;
            *out++ = leg->Parallel;
        }

        *out++ = divider.Impedance;
        *out++ = divider.TargetError;
        *out++ = divider.ImpedanceError;
    }

    return static_cast<int>( found.size() );
}


/**
 * IEC 60664-1, in the units of KiCad's page. In: the rated voltage (V), the transient overvoltage and the recurring peak
 * voltage (kV), the RMS voltage (V), and the altitude (m). Out: the impulse voltage for the rated one (V), the clearance,
 * the creepage distance, and the narrowest groove that counts (mm). Below 0: it can't be told.
 */
EXPORT( spacing ) void spacing( int aCategory, int aInsulation, int aPollution, int aMaterial, int aBoard )
{
    IEC60664 calc;

    calc.SetRatedVoltage( g_numbers[0] );
    calc.SetTransientVoltage( g_numbers[1] );
    calc.SetPeakVoltage( g_numbers[2] );
    calc.SetRMSVoltage( g_numbers[3] );
    calc.SetAltitude( g_numbers[4] );
    calc.SetOvervoltageCategory( static_cast<IEC60664::OV_CATEGORY>( aCategory ) );
    calc.SetInsulationType( static_cast<IEC60664::INSULATION_TYPE>( aInsulation ) );
    calc.SetPollutionDegree( static_cast<IEC60664::POLLUTION_DEGREE>( aPollution ) );
    calc.SetMaterialGroup( static_cast<IEC60664::MATERIAL_GROUP>( aMaterial ) );
    calc.SetPCBMaterial( aBoard );
    calc.Compute();
    g_numbers[0] = calc.GetRatedImpulseWithstandVoltage();
    g_numbers[1] = calc.GetClearanceDistance();
    g_numbers[2] = calc.GetCreepageDistance();
    g_numbers[3] = calc.GetMinGrooveWidth();
}


/// The width of a track for a current
EXPORT( trackWidth ) double trackWidth( double aCurrent, double aThickness, double aRise, int aInternal )
{
    return TRACK_WIDTH_CALCULATIONS::WidthFromCurrent( aCurrent, aThickness / METERS_PER_MIL, aRise, aInternal )
           * METERS_PER_MIL;
}


/// The current that a track of a width can carry
EXPORT( trackCurrent ) double trackCurrent( double aWidth, double aThickness, double aRise, int aInternal )
{
    return TRACK_WIDTH_CALCULATIONS::CurrentFromWidth( aWidth / METERS_PER_MIL, aThickness / METERS_PER_MIL, aRise,
                                                       aInternal );
}
