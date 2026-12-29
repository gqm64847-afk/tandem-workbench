using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Tandem Web")]
[assembly: AssemblyDescription("Tandem 网页版 · 本机服务")]
[assembly: AssemblyProduct("Tandem Web")]
[assembly: AssemblyVersion("0.8.2.0")]
[assembly: AssemblyFileVersion("0.8.2.0")]

namespace TandemDesktop
{
    internal sealed class WebTray : ApplicationContext
    {
        const string Name = "Tandem 网页版";
        readonly string home = AppDomain.CurrentDomain.BaseDirectory;
        readonly Control dispatcher = new Control();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly Process service = new Process();
        readonly System.Windows.Forms.Timer startup = new System.Windows.Forms.Timer();
        bool stopping;
        bool ready;
        bool folderOpen;
        string address;
        int port;

        [STAThread]
        static int Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate { Environment.ExitCode = 4; Application.Exit(); };
            try {
                string eventName;
#if SMOKE
                eventName = @"Local\Tandem.Web.Test." + new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory).Name;
#else
                using (var user = WindowsIdentity.GetCurrent())
                    eventName = @"Local\Tandem.Web.0.8.2." + user.User.Value;
#endif
                bool first;
                using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, eventName, out first)) {
                    if (!first) { wake.Set(); return 0; }
                    using (var app = new WebTray()) {
                        var wait = ThreadPool.RegisterWaitForSingleObject(wake, delegate {
                            app.Post(delegate { app.Write("open"); });
                        }, null, Timeout.Infinite, false);
                        try { Application.Run(app); }
                        finally { wait.Unregister(null); }
                    }
                }
                return Environment.ExitCode;
            } catch {
                ShowError("无法启动本机服务。请完整解压安装包，并保留 node.exe、dist 和 server 文件夹。");
                return 5;
            }
        }

        static void ShowError(string text)
        {
#if !SMOKE
            MessageBox.Show(text, Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
        }

        WebTray()
        {
            var handle = dispatcher.Handle;
            string project = Environment.GetEnvironmentVariable("TANDEM_ROOT");
            if (String.IsNullOrWhiteSpace(project) || !Directory.Exists(project))
                project = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var info = new ProcessStartInfo {
                FileName = Path.Combine(home, "node.exe"), Arguments = "server/start.mjs --web",
                WorkingDirectory = home, UseShellExecute = false,
                CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            if (!File.Exists(Path.Combine(home, "dist", "index.html"))) throw new FileNotFoundException();
            info.EnvironmentVariables["TANDEM_WEB_CHILD"] = "1";
            info.EnvironmentVariables["TANDEM_ROOT"] = project;
            info.EnvironmentVariables["TANDEM_PORT"] = "4190";
#if SMOKE
            info.EnvironmentVariables["TANDEM_PORT"] = "0";
#endif
            info.EnvironmentVariables["PATH"] = home + ";" + (info.EnvironmentVariables["PATH"] ?? "");
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            info.EnvironmentVariables.Remove("TANDEM_OPEN_MESSAGE");
            service.StartInfo = info;
            UploadLocation.Attach(service, home);
            service.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (e.Data != null) Post(delegate { Receive(e.Data); });
            };
            service.Exited += delegate { Post(Finished); };
            service.EnableRaisingEvents = true;
            service.Start();
            service.BeginErrorReadLine();
            service.BeginOutputReadLine();
            menu.Items.Add("打开 Tandem 网页版", null, delegate { Write("open"); });
            menu.Items.Add("复制一次性链接", null, delegate { Write("copy"); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出本机服务", null, delegate { RequestExit(); });
            tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tray.Text = Name + " · 正在启动";
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { Write("open"); };
#if !SMOKE
            tray.Visible = true;
#endif
            startup.Interval = 40000;
            startup.Tick += delegate {
                startup.Stop();
                if (ready) return;
                stopping = true;
                Environment.ExitCode = 3;
                ShowError("启动超时，请检查本机服务文件和端口。");
                ExitThread();
            };
            startup.Start();
        }

        void Post(Action action)
        {
            try { dispatcher.BeginInvoke(action); } catch (InvalidOperationException) {}
        }

        void Write(string message)
        {
            if (stopping) return;
            try {
                service.StandardInput.WriteLine(message);
                service.StandardInput.Flush();
            } catch (IOException) {}
            catch (InvalidOperationException) {}
        }

        void RequestExit()
        {
            if (folderOpen || stopping) return;
            Write("exit");
        }

        void Receive(string line)
        {
            if (stopping) return;
            if (line == "Busy") {
                if (MessageBox.Show("当前还有 Agent 或终端正在运行。退出将中断这些任务，确定要退出吗？", Name,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                    Write("force");
                return;
            }
            if (line == "Closing") {
                stopping = true;
                try { service.StandardInput.Close(); } catch {}
                return;
            }
            if (Regex.IsMatch(line, @"\AFolder [A-Za-z0-9_-]{43}\z")) {
                var id = line.Substring(7);
                string encoded = "-";
                folderOpen = true;
                try {
                    using (var parent = new Form {
                        Opacity = 0, TopMost = true, ShowInTaskbar = false,
                        StartPosition = FormStartPosition.CenterScreen,
                        FormBorderStyle = FormBorderStyle.None, Size = new Size(1, 1)
                    }) {
#if !SMOKE
                        parent.Show();
                        parent.Activate();
#endif
                        var path = FolderPicker.Open(parent);
                        encoded = Convert.ToBase64String(Encoding.UTF8.GetBytes(path));
                    }
                } catch {}
                finally { folderOpen = false; }
                Write("folder " + id + " " + encoded);
                return;
            }

            // Open only a loopback URL from our own child, with the exact
            // single-use fragment format and the same port on every launch.
            var match = Regex.Match(line, @"\A(Tandem|Copy) (http://127\.0\.0\.1:([0-9]{1,5})/#open=[A-Za-z0-9_-]{43})\z");
            if (!match.Success) return;
            int seen = Int32.Parse(match.Groups[3].Value);
            if (seen < 1 || seen > 65535 || (port != 0 && port != seen)) return;
            port = seen;
            address = "127.0.0.1:" + port;
            startup.Stop();
            ready = true;
            tray.Text = Name + " · " + address;
            string target = match.Groups[2].Value;
#if SMOKE
            // Isolated smoke builds hand the invitation to a local test browser.
            // This block is removed from every production executable.
            Console.WriteLine(target);
            Console.Out.Flush();
            if (File.Exists(Path.Combine(home, "smoke.stop"))) RequestExit();
#else
            if (match.Groups[1].Value == "Copy") {
                try {
                    Clipboard.SetDataObject(target, true, 5, 100);
                    tray.ShowBalloonTip(4000, Name, "已复制一次性链接，请在本机浏览器中打开。90 秒内有效。", ToolTipIcon.Info);
                } catch { ShowError("无法写入剪贴板，请稍后重试。"); }
                return;
            }
            try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
            catch { ShowError("无法打开默认浏览器。请右键单击托盘图标，复制一次性链接后在浏览器中打开。"); }
#endif
        }

        void Finished()
        {
            startup.Stop();
            if (!stopping || service.ExitCode != 0) {
                Environment.ExitCode = 2;
                ShowError("本机服务已停止，请重新打开 Tandem 网页版。");
            }
            ExitThread();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) {
                stopping = true;
                startup.Dispose();
                tray.Visible = false;
                tray.Dispose();
                menu.Dispose();
                try { service.StandardInput.Close(); } catch {}
                try { if (!service.WaitForExit(5000)) service.Kill(); } catch {}
                service.Dispose();
                dispatcher.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
