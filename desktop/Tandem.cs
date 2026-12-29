using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Tandem")]
[assembly: AssemblyDescription("Tandem Agent 工作台")]
[assembly: AssemblyProduct("Tandem")]
[assembly: AssemblyVersion("0.8.2.0")]
[assembly: AssemblyFileVersion("0.8.2.0")]

namespace TandemDesktop
{
    internal sealed class Workbench : Form
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hwnd, int command);

        readonly string install = AppDomain.CurrentDomain.BaseDirectory;
        readonly string appData;
        readonly WebView2 view;
        readonly Label splash;
        readonly System.Windows.Forms.Timer watchdog = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer closeTimer = new System.Windows.Forms.Timer();
        readonly DesktopState state;
        Process server;
        bool closing;
        bool flushing;
        bool readyToClose;
        bool stateEnabled;
        bool folderOpen;
        bool reporting;
        Uri startPage;

        [STAThread]
        static int Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate {
                Environment.ExitCode = 4;
                Application.Exit();
            };
            try {
                // An auto-reset event also queues an activation during startup.
                // A versioned name lets an older window finish its current work.
                bool first;
                string name;
#if SMOKE
                name = @"Local\Tandem.Test." + new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory).Name;
#else
                using (var user = WindowsIdentity.GetCurrent())
                    name = @"Local\Tandem.Desktop.0.8.2." + user.User.Value;
#endif
                using (var signal = new EventWaitHandle(false, EventResetMode.AutoReset, name, out first)) {
                    if (!first) { signal.Set(); return 0; }
                    using (var window = new Workbench()) {
                        var handle = window.Handle;
                        var wake = ThreadPool.RegisterWaitForSingleObject(signal, delegate {
                            try { window.BeginInvoke((Action)window.Reactivate); }
                            catch (InvalidOperationException) {}
                        }, null, Timeout.Infinite, false);
                        try { Application.Run(window); }
                        finally { wake.Unregister(null); }
                    }
                }
            } catch {
#if !SMOKE
                MessageBox.Show("无法启动工作台。请检查安装文件是否齐全，并确认已安装 Microsoft Edge WebView2 运行时。", "Tandem",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
                return 5;
            }
            return Environment.ExitCode;
        }

        void Reactivate()
        {
            if (closing || flushing) return;
#if SMOKE
            File.WriteAllText(Path.Combine(install, "test-reactivated.txt"), "ok");
#else
            if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9); // SW_RESTORE
            Activate();
            view.Focus();
