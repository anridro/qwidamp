// Окно Qwidamp для Windows: страница плеера (её отдаёт программа Qwidamp на 127.0.0.1) во встроенном движке
// Edge — WebView2. Окно своё, без рамки и серого заголовка: двигается за заголовок Winamp (CSS app-region: drag,
// это делает сама Windows: прилипание к краям, двойной щелчок — развернуть), размер — за края окна.
// Под миниатюрой окна на панели задач — кнопки ⏮ ⏯ ⏭.
//
// Запуск (это делает Qwidamp.exe): QwidampWindow.exe --url <адрес> --data <папка> [--geom x,y,w,h,max] [--frame 1]
// Нет WebView2 на компьютере — выходим с кодом 3, и Qwidamp откроет окно Edge, как раньше.
// В стандартный вывод пишем строки для Qwidamp: «geom x,y,w,h,max» — размер и положение окна.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Qwidamp
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            string url = null, data = null, geom = null;
            bool frame = false;
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--url") url = args[i + 1];
                else if (args[i] == "--data") data = args[i + 1];
                else if (args[i] == "--geom") geom = args[i + 1];
                else if (args[i] == "--frame") frame = args[i + 1] == "1";
            }
            if (url == null) return 2;
            try { CoreWebView2Environment.GetAvailableBrowserVersionString(); }
            catch (Exception e)
            {
                // WebView2 нет (или не загрузился) — Qwidamp откроет окно Edge; причину — в самодиагностику
                Console.WriteLine("error WebView2: " + e.GetType().Name + ": " + e.Message);
                Console.Out.Flush();
                return 3;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new HostForm(url, data, geom, frame));
            return 0;
        }
    }

    sealed class HostForm : Form
    {
        const int WM_NCHITTEST = 0x84, WM_COMMAND = 0x111, WM_GETMINMAXINFO = 0x24;
        const int HTCLIENT = 1, HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;
        const int BORDER = 5; // тонкая тёмная рамка: за неё меняется размер окна

        readonly string url, data;
        readonly WebView2 wv = new WebView2();
        bool frameless;
        readonly int taskbarCreatedMsg;
        ITaskbarList3 taskbar;
        bool thumbsAdded, playing;
        Icon icPrev, icPlay, icPause, icNext;
        readonly Timer geomTimer = new Timer { Interval = 700 };
        int tries;

        public HostForm(string url, string data, string geom, bool frame)
        {
            this.url = url;
            this.data = data;
            Text = "Qwidamp";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            BackColor = Color.FromArgb(0x1b, 0x1b, 0x2a);
            StartPosition = FormStartPosition.Manual;
            MinimumSize = new Size(320, 300);
            Bounds = new Rectangle(80, 40, 460, 1000);
            bool max = false;
            if (geom != null)
            {
                var g = geom.Split(',');
                if (g.Length == 5 && int.TryParse(g[0], out int x) && int.TryParse(g[1], out int y) && int.TryParse(g[2], out int w) && int.TryParse(g[3], out int h)
                    && w >= 250 && h >= 200 && x > -10000 && y > -10000)
                {
                    var r = new Rectangle(x, y, w, h);
                    foreach (var s in Screen.AllScreens) if (s.WorkingArea.IntersectsWith(r)) { Bounds = r; break; }
                    if (Bounds != r) Size = new Size(w, h);
                    max = g[4] == "1";
                }
            }
            SetFrame(frame);
            if (max) WindowState = FormWindowState.Maximized;

            wv.Dock = DockStyle.Fill;
            wv.DefaultBackgroundColor = Color.FromArgb(0x14, 0x14, 0x1c);
            Controls.Add(wv);
            taskbarCreatedMsg = RegisterWindowMessage("TaskbarButtonCreated");

            geomTimer.Tick += (s, e) => { geomTimer.Stop(); SaveGeom(); };
            Move += (s, e) => { geomTimer.Stop(); geomTimer.Start(); };
            Resize += (s, e) => { geomTimer.Stop(); geomTimer.Start(); };
            FormClosing += (s, e) => SaveGeom();
            Shown += async (s, e) => await InitWebView();
        }

        void SetFrame(bool on)
        {
            frameless = !on;
            FormBorderStyle = on ? FormBorderStyle.Sizable : FormBorderStyle.None;
            Padding = on ? Padding.Empty : new Padding(BORDER);
        }

        async Task InitWebView()
        {
            try
            {
                string extra = Environment.GetEnvironmentVariable("QWIDAMP_BROWSER_ARGS") ?? "";
                // окно невидимой проверки при сборке нам не подходит — убираем «--headless»
                extra = string.Join(" ", Array.FindAll(extra.Split(' '), a => a.Length > 0 && !a.StartsWith("--headless")));
                var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling "
                    + "--disable-renderer-backgrounding --disable-backgrounding-occluded-windows " + extra);
                var env = await CoreWebView2Environment.CreateAsync(null, data, opts);
                await wv.EnsureCoreWebView2Async(env);
                var st = wv.CoreWebView2.Settings;
                st.IsStatusBarEnabled = false;
                st.IsZoomControlEnabled = false;
                st.AreDefaultContextMenusEnabled = false;
                st.IsPinchZoomEnabled = false;
                st.IsGeneralAutofillEnabled = false;
                st.IsPasswordAutosaveEnabled = false;
                try { st.IsNonClientRegionSupportEnabled = true; } catch { } // CSS app-region: drag — перетаскивание окна за заголовок Winamp
                wv.CoreWebView2.DocumentTitleChanged += (s, e) => { Text = wv.CoreWebView2.DocumentTitle; };
                wv.CoreWebView2.WebMessageReceived += OnMessage;
                // ссылки на внешние сайты — в обычном браузере, а не в окне плеера
                wv.CoreWebView2.NewWindowRequested += (s, e) => { e.Handled = true; OpenExternal(e.Uri); };
                // страница не открылась (сервер программы ещё поднимается и т. п.) — пробуем снова
                wv.CoreWebView2.NavigationCompleted += async (s, e) =>
                {
                    if (!e.IsSuccess && tries < 10) { tries++; await Task.Delay(1500); wv.CoreWebView2.Navigate(url); }
                };
                wv.CoreWebView2.Navigate(url);
                var check = new Timer { Interval = 6000 };
                check.Tick += (s, e) =>
                {
                    var src = wv.Source == null ? "" : wv.Source.ToString();
                    if ((src == "" || src.StartsWith("about:")) && tries < 10) { tries++; wv.CoreWebView2.Navigate(url); }
                    else check.Stop();
                };
                check.Start();
            }
            catch (Exception ex)
            {
                Console.WriteLine("error " + ex.Message.Replace("\r", " ").Replace("\n", " "));
                Console.Out.Flush();
                Environment.Exit(4);
            }
        }

        static void OpenExternal(string u)
        {
            if (u != null && (u.StartsWith("http://") || u.StartsWith("https://")))
                try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u) { UseShellExecute = true }); } catch { }
        }

        // сообщения от страницы: max · min · frame:0|1 · state:PLAYING
        void OnMessage(object s, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string m;
            try { m = e.TryGetWebMessageAsString(); } catch { return; }
            if (m == null) return;
            if (m == "drag") NcDrag(2); // HTCAPTION — как будто взялись за заголовок окна
            else if (m.StartsWith("resize:")) NcDrag(m == "resize:rb" ? HTBOTTOMRIGHT : m == "resize:r" ? HTRIGHT : HTBOTTOM);
            else if (m == "max") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            else if (m == "min") WindowState = FormWindowState.Minimized;
            else if (m.StartsWith("frame:")) { var ws = WindowState; SetFrame(m == "frame:1"); WindowState = ws; }
            else if (m.StartsWith("state:")) { playing = m == "state:PLAYING"; UpdateThumbs(); }
        }

        void NcDrag(int ht)
        {
            ReleaseCapture();
            SendMessage(Handle, 0xA1, (IntPtr)ht, IntPtr.Zero); // WM_NCLBUTTONDOWN
        }

        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);

        void SaveGeom()
        {
            if (WindowState == FormWindowState.Minimized) return;
            var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            if (r.Width < 250 || r.Height < 200) return;
            Console.WriteLine("geom " + r.X + "," + r.Y + "," + r.Width + "," + r.Height + "," + (WindowState == FormWindowState.Maximized ? 1 : 0));
            Console.Out.Flush();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST && frameless && WindowState == FormWindowState.Normal)
            {
                base.WndProc(ref m);
                var p = PointToClient(new Point((short)(m.LParam.ToInt64() & 0xFFFF), (short)((m.LParam.ToInt64() >> 16) & 0xFFFF)));
                int g = BORDER + 3;
                bool l = p.X < g, r = p.X >= ClientSize.Width - g, t = p.Y < g, b = p.Y >= ClientSize.Height - g;
                if (t && l) m.Result = (IntPtr)HTTOPLEFT;
                else if (t && r) m.Result = (IntPtr)HTTOPRIGHT;
                else if (b && l) m.Result = (IntPtr)HTBOTTOMLEFT;
                else if (b && r) m.Result = (IntPtr)HTBOTTOMRIGHT;
                else if (l) m.Result = (IntPtr)HTLEFT;
                else if (r) m.Result = (IntPtr)HTRIGHT;
                else if (t) m.Result = (IntPtr)HTTOP;
                else if (b) m.Result = (IntPtr)HTBOTTOM;
                return;
            }
            if (m.Msg == WM_GETMINMAXINFO && frameless)
            {
                // развёрнутое окно без рамки — на рабочую область, а не поверх панели задач
                base.WndProc(ref m);
                var scr = Screen.FromHandle(Handle);
                var mmi = (MINMAXINFO)Marshal.PtrToStructure(m.LParam, typeof(MINMAXINFO));
                mmi.ptMaxPosition.x = scr.WorkingArea.Left - scr.Bounds.Left;
                mmi.ptMaxPosition.y = scr.WorkingArea.Top - scr.Bounds.Top;
                mmi.ptMaxSize.x = scr.WorkingArea.Width;
                mmi.ptMaxSize.y = scr.WorkingArea.Height;
                Marshal.StructureToPtr(mmi, m.LParam, true);
                return;
            }
            if (m.Msg == taskbarCreatedMsg && taskbarCreatedMsg != 0) { AddThumbs(); }
            if (m.Msg == WM_COMMAND && ((m.WParam.ToInt64() >> 16) & 0xFFFF) == 0x1800) // THBN_CLICKED
            {
                int id = (int)(m.WParam.ToInt64() & 0xFFFF);
                string cmd = id == 1 ? "prev" : id == 2 ? "toggle" : id == 3 ? "next" : null;
                if (cmd != null && wv.CoreWebView2 != null) wv.CoreWebView2.ExecuteScriptAsync("window.qwidamp && window.qwidamp.cmd('" + cmd + "')");
            }
            base.WndProc(ref m);
        }

        // ---- кнопки ⏮ ⏯ ⏭ под миниатюрой окна на панели задач
        void AddThumbs()
        {
            try
            {
                if (taskbar == null) { taskbar = (ITaskbarList3)new TaskbarList(); taskbar.HrInit(); }
                icPrev = Glyph("prev"); icPlay = Glyph("play"); icPause = Glyph("pause"); icNext = Glyph("next");
                var b = Buttons();
                if (!thumbsAdded) { taskbar.ThumbBarAddButtons(Handle, (uint)b.Length, b); thumbsAdded = true; }
                else taskbar.ThumbBarUpdateButtons(Handle, (uint)b.Length, b);
            }
            catch { }
        }

        void UpdateThumbs()
        {
            if (!thumbsAdded || taskbar == null) return;
            try { var b = Buttons(); taskbar.ThumbBarUpdateButtons(Handle, (uint)b.Length, b); } catch { }
        }

        THUMBBUTTON[] Buttons()
        {
            return new[] {
                Btn(1, icPrev, "Предыдущий трек"),
                Btn(2, playing ? icPause : icPlay, playing ? "Пауза" : "Играть"),
                Btn(3, icNext, "Следующий трек"),
            };
        }

        static THUMBBUTTON Btn(uint id, Icon ic, string tip)
        {
            return new THUMBBUTTON { dwMask = 0x2 | 0x4 | 0x8, iId = id, hIcon = ic.Handle, szTip = tip, dwFlags = 0 }; // ICON | TOOLTIP | FLAGS
        }

        static Icon Glyph(string kind)
        {
            using (var bmp = new Bitmap(32, 32))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    using (var br = new SolidBrush(Color.FromArgb(0x00, 0xff, 0x3c)))
                    {
                        switch (kind)
                        {
                            case "play": g.FillPolygon(br, new[] { new Point(10, 7), new Point(25, 16), new Point(10, 25) }); break;
                            case "pause": g.FillRectangle(br, 9, 7, 5, 18); g.FillRectangle(br, 18, 7, 5, 18); break;
                            case "next":
                                g.FillPolygon(br, new[] { new Point(6, 8), new Point(15, 16), new Point(6, 24) });
                                g.FillPolygon(br, new[] { new Point(14, 8), new Point(23, 16), new Point(14, 24) });
                                g.FillRectangle(br, 23, 8, 3, 16); break;
                            case "prev":
                                g.FillPolygon(br, new[] { new Point(26, 8), new Point(17, 16), new Point(26, 24) });
                                g.FillPolygon(br, new[] { new Point(18, 8), new Point(9, 16), new Point(18, 24) });
                                g.FillRectangle(br, 6, 8, 3, 16); break;
                        }
                    }
                }
                return Icon.FromHandle(bmp.GetHicon());
            }
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int RegisterWindowMessage(string s);

        [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
        [StructLayout(LayoutKind.Sequential)] struct MINMAXINFO { public POINT ptReserved, ptMaxSize, ptMaxPosition, ptMinTrackSize, ptMaxTrackSize; }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct THUMBBUTTON
        {
            public uint dwMask, iId, iBitmap;
            public IntPtr hIcon;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szTip;
            public uint dwFlags;
        }

        [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090"), ClassInterface(ClassInterfaceType.None)]
        class TaskbarList { }

        [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ITaskbarList3
        {
            // ITaskbarList
            void HrInit();
            void AddTab(IntPtr hwnd);
            void DeleteTab(IntPtr hwnd);
            void ActivateTab(IntPtr hwnd);
            void SetActiveAlt(IntPtr hwnd);
            // ITaskbarList2
            void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
            // ITaskbarList3
            void SetProgressValue(IntPtr hwnd, ulong done, ulong total);
            void SetProgressState(IntPtr hwnd, int flags);
            void RegisterTab(IntPtr tab, IntPtr mdi);
            void UnregisterTab(IntPtr tab);
            void SetTabOrder(IntPtr tab, IntPtr before);
            void SetTabActive(IntPtr tab, IntPtr mdi, uint reserved);
            void ThumbBarAddButtons(IntPtr hwnd, uint count, [MarshalAs(UnmanagedType.LPArray)] THUMBBUTTON[] buttons);
            void ThumbBarUpdateButtons(IntPtr hwnd, uint count, [MarshalAs(UnmanagedType.LPArray)] THUMBBUTTON[] buttons);
            void ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
            void SetOverlayIcon(IntPtr hwnd, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string desc);
            void SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string tip);
            void SetThumbnailClip(IntPtr hwnd, IntPtr rect);
        }
    }
}
