using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace TandemDesktop
{
    // Use the modern Windows file dialog so pinned folders, path entry,
    // keyboard navigation and network shares all work like File Explorer.
    internal static class FolderPicker
    {
        [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        class FileOpenDialog {}

        [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes();
            void SetFileTypeIndex();
            void GetFileTypeIndex();
            void Advise();
            void Unadvise();
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder();
            void SetFolder();
            void GetFolder();
            void GetCurrentSelection();
            void SetFileName();
            void GetFileName();
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void SetFileNameLabel();
            void GetResult(out IShellItem result);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler();
            void GetParent();
            void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }

        public static string Open(IWin32Window parent)
        {
            const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800, DontAddToRecent = 0x2000000;
            var dialog = (IFileDialog)new FileOpenDialog();
            IShellItem result = null;
            try {
                uint options;
                dialog.GetOptions(out options);
                dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist | DontAddToRecent);
                dialog.SetTitle("选择项目文件夹");
                dialog.SetOkButtonLabel("选择文件夹");
#if SMOKE
                // Exercise the real shell object without opening an interactive window.
                dialog.GetOptions(out options);
                if ((options & PickFolders) == 0) throw new InvalidOperationException();
                return "";
#else
                int hr = dialog.Show(parent.Handle);
                if (hr == unchecked((int)0x800704C7)) return ""; // Cancel
                Marshal.ThrowExceptionForHR(hr);
                dialog.GetResult(out result);
                string path;
                result.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
                return path;
#endif
            } finally {
                if (result != null) Marshal.ReleaseComObject(result);
                Marshal.ReleaseComObject(dialog);
            }
        }
    }
}