#endif
        }

        Workbench()
        {
            Text = "Tandem 0.8.2";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(11, 11, 11);
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            var screen = Screen.FromPoint(Cursor.Position).WorkingArea;
            float scale;
            using (var graphics = Graphics.FromHwnd(IntPtr.Zero)) scale = graphics.DpiX / 96f;
            MinimumSize = new Size((int)(440*scale), (int)(355*scale));
            int width = (int)Math.Min(1510*scale, screen.Width*0.93);
            int height = (int)Math.Min(965*scale, screen.Height*0.93);
            Bounds = new Rectangle(screen.Left + (screen.Width-width)/2, screen.Top + (screen.Height-height)/2, width, height);
#if SMOKE
            appData = Path.Combine(install, "test-profile");
            ShowInTaskbar = false;
            Opacity = 0;
            Location = new Point(-16000, -16000);
#else
            appData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Tandem");
            RestoreWindow(screen);
#endif
            state = new DesktopState(appData);
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
            splash = new Label {
                Text = "正在打开 Tandem…",
                TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.Gainsboro,
                Dock = DockStyle.Fill, Font = SystemFonts.MessageBoxFont
            };
            Controls.Add(view);
            Controls.Add(splash);
            splash.BringToFront();
            Shown += Begin;
            watchdog.Interval = 25000;
            watchdog.Tick += delegate { Fail("启动超时，请检查本地服务和 WebView2 运行时。"); };
            closeTimer.Interval = 7000;
            closeTimer.Tick += delegate { FinishClose(); };
        }

        void RestoreWindow(Rectangle workArea)
        {
            try {
                var layout = Path.Combine(appData, "window-v7.txt");
                if (!File.Exists(layout)) layout = Path.Combine(appData, "window-v6.txt");
                if (!File.Exists(layout)) layout = Path.Combine(appData, "window-v5.txt");
                if (!File.Exists(layout)) layout = Path.Combine(appData, "window-v4.txt");
                if (!File.Exists(layout)) layout = Path.Combine(appData, "window-v3.txt");
                if (!File.Exists(layout)) layout = Path.Combine(appData, "window-v2.txt");
                var fields = File.ReadAllText(File.Exists(layout) ? layout : Path.Combine(appData, "window.txt")).Split(',');
                var bounds = new Rectangle(int.Parse(fields[0]), int.Parse(fields[1]), int.Parse(fields[2]), int.Parse(fields[3]));
                var screen = Screen.FromRectangle(bounds).WorkingArea;
                if (bounds.Width >= MinimumSize.Width && bounds.Height >= MinimumSize.Height &&
                    bounds.Width <= screen.Width && bounds.Height <= screen.Height && screen.Contains(bounds))
                    Bounds = bounds;
                if (fields[4] == "1") WindowState = FormWindowState.Maximized;
            } catch {
                if (workArea.Width < 1300 || workArea.Height < 785) WindowState = FormWindowState.Maximized;
            }
        }

        protected override void OnHandleCreated(EventArgs args)
        {
            base.OnHandleCreated(args);
            ApplyTheme(false);
        }

        void ApplyTheme(bool light)
        {
            try {
                int dark = light ? 0 : 1, caption = light ? 0xf5f5f5 : 0x0b0b0b, foreground = light ? 0x151515 : 0xffffff;
                if (DwmSetWindowAttribute(Handle, 20, ref dark, 4) != 0)
                    DwmSetWindowAttribute(Handle, 19, ref dark, 4);
                DwmSetWindowAttribute(Handle, 35, ref caption, 4);
                DwmSetWindowAttribute(Handle, 36, ref foreground, 4);
            } catch (DllNotFoundException) {}
        }

        async Task<Uri> StartServer()
        {
            string project = Environment.GetEnvironmentVariable("TANDEM_ROOT");
            if (String.IsNullOrWhiteSpace(project) || !Directory.Exists(project))
                project = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var info = new ProcessStartInfo {
                FileName = Path.Combine(install, "node.exe"),
                Arguments = "server/start.mjs",
                WorkingDirectory = install,
                UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            info.EnvironmentVariables["TANDEM_PORT"] = "4195";
            info.EnvironmentVariables["TANDEM_WINDOW_CHILD"] = "1";
            info.EnvironmentVariables["TANDEM_ROOT"] = project;
            info.EnvironmentVariables["PATH"] = install + ";" + (info.EnvironmentVariables["PATH"] ?? "");
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            server = new Process { StartInfo = info };
            UploadLocation.Attach(server, install);
            server.Start();
            server.BeginErrorReadLine(); // Consume errors privately. Never display or log CLI data.
            server.EnableRaisingEvents = true;
            server.Exited += delegate {
                if (closing || !IsHandleCreated) return;
                try { BeginInvoke((Action)(() => Fail("本地服务已退出，请重新打开工作台。"))); }
                catch (InvalidOperationException) {}
            };
            string line = await server.StandardOutput.ReadLineAsync();
            // The only accepted capability URL comes directly from this process's anonymous pipe.
            if (line == null || !Regex.IsMatch(line, @"\ATandem http://127\.0\.0\.1:[1-9]\d{0,4}/\?launch=[A-Za-z0-9_-]{43}\z"))
                throw new InvalidDataException();
            return new Uri(line.Substring("Tandem ".Length), UriKind.Absolute);
        }

        bool SameOrigin(Uri uri)
        {
            return uri != null && uri.IsAbsoluteUri && uri.Scheme == "http" && uri.Host == "127.0.0.1" &&
                uri.Port == startPage.Port && uri.UserInfo.Length == 0;
        }

        bool TrustedPage(string url)
        {
            Uri candidate;
            return Uri.TryCreate(url, UriKind.Absolute, out candidate) && SameOrigin(candidate) &&
                candidate.AbsolutePath == startPage.AbsolutePath && candidate.Query == startPage.Query;
        }

        bool CanMessage()
        {
            return !closing && !reporting && server != null && !server.HasExited &&
                view.CoreWebView2 != null && TrustedPage(view.CoreWebView2.Source);
        }

        void Reply(string id, bool ok, string value)
        {
            try {
                if (CanMessage()) view.CoreWebView2.PostWebMessageAsString(id + (ok ? " ok " : " error ") + value);
            } catch (InvalidOperationException) {}
            catch (COMException) {}
        }

        void PickFolder(string id)
        {
            try {
                if (!CanMessage() || flushing) return;
                Reply(id, true, FolderPicker.Open(this));
            } catch {
                Reply(id, false, "无法打开文件夹选择器，请手动输入路径。");
            } finally { folderOpen = false; }
        }

        async void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            string message;
            try {
                if (!CanMessage() || !TrustedPage(args.Source)) return;
                message = args.TryGetWebMessageAsString();
            } catch { return; }
            if (String.IsNullOrEmpty(message)) return;
            if (message == "theme.light" || message == "theme.dark") {
                ApplyTheme(message == "theme.light");
                return;
            }
            if (flushing && (message == "close.ready" || message == "close.failed")) {
                BeginInvoke((Action)FinishClose);
                return;
            }
            if (message.Length < 42 || message[36] != ' ' || message.Length > DesktopState.Limit + 48) return;
            string id = message.Substring(0, 36);
            Guid parsed;
            if (!Guid.TryParseExact(id, "D", out parsed)) return;
            int offset = message.IndexOf(' ', 37);
            if (offset < 0 || offset > 43) return;
            string action = message.Substring(37, offset - 37);
            string value = message.Substring(offset + 1);
            if (action == "folder" && value.Length == 0) {
                if (folderOpen || flushing) { Reply(id, true, ""); return; }
                folderOpen = true;
                // A native dialog cannot run a nested message loop inside a WebView2 event.
                BeginInvoke((Action)(() => PickFolder(id)));
                return;
            }
            if (action != "save" && (action != "read" || value.Length != 0)) return;
            stateEnabled = true;
            try {
                var result = await state.Execute(action, value);
                Reply(id, true, result);
            } catch {
                Reply(id, false, action == "save" ? "本机草稿保存失败，请检查磁盘空间。" : "无法解密或读取本机草稿，原文件已保留。");
            }
        }

        void OpenExternal(string value, bool userClick)
        {
#if !SMOKE
            Uri target;
            if (!userClick || !Uri.TryCreate(value, UriKind.Absolute, out target) ||
                (target.Scheme != "https" && target.Scheme != "http") || String.IsNullOrEmpty(target.Host) ||
                target.IsLoopback || target.UserInfo.Length != 0 || target.AbsoluteUri.Contains(startPage.Query.Substring(8))) return;
            try { Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); }
            catch { MessageBox.Show(this, "无法打开默认浏览器。", Text); }
