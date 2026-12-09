/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a model file's scene name (model_scenes.h), shared by the core and the models module.
 */

#include "model_scenes.h"

#include <fstream>
#include <iterator>

#include <picosha2.h>


std::string SHAREDCOPPER::ModelSceneName( const std::string& aModelPath )
{
    std::ifstream in( aModelPath, std::ios::binary );

    if( !in )
        return {};

    std::string hex;
    picosha2::hash256_hex_string( std::istreambuf_iterator<char>( in ), std::istreambuf_iterator<char>(), hex );
    return hex + ".3dc";
}
