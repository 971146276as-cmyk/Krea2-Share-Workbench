using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class DesktopProgram
{
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr FindWindow(string cls,string title);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr handle,int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);

    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] private static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] private static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] private static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    private static void ConfigureDpi()
    {
        try { if (GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2) return; } catch {}
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
        try { if (SetProcessDpiAwareness(2) == 0) return; } catch {}
        try { SetProcessDPIAware(); } catch {}
    }

    [STAThread]
    private static void Main(string[] args)
    {
        ConfigureDpi();
        if (args.Length < 2) { MessageBox.Show("请通过工作台启动脚本打开此桌面窗口。"); return; }
        Uri address;
        if (!Uri.TryCreate(args[0], UriKind.Absolute, out address) || !AllowedLocal(address)) { MessageBox.Show("仅打开本机工作台地址。"); return; }
        string profile = Path.GetFullPath(args[1]);
        string title = (args.Length > 2 && args[2] == "gallery" ? "夜幕 · 分享画廊" : "Krea2 创作工作台 · 分享版") + " [" + address.Port + "]";
        string name;
        using (var sha=SHA256.Create()) name=@"Local\Krea2Share-DPI2-"+BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(address.GetLeftPart(UriPartial.Authority)+"\0"+profile))).Replace("-","");
        bool first;
        using(var mutex = new Mutex(true,name,out first))
        {
            if(!first){var hwnd=FindWindow(null,title);if(hwnd!=IntPtr.Zero){ShowWindow(hwnd,9);SetForegroundWindow(hwnd);}return;}
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new StudioWindow(address,profile,title));
        }
    }

    internal static bool AllowedLocal(Uri u){return u.Scheme=="http" && (u.Host=="127.0.0.1"||u.Host=="localhost"||u.Host=="::1") && u.Port>=1024 && String.IsNullOrEmpty(u.UserInfo);}
}

internal sealed class StudioWindow : Form
{
    private readonly Uri initial;
    private readonly string profile;
    private readonly WebView2 view;
    private bool full;
    private FormWindowState previousState;
    private FormBorderStyle previousBorder;
    private readonly Label loading;
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    internal StudioWindow(Uri address,string profileDir,string title)
    {
        initial=address;profile=profileDir;Text=title;AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen;MinimumSize=new Size(760,500);
        Size=new Size(1536,960);WindowState=FormWindowState.Maximized;
        BackColor=Color.FromArgb(18,17,25);
        string file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","public","app.ico");
        if(File.Exists(file)) Icon=new Icon(file);
        view=new WebView2();view.Dock=DockStyle.Fill;view.DefaultBackgroundColor=BackColor;view.Visible=false;
        loading=new Label();loading.Dock=DockStyle.Fill;loading.Text="Krea2 · 正在打开本机工作台…";loading.TextAlign=ContentAlignment.MiddleCenter;loading.ForeColor=Color.FromArgb(205,180,255);loading.Font=new Font("Microsoft YaHei UI",18,FontStyle.Regular);
        Controls.Add(view);Controls.Add(loading);
        Shown+=async delegate {try{await InitializeView();}catch(Exception ex){loading.Text="工作台界面启动失败。请安装 Microsoft WebView2 Runtime，或使用本机浏览器打开："+initial.AbsoluteUri;MessageBox.Show(ex.Message,"Krea2 分享版",MessageBoxButtons.OK,MessageBoxIcon.Warning);}};
    }
    private async System.Threading.Tasks.Task InitializeView()
    {
        Directory.CreateDirectory(profile);
        var options=new CoreWebView2EnvironmentOptions("--disable-sync --disable-features=msEdgeSignIn");
        options.AllowSingleSignOnUsingOSPrimaryAccount=false;
        var env=await CoreWebView2Environment.CreateAsync(null,profile,options);
        await view.EnsureCoreWebView2Async(env);
        view.CoreWebView2.Settings.AreDefaultContextMenusEnabled=true;
        view.CoreWebView2.Settings.AreDevToolsEnabled=true;
        view.CoreWebView2.NavigationStarting+=delegate(object sender, CoreWebView2NavigationStartingEventArgs e){
            Uri u;
            if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out u)||!DesktopProgram.AllowedLocal(u)){e.Cancel=true;return;}
        };
        view.CoreWebView2.NewWindowRequested+=delegate(object sender,CoreWebView2NewWindowRequestedEventArgs e){
            e.Handled=true;Uri u;
            if(!e.IsUserInitiated||!Uri.TryCreate(e.Uri,UriKind.Absolute,out u))return;
            if(DesktopProgram.AllowedLocal(u)){
                try{Process.Start(new ProcessStartInfo(Application.ExecutablePath,Quote(u.AbsoluteUri)+" "+Quote(profile)+(u.Port==7880||u.Port==7883||u.Port==7884?" gallery":"")){UseShellExecute=false});}catch{}
            } else if(u.Scheme=="https"&&String.IsNullOrEmpty(u.UserInfo)){
                try{Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});}catch{}
            }
        };
        view.CoreWebView2.ContainsFullScreenElementChanged+=delegate{
            bool now=view.CoreWebView2.ContainsFullScreenElement;
            if(now&&!full){previousState=WindowState;previousBorder=FormBorderStyle;FormBorderStyle=FormBorderStyle.None;WindowState=FormWindowState.Maximized;full=true;}
            else if(!now&&full){FormBorderStyle=previousBorder;WindowState=previousState;full=false;}
        };
        view.CoreWebView2.NavigationCompleted += async delegate {
            try {
                string js=await view.CoreWebView2.ExecuteScriptAsync("JSON.stringify({dpr:window.devicePixelRatio, viewportWidth:window.innerWidth,viewportHeight:window.innerHeight})");
                string dpi=GetDpiForWindow(Handle).ToString();
                File.WriteAllText(Path.Combine(profile,"desktop-dpi.txt"), "dpi="+dpi+"\n"+js, Encoding.UTF8);
            } catch {}
        };
        loading.Visible=false;view.Visible=true;view.Source=initial;
    }
    private static string Quote(string value){return "\""+value.Replace("\"","")+"\"";}
}