#endif
        }

        void Isolate(CoreWebView2 web, CoreWebView2Environment environment)
        {
            var settings = web.Settings;
            settings.AreDevToolsEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.IsWebMessageEnabled = true;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsBuiltInErrorPageEnabled = false;
            settings.AreDefaultScriptDialogsEnabled = false;
            settings.IsSwipeNavigationEnabled = false;
            // WebView2 owns the native drop target. A WinForms AllowDrop handler
            // would intercept the DataTransfer intended for the active chat pane.
            view.AllowExternalDrop = true;
            web.WebMessageReceived += Receive;
            web.PermissionRequested += (s, e) => { e.State = CoreWebView2PermissionState.Deny; };
            web.LaunchingExternalUriScheme += (s, e) => { e.Cancel = true; };
            web.DownloadStarting += (s, e) => { e.Cancel = true; };
            web.FrameNavigationStarting += (s, e) => { e.Cancel = true; };
            web.NewWindowRequested += (s, e) => {
                e.Handled = true;
                OpenExternal(e.Uri, e.IsUserInitiated);
            };
            web.NavigationStarting += (s, e) => {
                // A dropped URL can look user-initiated. External links in the
                // app explicitly use target="_blank" and are handled above.
                if (!TrustedPage(e.Uri)) e.Cancel = true;
            };
            web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            web.WebResourceRequested += (s, e) => {
                var value = e.Request.Uri;
                Uri candidate;
                if (Uri.TryCreate(value, UriKind.Absolute, out candidate) && SameOrigin(candidate)) return;
                if (value.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ||
                    value.StartsWith("blob:" + startPage.GetLeftPart(UriPartial.Authority) + "/", StringComparison.Ordinal)) return;
                e.Response = environment.CreateWebResourceResponse(null, 403, "Blocked", "");
            };
        }

        async void Begin(object sender, EventArgs args)
        {
            try {
                watchdog.Start();
                startPage = await StartServer();
                if (closing) return;
                var profile = Path.Combine(appData, "WebView-v7");
                Directory.CreateDirectory(profile);
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (closing) return;
                await view.EnsureCoreWebView2Async(environment);
                if (closing) return;
                var web = view.CoreWebView2;
                Isolate(web, environment);
                web.NavigationCompleted += Loaded;
                web.Navigate(startPage.AbsoluteUri);
            } catch (WebView2RuntimeNotFoundException) {
                Fail("没有找到 Microsoft Edge WebView2 运行时。");
            } catch {
                Fail("启动失败，请确认整个 Tandem 文件夹已解压，并检查本地服务和 WebView2 运行时。");
            }
        }

