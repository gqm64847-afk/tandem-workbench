using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace TandemDesktop
{
    // Only one fixed file, never a renderer-supplied path. All disk I/O stays
    // off the window thread and each write completes before the next starts.
    internal sealed class DesktopState
    {
        internal const int Limit = 4 * 1024 * 1024;
        readonly string directory;
        readonly string file;
        readonly UTF8Encoding utf8 = new UTF8Encoding(false, true);
        Task tail = Task.FromResult(0);
        bool readable;

        public DesktopState(string directory)
        {
            this.directory = directory;
            file = Path.Combine(directory, "state-v7.bin");
        }

        // Access to tail is serialized by the WebView2 window thread.
        public Task<string> Execute(string action, string payload)
        {
            Task<string> next = tail.ContinueWith(_ => {
                if (action == "read") {
                    readable = false;
                    var data = Read();
                    readable = true;
                    return data;
                }
                if (action != "save" || !readable) throw new InvalidOperationException();
                Save(payload);
                return "";
            }, CancellationToken.None, TaskContinuationOptions.None, TaskScheduler.Default);
            tail = next;
            return next;
        }

        string Read()
        {
            // Older releases may still be running. Only read its protected file on first
            // launch. Never let two independent processes save over one another.
            bool migrate = !File.Exists(file);
            var source = migrate ? Path.Combine(directory, "state-v6.bin") : file;
            if (migrate && !File.Exists(source)) source = Path.Combine(directory, "state-v5.bin");
            if (migrate && !File.Exists(source)) source = Path.Combine(directory, "state-v4.bin");
            if (migrate && !File.Exists(source)) source = Path.Combine(directory, "state-v3.bin");
            if (migrate && !File.Exists(source)) source = Path.Combine(directory, "state-v2.bin");
            if (migrate && !File.Exists(source)) source = Path.Combine(directory, "state-v1.bin");
            byte[] encrypted;
            try {
                using (var stream = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)) {
                    if (stream.Length < 1 || stream.Length > Limit + 65536) throw new InvalidDataException();
                    using (var reader = new BinaryReader(stream))
                        encrypted = reader.ReadBytes((int)stream.Length);
                }
            } catch (FileNotFoundException) { return ""; }
            catch (DirectoryNotFoundException) { return ""; }
            byte[] clear = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
            try {
                if (clear.Length > Limit) throw new InvalidDataException();
                var payload = utf8.GetString(clear);
                if (migrate && !File.Exists(file)) Save(payload);
                return payload;
            } finally { Array.Clear(clear, 0, clear.Length); }
        }

        void Save(string payload)
        {
            if (payload.Length < 2 || payload[0] != '{' || payload[payload.Length - 1] != '}' ||
                payload.Length > Limit || utf8.GetByteCount(payload) > Limit)
                throw new InvalidDataException();
            byte[] clear = utf8.GetBytes(payload);
            byte[] encrypted;
            try { encrypted = ProtectedData.Protect(clear, null, DataProtectionScope.CurrentUser); }
            finally { Array.Clear(clear, 0, clear.Length); }
            Directory.CreateDirectory(directory);
            var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try {
                using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    stream.Write(encrypted, 0, encrypted.Length);
                    stream.Flush(true);
                }
                if (File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
            } finally {
                try { File.Delete(temp); } catch (IOException) {}
            }
        }
    }
}
