using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace TanqueDoClaude
{
    public class MainForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        private WebView2 _web;
        private NotifyIcon _tray;
        private Process _node;
        private bool _saindo = false;
        private bool _fecharMinimiza = false;
        private string _appDir;

        public MainForm()
        {
            _appDir = AppDomain.CurrentDomain.BaseDirectory;
            Text = "Tanque do Claude";
            Width = 480;
            Height = 840;
            MinimumSize = new Size(340, 480);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(38, 38, 36);

            var icoPath = Path.Combine(_appDir, "monitor-app", "clawd.ico");
            if (File.Exists(icoPath)) Icon = new Icon(icoPath);

            _tray = new NotifyIcon();
            _tray.Text = "Tanque do Claude";
            if (Icon != null) _tray.Icon = Icon;
            _tray.Visible = true;
            _tray.Click += (s, e) =>
            {
                var me = e as MouseEventArgs;
                if (me == null || me.Button == MouseButtons.Left) AbrirJanela();
            };

            var menu = new ContextMenuStrip();
            menu.Items.Add("Abrir Tanque do Claude", null, (s, e) => AbrirJanela());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Sair", null, (s, e) => { _saindo = true; Close(); });
            _tray.ContextMenuStrip = menu;

            _web = new WebView2();
            _web.Dock = DockStyle.Fill;
            _web.DefaultBackgroundColor = Color.FromArgb(38, 38, 36);
            Controls.Add(_web);

            Load += async (s, e) => await InicializarAsync();
            FormClosing += (s, e) =>
            {
                if (!_saindo && _fecharMinimiza)
                {
                    e.Cancel = true;
                    Hide();
                }
            };
            FormClosed += (s, e) =>
            {
                try { _tray.Visible = false; _tray.Dispose(); } catch { }
                try { if (_node != null && !_node.HasExited) _node.Kill(); } catch { }
            };
        }

        private void AbrirJanela()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        private bool WindowsUsaTemaEscuro()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    var v = key != null ? key.GetValue("AppsUseLightTheme") : null;
                    if (v is int) return ((int)v) == 0;
                }
            }
            catch { }
            return true;
        }

        private void AplicarTemaBarra(string tema)
        {
            bool escuro = tema == "escuro" || (tema != "claro" && WindowsUsaTemaEscuro());
            int val = escuro ? 1 : 0;
            try { DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref val, Marshal.SizeOf(typeof(int))); } catch { }
            BackColor = escuro ? Color.FromArgb(38, 38, 36) : Color.FromArgb(250, 249, 245);
        }

        private void AplicarInicioWindows(bool ligar)
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (key == null) return;
                    if (ligar) key.SetValue("TanqueDoClaude", "\"" + Application.ExecutablePath + "\"");
                    else key.DeleteValue("TanqueDoClaude", false);
                }
            }
            catch { }
        }

        private void ProcessarConfigJson(string json)
        {
            var mTema = Regex.Match(json, "\"tema\"\\s*:\\s*\"([^\"]+)\"");
            if (mTema.Success) AplicarTemaBarra(mTema.Groups[1].Value);

            var mMin = Regex.Match(json, "\"fecharMinimiza\"\\s*:\\s*(true|false)");
            if (mMin.Success) _fecharMinimiza = mMin.Groups[1].Value == "true";

            var mWin = Regex.Match(json, "\"iniciarComWindows\"\\s*:\\s*(true|false)");
            if (mWin.Success && json.Contains("\"type\":\"config\""))
            {
                AplicarInicioWindows(mWin.Groups[1].Value == "true");
            }
        }

        private int IniciarServidorNode()
        {
            var serverJs = Path.Combine(_appDir, "monitor-app", "server.js");
            var psi = new ProcessStartInfo("node", "\"" + serverJs + "\"");
            psi.WorkingDirectory = _appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            _node = Process.Start(psi);

            for (int i = 0; i < 40; i++)
            {
                var line = _node.StandardOutput.ReadLine();
                if (line == null) break;
                if (line.StartsWith("PORT="))
                {
                    int p;
                    if (int.TryParse(line.Substring(5).Trim(), out p)) return p;
                }
            }
            throw new Exception("Nao foi possivel iniciar o servidor local do Tanque do Claude (verifique se o Node.js esta no PATH).");
        }

        private async System.Threading.Tasks.Task InicializarAsync()
        {
            AplicarTemaBarra("sistema");
            int port;
            try
            {
                port = IniciarServidorNode();
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message, "Tanque do Claude", MessageBoxButtons.OK, MessageBoxIcon.Error);
                _saindo = true;
                Close();
                return;
            }

            var userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TanqueDoClaude", "WebView2");
            Directory.CreateDirectory(userData);
            var env = await CoreWebView2Environment.CreateAsync(null, userData);
            await _web.EnsureCoreWebView2Async(env);

            _web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            _web.CoreWebView2.Settings.IsStatusBarEnabled = false;
            _web.CoreWebView2.DocumentTitleChanged += (s, e) =>
            {
                var t = _web.CoreWebView2.DocumentTitle;
                if (!string.IsNullOrWhiteSpace(t)) Text = t;
            };
            _web.CoreWebView2.WebMessageReceived += (s, e) =>
            {
                try { ProcessarConfigJson(e.WebMessageAsJson); } catch { }
            };

            _web.Source = new Uri("http://127.0.0.1:" + port + "/");
        }

        [STAThread]
        public static void Main()
        {
            bool createdNew;
            using (var mutex = new Mutex(true, "FokusStudios_TanqueDoClaude_SingleInstance", out createdNew))
            {
                if (!createdNew) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
            }
        }
    }
}
