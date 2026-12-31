# SPDX-License-Identifier: AGPL-3.0-or-later
import base64

from .. import _values as v


class PyEmbeddedImage:
    def __init__(self, data, isBase64=True):
        self.data, self.isBase64 = data, isBase64

    def GetData(self):
        return base64.b64decode(self.data) if self.isBase64 else self.data

    def GetBitmap(self):
        return v.Bitmap(self.GetData())

    def GetIcon(self):
        return v.Icon(self.GetData())

    def GetImage(self):
        return v.Image(self.GetData())

    Bitmap, Icon, Image = property(GetBitmap), property(GetIcon), property(GetImage)
