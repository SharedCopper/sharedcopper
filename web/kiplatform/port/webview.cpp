/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Replaces KiCad libs/kiplatform/port/wxgtk/webview.cpp; there is no wxWebView in the web
 * core. Built through KiCad patch 0004 (KICAD_WEB_LAYER).
 */

#include <kiplatform/webview.h>

namespace KIPLATFORM::WEBVIEW
{
bool SaveCookies( wxWebView* aWebView, const wxString& aTargetFile )
{
    return false;
}

bool LoadCookies( wxWebView* aWebView, const wxString& aSourceFile )
{
    return false;
}

bool DeleteCookies( wxWebView* aWebView )
{
    return false;
}
} // namespace KIPLATFORM::WEBVIEW
