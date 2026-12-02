# Replaces the icon embedded in a Windows executable with an .ico file.
#
# The packaged app is Electron's prebuilt electron.exe renamed, so it still
# carries Electron's icon. This swaps the icon resources in place with the
# Win32 resource-update API: no extra tool or npm dependency needed.
#
#   powershell -NoProfile -File scripts\set-exe-icon.ps1 <exe> <ico>

param(
    [Parameter(Mandatory)] [string] $Exe,
    [Parameter(Mandatory)] [string] $Ico
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

public static class ExeIcon {
    const int RT_ICON = 3, RT_GROUP_ICON = 14;
    const uint LOAD_LIBRARY_AS_DATAFILE = 2;

    delegate bool EnumNameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
    delegate bool EnumLangProc(IntPtr module, IntPtr type, IntPtr name, ushort lang, IntPtr param);

    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumNameProc proc, IntPtr param);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, EnumLangProc proc, IntPtr param);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string path, bool deleteExisting);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResource(IntPtr update, IntPtr type, string name, ushort lang, byte[] data, uint size);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool EndUpdateResource(IntPtr update, bool discard);

    // An existing resource: its name (ordinal or string) and language.
    class Res { public string Name; public int Id; public ushort Lang; }

    static List<Res> List(IntPtr module, int type) {
        var found = new List<Res>();
        EnumResourceNames(module, (IntPtr)type, (m, t, name, p) => {
            var res = new Res();
            if (((long)name >> 16) == 0) res.Id = (int)name; else res.Name = Marshal.PtrToStringUni(name);
            EnumResourceLanguages(m, t, name, (m2, t2, n2, lang, p2) => { res.Lang = lang; return false; }, IntPtr.Zero);
            found.Add(res);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void Apply(string exe, string ico) {
        byte[] file = File.ReadAllBytes(ico);
        int count = BitConverter.ToUInt16(file, 4);
        if (BitConverter.ToUInt16(file, 2) != 1 || count == 0) throw new Exception(ico + " is not an icon file");

        IntPtr module = LoadLibraryEx(exe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (module == IntPtr.Zero) throw new Exception("cannot open " + exe);
        List<Res> groups, icons;
        try { groups = List(module, RT_GROUP_ICON); icons = List(module, RT_ICON); }
        finally { FreeLibrary(module); }
        ushort lang = groups.Count > 0 ? groups[0].Lang : (ushort)1033;

        IntPtr update = BeginUpdateResource(exe, false);
        if (update == IntPtr.Zero) throw new Exception("BeginUpdateResource failed: " + Marshal.GetLastWin32Error());
        // Remove every old icon so Explorer cannot fall back to one of them.
        foreach (var g in groups) Delete(update, RT_GROUP_ICON, g);
        foreach (var i in icons) Delete(update, RT_ICON, i);

        var group = new MemoryStream();
        var w = new BinaryWriter(group);
        w.Write((ushort)0); w.Write((ushort)1); w.Write((ushort)count);
        for (int i = 0; i < count; i++) {
            int e = 6 + i * 16;
            int size = BitConverter.ToInt32(file, e + 8), offset = BitConverter.ToInt32(file, e + 12);
            byte[] image = new byte[size];
            Array.Copy(file, offset, image, 0, size);
            ushort id = (ushort)(i + 1);
            if (!UpdateResource(update, (IntPtr)RT_ICON, (IntPtr)id, lang, image, (uint)size)) Fail(update, "icon");
            w.Write(file, e, 12);   // width, height, colours, reserved, planes, bit count, size
            w.Write(id);
        }
        byte[] dir = group.ToArray();
        // Keep the original group's name: Windows shows the first group, and
        // named groups sort before numbered ones.
        bool ok = groups.Count > 0 && groups[0].Name != null
            ? UpdateResource(update, (IntPtr)RT_GROUP_ICON, groups[0].Name, lang, dir, (uint)dir.Length)
            : UpdateResource(update, (IntPtr)RT_GROUP_ICON, (IntPtr)(groups.Count > 0 ? groups[0].Id : 1), lang, dir, (uint)dir.Length);
        if (!ok) Fail(update, "group");
        if (!EndUpdateResource(update, false)) throw new Exception("EndUpdateResource failed: " + Marshal.GetLastWin32Error());
    }

    static void Delete(IntPtr update, int type, Res res) {
        if (res.Name != null) UpdateResource(update, (IntPtr)type, res.Name, res.Lang, null, 0);
        else UpdateResource(update, (IntPtr)type, (IntPtr)res.Id, res.Lang, null, 0);
    }

    static void Fail(IntPtr update, string what) {
        int error = Marshal.GetLastWin32Error();
        EndUpdateResource(update, true);
        throw new Exception("UpdateResource (" + what + ") failed: " + error);
    }
}
'@

[ExeIcon]::Apply((Resolve-Path $Exe).Path, (Resolve-Path $Ico).Path)
Write-Host "Icon of $Exe set from $Ico"
