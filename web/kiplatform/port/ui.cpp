/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Replaces KiCad libs/kiplatform/port/wxgtk/ui.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later). The web core has no native windows (the editor UI is web-native), so
 * these return neutral answers and window operations do nothing. Built through KiCad patch
 * 0004 (KICAD_WEB_LAYER).
 */

#include <kiplatform/ui.h>

#include <wx/colour.h>
#include <wx/event.h>
#include <wx/gdicmn.h>
#include <wx/settings.h>
#include <wx/window.h>


bool KIPLATFORM::UI::IsDarkTheme()
{
    return false;
}


wxColour KIPLATFORM::UI::GetDialogBGColour()
{
    return wxSystemSettings::GetColour( wxSYS_COLOUR_BTNFACE );
}


void KIPLATFORM::UI::ForceFocus( wxWindow* aWindow )
{
}


bool KIPLATFORM::UI::IsWindowActive( wxWindow* aWindow )
{
    return false;
}


void KIPLATFORM::UI::ReparentModal( wxNonOwnedWindow* aWindow )
{
}


void KIPLATFORM::UI::ReparentWindow( wxNonOwnedWindow* aWindow, wxTopLevelWindow* aParent )
{
}


void KIPLATFORM::UI::FixupCancelButtonCmdKeyCollision( wxWindow* aWindow )
{
}


bool KIPLATFORM::UI::IsStockCursorOk( wxStockCursor aCursor )
{
    return true;
}


void KIPLATFORM::UI::LargeChoiceBoxHack( wxChoice* aChoice )
{
}


void KIPLATFORM::UI::EllipsizeChoiceBox( wxChoice* aChoice )
{
}


double KIPLATFORM::UI::GetPixelScaleFactor( const wxWindow* aWindow )
{
    return 1.0;
}


double KIPLATFORM::UI::GetContentScaleFactor( const wxWindow* aWindow )
{
    return 1.0;
}


double KIPLATFORM::UI::GetDisplayRefreshRate( const wxWindow* aWindow )
{
    return 60.0;
}


void KIPLATFORM::UI::GetInfoBarColours( wxColour& aFGColour, wxColour& aBGColour )
{
    aFGColour = *wxBLACK;
    aBGColour = *wxWHITE;
}


wxWindow* KIPLATFORM::UI::CreateCanvasOverlay( wxWindow* aCanvas )
{
    return nullptr;
}


wxSize KIPLATFORM::UI::GetUnobscuredSize( const wxWindow* aWindow )
{
    return aWindow ? aWindow->GetClientSize() : wxSize();
}


void KIPLATFORM::UI::SetOverlayScrolling( const wxWindow* aWindow, bool overlay )
{
}


bool KIPLATFORM::UI::AllowIconsInMenus()
{
    return false;
}


bool KIPLATFORM::UI::SupportsKeyState()
{
    return false;
}


wxKeyEvent KIPLATFORM::UI::GetNativePopupDismissalEvent()
{
    return wxKeyEvent( wxEVT_NULL );
}


bool KIPLATFORM::UI::PrepareChoicePopup( wxWindow* aControl )
{
    return false;
}


wxPoint KIPLATFORM::UI::GetMousePosition()
{
    return wxPoint();
}


bool KIPLATFORM::UI::WarpPointer( wxWindow* aWindow, int aX, int aY )
{
    return false;
}


void KIPLATFORM::UI::ImmControl( wxWindow* aWindow, bool aEnable )
{
}


void KIPLATFORM::UI::ImeNotifyCancelComposition( wxWindow* aWindow )
{
}


bool KIPLATFORM::UI::InfiniteDragPrepareWindow( wxWindow* aWindow )
{
    return false;
}


void KIPLATFORM::UI::InfiniteDragReleaseWindow()
{
}


void KIPLATFORM::UI::StabilizeWindowPosition( wxWindow* aWindow )
{
}


wxPoint KIPLATFORM::UI::GetRestorablePosition( wxWindow* aWindow )
{
    return aWindow ? aWindow->GetPosition() : wxPoint();
}


void KIPLATFORM::UI::SetFloatLevel( wxWindow* aWindow )
{
}


void KIPLATFORM::UI::ReleaseChildWindow( wxNonOwnedWindow* aWindow )
{
}


void KIPLATFORM::UI::AllowNetworkFileSystems( wxDialog* aDialog )
{
}


void KIPLATFORM::UI::CancelPendingScroll( wxDataViewCtrl* aCtrl )
{
}


int KIPLATFORM::UI::GetColumnWidth( const wxDataViewColumn* aColumn )
{
    return 0;
}


void KIPLATFORM::UI::SetWMClass( wxWindow* aWindow, const wxString& aClass )
{
}


void KIPLATFORM::UI::GetNativeWindowHandles( wxWindow* aWindow, void** aHandle, void** aDisplay,
                                             int* aDisplayType )
{
    if( aHandle )
        *aHandle = nullptr;

    if( aDisplay )
        *aDisplay = nullptr;

    if( aDisplayType )
        *aDisplayType = DISPLAY_UNKNOWN;
}


void KIPLATFORM::UI::PrepareForExternalRendering( wxWindow* aWindow )
{
}


void KIPLATFORM::UI::KeepAboveExternalRendering( wxWindow* aChild )
{
}


void KIPLATFORM::UI::RebindOnRealize( wxWindow* aWindow )
{
}
