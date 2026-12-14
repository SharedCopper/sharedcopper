using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Mutes one process's audio sessions (Windows Core Audio: its ISimpleAudioVolume on every active output), so a
    /// hidden SolidWorks' error sounds stay quiet. Only that app: never the system volume or the System Sounds
    /// session. A session appears when the process first plays a sound, so Poll is called often; Restore unmutes what
    /// was muted before the process exits (Windows remembers an app's mute for its next run).
    /// </summary>
    internal sealed class AppMute
    {
        readonly int _pid;
        readonly List<ISimpleAudioVolume> _muted = new List<ISimpleAudioVolume>();
        readonly HashSet<string> _seen = new HashSet<string>();
        static Guid _context = Guid.NewGuid();

        public AppMute(int pid) { _pid = pid; }

        /// <summary>Mute any session of the process not muted yet. Returns how many it muted now.</summary>
        public int Poll()
        {
            var n = 0;
            try
            {
                var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                en.EnumAudioEndpoints(0 /* render */, 1 /* active */, out var devices);
                devices.GetCount(out var count);
                for (var d = 0; d < count; d++)
                {
                    devices.Item(d, out var device);
                    var iid = typeof(IAudioSessionManager2).GUID;
                    device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out var o);
                    var mgr = (IAudioSessionManager2)o;
                    mgr.GetSessionEnumerator(out var sessions);
                    sessions.GetCount(out var sc);
                    for (var i = 0; i < sc; i++)
                    {
                        sessions.GetSession(i, out var ctl);
                        var c2 = (IAudioSessionControl2)ctl;
                        if (c2.GetProcessId(out var pid) != 0 || pid != _pid || c2.IsSystemSoundsSession() == 0) continue;
                        c2.GetSessionInstanceIdentifier(out var id);
                        if (!_seen.Add($"{d}|{id}")) continue;
                        var vol = (ISimpleAudioVolume)ctl;
                        vol.GetMute(out var already);
                        if (already) continue;
                        vol.SetMute(true, ref _context);
                        _muted.Add(vol);
                        n++;
                    }
                }
            }
            catch (Exception ex) when (ex is COMException || ex is InvalidCastException)
            {
                Console.Error.WriteLine("mute: " + ex.Message);
            }
            return n;
        }

        /// <summary>Unmute what this muted.</summary>
        public void Restore()
        {
            foreach (var v in _muted)
                try { v.SetMute(false, ref _context); } catch (COMException) { /* its process is gone */ }
            _muted.Clear();
        }

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceCollection
        {
            [PreserveSig] int GetCount(out int count);
            [PreserveSig] int Item(int index, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object o);
        }

        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionManager2
        {
            [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int flags, out IntPtr control);
            [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int flags, out IntPtr volume);
            [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionEnumerator
        {
            [PreserveSig] int GetCount(out int count);
            [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
        }

        [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionControl2
        {
            // IAudioSessionControl
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName(out IntPtr name);
            [PreserveSig] int SetDisplayName(string name, ref Guid context);
            [PreserveSig] int GetIconPath(out IntPtr path);
            [PreserveSig] int SetIconPath(string path, ref Guid context);
            [PreserveSig] int GetGroupingParam(out Guid param);
            [PreserveSig] int SetGroupingParam(ref Guid param, ref Guid context);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
            // IAudioSessionControl2
            [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetProcessId(out int pid);
            /// <summary>S_OK (0) when it is the System Sounds session, S_FALSE (1) when not.</summary>
            [PreserveSig] int IsSystemSoundsSession();
        }

        [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISimpleAudioVolume
        {
            [PreserveSig] int SetMasterVolume(float level, ref Guid context);
            [PreserveSig] int GetMasterVolume(out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
            [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        }
    }
}