#if SMOKE
        async Task<bool> TestFileDrop(CoreWebView2 web)
        {
            // Drive Chromium's drag pipeline with a real, isolated disk file.
            // This runs only on the synthetic bridge page, never on a user's data.
            var file = Path.Combine(install, "smoke-drop.bundle");
            File.WriteAllText(file, "tandem-attachment");
            await web.ExecuteScriptAsync(@"window.addEventListener('dragover', e => {
                e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
            });
            window.addEventListener('drop', async e => {
                e.preventDefault();
                const [file] = e.dataTransfer.files;
                if (file?.name === 'smoke-drop.bundle' && await file.text() === 'tandem-attachment')
                    document.documentElement.dataset.fileDrop = 'ok';
            });");
            foreach (var phase in new [] { "dragEnter", "dragOver", "drop" }) {
                string args = "{\"type\":\"" + phase + "\",\"x\":16,\"y\":16,\"data\":{\"items\":[],\"files\":[\"" +
                    file.Replace("\\", "\\\\") + "\"],\"dragOperationsMask\":1}}";
                await web.CallDevToolsProtocolMethodAsync("Input.dispatchDragEvent", args);
            }
            for (var i = 0; i < 30; i++) {
                if (await web.ExecuteScriptAsync("document.documentElement.dataset.fileDrop === 'ok'") == "true") return true;
                await Task.Delay(50);
            }
            return false;
        }
#endif

        async void Loaded(object sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            if (closing || args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            if (!args.IsSuccess) { Fail("工作台页面加载失败，请重新打开 Tandem。"); return; }
            try {
                var web = view.CoreWebView2;
                for (var i = 0; i < 40; i++) {
                    if (closing) return;
                    if (await web.ExecuteScriptAsync("Boolean(document.querySelector('#root > *'))") == "true") {
                        if (closing) return;
                        watchdog.Stop();
                        splash.Hide();
                        view.Focus();
                        try { await web.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.BrowsingHistory); }
                        catch { /* This profile is exclusively used by Tandem. */ }
#if SMOKE
                        if (await web.ExecuteScriptAsync("Boolean(document.querySelector('main'))") != "true") Environment.ExitCode = 9;
                        if (!view.AllowExternalDrop) Environment.ExitCode = 10;
                        if (File.ReadAllText(Path.Combine(install, "test-stage.txt")).Trim() == "read" &&
                            !await TestFileDrop(web)) Environment.ExitCode = 11;
                        Close();
#endif
                        return;
                    }
                    await Task.Delay(100);
                }
                Fail("页面尚未就绪，请检查程序文件是否完整。");
            } catch { if (!closing) Fail("工作台渲染失败，请重新打开 Tandem。"); }
        }

        void Fail(string reason)
        {
            if (closing || reporting) return;
            reporting = true;
            watchdog.Stop();
            Environment.ExitCode = 3;
#if !SMOKE
            MessageBox.Show(this, reason, "Tandem", MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
            Close();
        }

        void FinishClose()
        {
            if (closing || readyToClose) return;
            closeTimer.Stop();
            readyToClose = true;
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs args)
        {
            base.OnFormClosing(args);
            if (args.Cancel) return;
            if (stateEnabled && !readyToClose && !reporting && args.CloseReason == CloseReason.UserClosing) {
                if (flushing) { args.Cancel = true; return; }
                try {
                    if (CanMessage()) {
                        view.CoreWebView2.PostWebMessageAsString("close");
                        view.Enabled = false;
                        flushing = true;
                        args.Cancel = true;
                        closeTimer.Start();
                        return;
                    }
                } catch { /* A failed renderer must not prevent window shutdown. */ }
            }
            closing = true;
            watchdog.Stop();
            closeTimer.Stop();
#if !SMOKE
            try {
                var rect = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                string state = String.Format(CultureInfo.InvariantCulture, "{0},{1},{2},{3},{4}", rect.X, rect.Y, rect.Width, rect.Height, WindowState == FormWindowState.Maximized ? 1 : 0);
                Directory.CreateDirectory(appData);
                File.WriteAllText(Path.Combine(appData, "window-v7.txt"), state);
            } catch {}
#endif
            view.Dispose();
            if (server != null) {
                try { server.StandardInput.Close(); } catch {}
                try {
                    if (!server.WaitForExit(4000)) server.Kill();
                } catch {}
                server.Dispose();
            }
        }
    }
}
