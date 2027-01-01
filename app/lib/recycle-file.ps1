# All paths are passed through environment variables and never evaluated as code.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class ShareRecycle {
 [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IShellItem {}
 [ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IFileOperation {
  void Advise(IntPtr sink, out uint cookie);
  void Unadvise(uint cookie);
  void SetOperationFlags(uint flags);
  void SetProgressMessage([MarshalAs(UnmanagedType.LPWStr)] string message);
  void SetProgressDialog(IntPtr dialog);
  void SetProperties(IntPtr properties);
  void SetOwnerWindow(IntPtr window);
  void ApplyPropertiesToItem(IShellItem item);
  void ApplyPropertiesToItems(IntPtr items);
  void RenameItem(IShellItem item, [MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr sink);
  void RenameItems(IntPtr items,[MarshalAs(UnmanagedType.LPWStr)] string name);
  void MoveItem(IShellItem item, IShellItem folder,[MarshalAs(UnmanagedType.LPWStr)] string name,IntPtr sink);
  void MoveItems(IntPtr items, IShellItem folder);
  void CopyItem(IShellItem item,IShellItem folder,[MarshalAs(UnmanagedType.LPWStr)] string name,IntPtr sink);
  void CopyItems(IntPtr items,IShellItem folder);
  void DeleteItem(IShellItem item,IntPtr sink);
  void DeleteItems(IntPtr items);
  void NewItem(IShellItem folder,uint attributes,[MarshalAs(UnmanagedType.LPWStr)] string name,[MarshalAs(UnmanagedType.LPWStr)] string template,IntPtr sink);
  void PerformOperations();
  [return:MarshalAs(UnmanagedType.Bool)] bool GetAnyOperationsAborted();
 }
 [StructLayout(LayoutKind.Sequential,Pack=8)] struct QueryInfo { public uint cbSize; public long i64Size; public long i64NumItems; }
 [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string path,IntPtr bind,ref Guid iid,[MarshalAs(UnmanagedType.Interface)] out IShellItem item);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHQueryRecycleBin(string root,ref QueryInfo info);
 public static void Run(string file) {
  if(String.IsNullOrEmpty(file)||!Path.IsPathRooted(file)||!File.Exists(file))throw new IOException("Source file missing");
  if((File.GetAttributes(file)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)throw new IOException("Not a normal file");
  var root = Path.GetPathRoot(file);
  if(new DriveInfo(root).DriveType!=DriveType.Fixed)throw new IOException("Recycle Bin requires a supported fixed local drive");
  var query=new QueryInfo();query.cbSize=(uint)Marshal.SizeOf(typeof(QueryInfo));
  Marshal.ThrowExceptionForHR(SHQueryRecycleBin(root,ref query));
  var iid=typeof(IShellItem).GUID;
  IShellItem item=null; IFileOperation op=null;
  try {
   Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(file,IntPtr.Zero,ref iid,out item));
   op=(IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3AD05575-8857-4850-9277-11B85BDB8E09")));
   // FOFX_RECYCLEONDELETE explicitly requests recycling, never an unqualified delete.
   // FOF_ALLOWUNDO, FOF_SILENT, FOF_NOERRORUI, FOF_NOCONFIRMATION.
   op.SetOperationFlags(0x00080000u|0x40u|0x4u|0x400u|0x10u);
   op.DeleteItem(item,IntPtr.Zero);op.PerformOperations();
   if(op.GetAnyOperationsAborted()||File.Exists(file))throw new IOException("Recycle operation was not completed");
  } finally { if(op!=null)Marshal.FinalReleaseComObject(op); if(item!=null)Marshal.FinalReleaseComObject(item); }
 }
}
"@
if ($env:KREA2_SHARE_RECYCLE_COMPILE_ONLY -eq '1') { exit 0 }
[ShareRecycle]::Run($env:KREA2_SHARE_RECYCLE_FILE)
