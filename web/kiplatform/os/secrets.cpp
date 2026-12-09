/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Replaces KiCad libs/kiplatform/os/unix/secrets.cpp (libsecret). The web core keeps no
 * credentials; they belong to the hosting page or server. Built through KiCad patch 0004.
 */

#include <kiplatform/secrets.h>

namespace KIPLATFORM
{
namespace SECRETS
{
    bool StoreSecret( const wxString& aService, const wxString& aKey, const wxString& aSecret )
    {
        return false;
    }

    void StoreSecretAsync( const wxString& aService, const wxString& aKey, const wxString& aSecret,
                           std::function<void( bool )> aDone )
    {
        if( aDone )
            aDone( false );
    }

    bool GetSecret( const wxString& aService, const wxString& aKey, wxString& aSecret )
    {
        return false;
    }

    void GetSecretAsync( const wxString& aService, const wxString& aKey,
                         std::function<void( bool, const wxString& )> aDone )
    {
        if( aDone )
            aDone( false, wxEmptyString );
    }

    bool GetSecretNoPrompt( const wxString& aService, const wxString& aKey, wxString& aSecret )
    {
        return false;
    }

    bool DeleteSecret( const wxString& aService, const wxString& aKey )
    {
        return false;
    }
} // namespace SECRETS
} // namespace KIPLATFORM
