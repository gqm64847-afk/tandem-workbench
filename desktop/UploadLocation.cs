using System;
using System.IO;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;

// The renderer may select a named location, never a path. Only offer the
// optional drive when the launcher can create a private, local directory.
internal static class UploadLocation
{
    internal static void Attach(Process service, string installation)
    {
        var env = service.StartInfo.EnvironmentVariables;
        env.Remove("TANDEM_UPLOAD_ROOT");
        string created = null;
        try {
            var drive = new DriveInfo(Path.GetPathRoot(installation));
            if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS") return;
            using (var identity = WindowsIdentity.GetCurrent()) {
                var sid = identity.User;
                if (sid == null) return;
                var security = new DirectorySecurity();
                security.SetAccessRuleProtection(true, false);
                security.AddAccessRule(new FileSystemAccessRule(
                    sid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
                var dir = Path.Combine(installation, "Tandem-Uploads-" + Guid.NewGuid().ToString("N"));
                if (Directory.Exists(dir) || File.Exists(dir)) return;
                var folder = Directory.CreateDirectory(dir, security);
                created = dir;
                if ((folder.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException();
                var acl = folder.GetAccessControl();
                if (!acl.AreAccessRulesProtected) throw new IOException();
                var rules = acl.GetAccessRules(true, true, typeof(SecurityIdentifier));
                if (rules.Count != 1 || !rules[0].IdentityReference.Equals(sid)) throw new IOException();
                service.Exited += delegate { RemoveEmpty(dir); };
                env["TANDEM_UPLOAD_ROOT"] = dir;
            }
        } catch {
            if (created != null) RemoveEmpty(created);
        }
    }

    static void RemoveEmpty(string directory)
    {
        try {
            if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) == 0)
                Directory.Delete(directory, false);
        } catch { }
    }
}
