using System.Diagnostics;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DocCompareWin;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(args));
    }
}

internal static class JsonNodeHelpers
{
    public static string? GetStr(this JsonObject? obj, string key)
    {
        if (obj is null || !obj.TryGetPropertyValue(key, out var node) || node is null) return null;
        try { return node.GetValue<string>(); }
        catch { return node.ToString(); }
    }

    public static bool GetBool(this JsonObject? obj, string key, bool fallback = false)
    {
        if (obj is null || !obj.TryGetPropertyValue(key, out var node) || node is null) return fallback;
        try { return node.GetValue<bool>(); }
        catch
        {
            return bool.TryParse(node.ToString(), out var b) ? b : fallback;
        }
    }

    public static double GetNum(this JsonObject? obj, string key, double fallback = 0)
    {
        if (obj is null || !obj.TryGetPropertyValue(key, out var node) || node is null) return fallback;
        try { return node.GetValue<double>(); }
        catch
        {
            return double.TryParse(node.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var d)
                ? d
                : fallback;
        }
    }
}

internal sealed class ReleaseInfo
{
    public string TagName { get; init; } = "";
    public string Version { get; init; } = "";
    public string HtmlUrl { get; init; } = "";
    public string Notes { get; init; } = "";
    public string? PortableZipUrl { get; init; }
    public string? PortableZipName { get; init; }
    public string? SetupExeUrl { get; init; }
    public string? SetupExeName { get; init; }
    public string? Sha256Url { get; init; }
}

internal sealed class MainForm : Form
{
    private const string RepoSlug = "JINHUILYU/DocCompare";
    private const string ReleasesPageUrl = "https://github.com/JINHUILYU/DocCompare/releases";
    private const int MaxUnpinnedHistory = 40;

    private static readonly HttpClient Http = CreateHttpClient();

    private readonly string[] _startupArgs;
    private readonly string _appDataDir;
    private readonly string _snapshotsDir;
    private readonly string _historyFilePath;
    private readonly string _settingsFilePath;
    private readonly string _webViewDataDir;
    private readonly string _webRootDir;

    private readonly MenuStrip _menuStrip;
    private readonly ToolStripMenuItem _recentMenu;
    private readonly WebView2 _webView;
    private readonly System.Windows.Forms.Timer _fileWatchTimer;

    private readonly record struct FileSignature(long MtimeMs, long Size);

    private bool _isWebReady;
    private readonly List<string> _pendingOpenPaths = new();
    private List<JsonObject> _historyEntries = new();
    private ReleaseInfo? _cachedRelease;

    // External File Change Watcher State (Hybrid 1.2s Stat + Focus Check + 350ms Settle Guard)
    private string? _watchedLeftPath;
    private string? _watchedRightPath;
    private FileSignature? _watchedLeftBaseline;
    private FileSignature? _watchedRightBaseline;
    private readonly Dictionary<string, FileSignature> _lastLoadedSignatures = new(StringComparer.OrdinalIgnoreCase);
    private string? _lastNotifiedToken;
    private long _watchGeneration;
    private long _activeSettleId;
    private bool _isSettleInFlight;
    private FileSignature? _inFlightProbeLeft;
    private FileSignature? _inFlightProbeRight;
    private int _leftZeroSizeStreak;
    private int _rightZeroSizeStreak;
    private long _leftZeroLastCheckTickMs;
    private long _rightZeroLastCheckTickMs;
    private long _lastFocusProbeTickMs;

    public string CurrentVersion { get; }

    public MainForm(string[] args)
    {
        _startupArgs = args ?? Array.Empty<string>();
        var ver = Assembly.GetExecutingAssembly().GetName().Version;
        CurrentVersion = ver is not null ? $"{ver.Major}.{ver.Minor}.{ver.Build}" : "1.6.5";

        _appDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "DocCompare"
        );
        _snapshotsDir = Path.Combine(_appDataDir, "snapshots");
        _historyFilePath = Path.Combine(_appDataDir, "history.json");
        _settingsFilePath = Path.Combine(_appDataDir, "settings.json");
        _webViewDataDir = Path.Combine(_appDataDir, "WebView2Data");
        _webRootDir = Path.Combine(AppContext.BaseDirectory, "web");

        Directory.CreateDirectory(_appDataDir);
        Directory.CreateDirectory(_snapshotsDir);
        Directory.CreateDirectory(_webViewDataDir);

        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;

        Text = "DocCompare — 多格式文档与多行表格对比";
        var screen = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, ScalePx(1440), ScalePx(900));
        var minW = Math.Min(ScalePx(900), Math.Max(ScalePx(480), (int)(screen.Width * 0.9)));
        var minH = Math.Min(ScalePx(560), Math.Max(ScalePx(360), (int)(screen.Height * 0.85)));
        minW = Math.Min(minW, screen.Width);
        minH = Math.Min(minH, screen.Height);
        MinimumSize = new Size(minW, minH);
        StartPosition = FormStartPosition.CenterScreen;
        var maxInitialW = Math.Max(minW, Math.Min(screen.Width, ScalePx(1540)));
        var maxInitialH = Math.Max(minH, Math.Min(screen.Height, ScalePx(960)));
        Width = Math.Clamp(Math.Max(ScalePx(1120), (int)(screen.Width * 0.86)), minW, maxInitialW);
        Height = Math.Clamp(Math.Max(ScalePx(720), (int)(screen.Height * 0.86)), minH, maxInitialH);

        try
        {
            var exePath = Environment.ProcessPath;
            if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
            {
                var exeIcon = Icon.ExtractAssociatedIcon(exePath);
                if (exeIcon is not null) Icon = exeIcon;
            }
        }
        catch
        {
            // Ignore icon extraction errors
        }

        LoadHistoryFromDisk();

        _recentMenu = new ToolStripMenuItem("最近对比历史(&H)");
        _menuStrip = BuildMenuStrip();
        MainMenuStrip = _menuStrip;

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(244, 246, 249),
        };

        Controls.Add(_webView);
        Controls.Add(_menuStrip);

        RebuildRecentMenu();

        foreach (var arg in _startupArgs)
        {
            if (!string.IsNullOrWhiteSpace(arg) && !arg.StartsWith('-') && File.Exists(arg))
            {
                _pendingOpenPaths.Add(Path.GetFullPath(arg));
            }
        }

        AllowDrop = true;
        DragEnter += OnFormDragEnter;
        DragDrop += OnFormDragDrop;

        _fileWatchTimer = new System.Windows.Forms.Timer { Interval = 1200 };
        _fileWatchTimer.Tick += (_, _) => ProbeWatchedFiles();

        Activated += (_, _) =>
        {
            if (_watchedLeftPath is null && _watchedRightPath is null) return;
            var nowTick = Environment.TickCount64;
            if (nowTick - _lastFocusProbeTickMs < 120) return;
            _lastFocusProbeTickMs = nowTick;
            ProbeWatchedFiles();
        };

        FormClosed += (_, _) =>
        {
            _watchGeneration++;
            CancelPendingSettle();
            _fileWatchTimer.Stop();
            _fileWatchTimer.Dispose();
        };

        Load += async (_, _) => await InitializeWebViewAsync();
    }

    private int ScalePx(int logicalPx)
    {
        var dpi = DeviceDpi > 0 ? DeviceDpi : 96;
        return (int)Math.Round(logicalPx * (dpi / 96.0));
    }

    private static HttpClient CreateHttpClient()
    {
        var client = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        client.DefaultRequestHeaders.UserAgent.ParseAdd("DocCompare-Windows/1.6.5");
        return client;
    }

    private async Task InitializeWebViewAsync()
    {
        if (!Directory.Exists(_webRootDir) || !File.Exists(Path.Combine(_webRootDir, "index.html")))
        {
            MessageBox.Show(
                this,
                $"未找到内置界面资源目录：\n{_webRootDir}",
                "启动错误",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return;
        }

        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, _webViewDataDir);
            await _webView.EnsureCoreWebView2Async(env);
        }
        catch (Exception ex)
        {
            var fallbackIndex = Path.Combine(_webRootDir, "index.html");
            var res = MessageBox.Show(
                this,
                $"未检测到 Microsoft Edge WebView2 运行时（Windows 11 及新版 Windows 10 已内置）。\n详情：{ex.Message}\n\n点击“是”使用系统默认浏览器打开离线版 DocCompare，点击“否”前往微软官方下载 WebView2 运行时。",
                "缺少 WebView2 运行时",
                MessageBoxButtons.YesNoCancel,
                MessageBoxIcon.Warning
            );
            if (res == DialogResult.Yes && File.Exists(fallbackIndex))
            {
                OpenExternalUrl(new Uri(fallbackIndex).AbsoluteUri);
            }
            else if (res == DialogResult.No)
            {
                OpenExternalUrl("https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/");
            }
            Close();
            return;
        }

        var core = _webView.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;

        core.SetVirtualHostNameToFolderMapping(
            "app.doccompare.local",
            _webRootDir,
            CoreWebView2HostResourceAccessKind.Allow
        );

        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationCompleted += OnNavigationCompleted;
        core.Navigate("https://app.doccompare.local/index.html");

        // Non-blocking background GitHub Release update check
        _ = Task.Run(async () =>
        {
            await Task.Delay(2200);
            await CheckForUpdatesAsync(silent: true);
        });
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (!e.IsSuccess) return;
        _isWebReady = true;
        PushHistoryListToWeb();

        if (_cachedRelease is not null)
        {
            NotifyWebUpdateBadge(_cachedRelease.TagName);
        }

        if (_pendingOpenPaths.Count > 0)
        {
            var copy = _pendingOpenPaths.ToArray();
            _pendingOpenPaths.Clear();
            DeliverPathsToWeb(copy, forcedSide: null, preserveViewPosition: false);
        }
    }

    // =========================================================
    // Native Menu Bar Construction
    // =========================================================
    private MenuStrip BuildMenuStrip()
    {
        var strip = new MenuStrip { Padding = new Padding(ScalePx(4), ScalePx(2), 0, ScalePx(2)) };

        // 1. File Menu
        var fileMenu = new ToolStripMenuItem("文件(&F)");
        fileMenu.DropDownItems.Add(MakeItem("同时选择两个文件对比...", Keys.Control | Keys.O, (_, _) => PresentOpenDialog(true, null)));
        fileMenu.DropDownItems.Add(MakeItem("打开左侧基准文件...", Keys.Control | Keys.Alt | Keys.D1, (_, _) => PresentOpenDialog(false, "left")));
        fileMenu.DropDownItems.Add(MakeItem("打开右侧对比文件...", Keys.Control | Keys.Alt | Keys.D2, (_, _) => PresentOpenDialog(false, "right")));
        fileMenu.DropDownItems.Add(_recentMenu);
        fileMenu.DropDownItems.Add(MakeItem("查看全部对比历史...", Keys.Control | Keys.Shift | Keys.H, (_, _) => SendMenuCmd("showHistory")));
        fileMenu.DropDownItems.Add(MakeItem("重新从磁盘加载当前文件", Keys.Control | Keys.R, (_, _) => SendMenuCmd("reloadFiles")));
        fileMenu.DropDownItems.Add(new ToolStripSeparator());
        fileMenu.DropDownItems.Add(MakeItem("交换左右两侧文件", Keys.Control | Keys.Shift | Keys.S, (_, _) => SendMenuCmd("swap")));
        fileMenu.DropDownItems.Add(MakeItem("粘贴文本直接对比...", Keys.Control | Keys.Shift | Keys.V, (_, _) => SendMenuCmd("pasteModal")));
        fileMenu.DropDownItems.Add(new ToolStripSeparator());
        fileMenu.DropDownItems.Add(MakeItem("导出 HTML 对比报告...", Keys.Control | Keys.S, (_, _) => SendMenuCmd("exportReport")));
        fileMenu.DropDownItems.Add(new ToolStripSeparator());
        fileMenu.DropDownItems.Add(MakeItem("返回首页", Keys.Control | Keys.Shift | Keys.D0, (_, _) => SendMenuCmd("goHome")));
        fileMenu.DropDownItems.Add(MakeItem("退出", Keys.Alt | Keys.F4, (_, _) => Close()));

        // 2. View Menu
        var viewMenu = new ToolStripMenuItem("视图(&V)");
        viewMenu.DropDownItems.Add(MakeItem("左右并排视图", Keys.Control | Keys.D1, (_, _) => SendMenuCmd("layoutSplit")));
        viewMenu.DropDownItems.Add(MakeItem("内联融合视图", Keys.Control | Keys.D2, (_, _) => SendMenuCmd("layoutUnified")));
        viewMenu.DropDownItems.Add(new ToolStripSeparator());
        viewMenu.DropDownItems.Add(MakeItem("切换自动换行", Keys.Control | Keys.Alt | Keys.W, (_, _) => SendMenuCmd("toggleWrap")));
        viewMenu.DropDownItems.Add(MakeItem("切换只看差异", Keys.Control | Keys.Alt | Keys.D, (_, _) => SendMenuCmd("toggleOnlyDiff")));
        viewMenu.DropDownItems.Add(MakeItem("切换隐藏无差异列", Keys.Control | Keys.Alt | Keys.K, (_, _) => SendMenuCmd("toggleHideSameCols")));
        viewMenu.DropDownItems.Add(MakeItem("恢复所有隐藏列与默认列顺序", Keys.Control | Keys.Alt | Keys.R, (_, _) => SendMenuCmd("resetColumns")));
        viewMenu.DropDownItems.Add(MakeItem("切换全景缩略图小窗口", Keys.Control | Keys.Alt | Keys.M, (_, _) => SendMenuCmd("toggleMinimap")));
        viewMenu.DropDownItems.Add(new ToolStripSeparator());
        viewMenu.DropDownItems.Add(MakeItem("上一处差异 ([)", Keys.None, (_, _) => SendMenuCmd("prevDiff")));
        viewMenu.DropDownItems.Add(MakeItem("下一处差异 (])", Keys.None, (_, _) => SendMenuCmd("nextDiff")));
        viewMenu.DropDownItems.Add(new ToolStripSeparator());
        viewMenu.DropDownItems.Add(MakeItem("放大对比内容", Keys.Control | Keys.Oemplus, (_, _) => SendMenuCmd("zoomIn")));
        viewMenu.DropDownItems.Add(MakeItem("缩小对比内容", Keys.Control | Keys.OemMinus, (_, _) => SendMenuCmd("zoomOut")));
        viewMenu.DropDownItems.Add(MakeItem("实际大小 (100%)", Keys.Control | Keys.D0, (_, _) => SendMenuCmd("zoomReset")));
        viewMenu.DropDownItems.Add(MakeItem("一屏看全所有列 (适配页宽)", Keys.Control | Keys.Alt | Keys.D0, (_, _) => SendMenuCmd("zoomFitWidth")));
        viewMenu.DropDownItems.Add(new ToolStripSeparator());
        viewMenu.DropDownItems.Add(MakeItem("查找与定位内容...", Keys.Control | Keys.F, (_, _) => SendMenuCmd("focusSearch")));
        viewMenu.DropDownItems.Add(MakeItem("查找下一处", Keys.Control | Keys.G, (_, _) => SendMenuCmd("findNext")));
        viewMenu.DropDownItems.Add(MakeItem("查找上一处", Keys.Control | Keys.Shift | Keys.G, (_, _) => SendMenuCmd("findPrev")));
        viewMenu.DropDownItems.Add(MakeItem("切换搜索结果导航窗格", Keys.Control | Keys.Alt | Keys.F, (_, _) => SendMenuCmd("toggleSearchPane")));
        viewMenu.DropDownItems.Add(MakeItem("跳转到指定行...", Keys.Control | Keys.L, (_, _) => SendMenuCmd("gotoLine")));
        viewMenu.DropDownItems.Add(new ToolStripSeparator());
        viewMenu.DropDownItems.Add(MakeItem("切换浅色 / 深色主题", Keys.Control | Keys.Shift | Keys.L, (_, _) => SendMenuCmd("toggleTheme")));

        // 3. Help Menu
        var helpMenu = new ToolStripMenuItem("帮助(&H)");
        helpMenu.DropDownItems.Add(MakeItem("检查更新...", Keys.Control | Keys.U, async (_, _) => await CheckForUpdatesAsync(silent: false)));
        helpMenu.DropDownItems.Add(MakeItem("访问 GitHub 项目主页...", Keys.None, (_, _) => OpenExternalUrl("https://github.com/JINHUILYU/DocCompare")));
        helpMenu.DropDownItems.Add(new ToolStripSeparator());
        helpMenu.DropDownItems.Add(MakeItem("关于 DocCompare", Keys.None, (_, _) => ShowAboutDialog()));

        strip.Items.AddRange(new ToolStripItem[] { fileMenu, viewMenu, helpMenu });
        return strip;
    }

    private static ToolStripMenuItem MakeItem(string title, Keys shortcut, EventHandler onClick)
    {
        var item = new ToolStripMenuItem(title);
        if (shortcut != Keys.None)
        {
            item.ShortcutKeys = shortcut;
        }
        item.Click += onClick;
        return item;
    }

    private void ShowAboutDialog()
    {
        MessageBox.Show(
            this,
            $"DocCompare v{CurrentVersion} (Windows x64)\n\n多格式智能文档与多行表格对比软件\n支持 Excel (.xlsx/.csv/.tsv)、Word (.docx)、Markdown (.md)、JSON 及代码文本。\n支持多行自动换行、列宽缩放与一屏看全、全景变更缩略图、自由隐藏/移动列、对比历史记忆与 GitHub 自动更新。\n\n对比文档解析 100% 本地内存运行，数据不出本机。",
            "关于 DocCompare",
            MessageBoxButtons.OK,
            MessageBoxIcon.Information
        );
    }

    private void SendMenuCmd(string cmd)
    {
        if (!_isWebReady || _webView.CoreWebView2 is null) return;
        _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost && window.NativeHost.menuCommand('{cmd}');");
    }

    // =========================================================
    // WebView2 IPC Message Handling & Drag-Drop
    // =========================================================
    private void OnFormDragEnter(object? sender, DragEventArgs e)
    {
        if (e.Data?.GetDataPresent(DataFormats.FileDrop) == true)
        {
            e.Effect = DragDropEffects.Copy;
        }
    }

    private void OnFormDragDrop(object? sender, DragEventArgs e)
    {
        if (e.Data?.GetData(DataFormats.FileDrop) is string[] files && files.Length > 0)
        {
            var valid = files.Where(File.Exists).Take(2).ToArray();
            if (valid.Length > 0)
            {
                DeliverPathsToWeb(valid, forcedSide: null, preserveViewPosition: false);
            }
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonNode? root;
        try
        {
            root = JsonNode.Parse(e.WebMessageAsJson);
        }
        catch
        {
            return;
        }
        if (root is not JsonObject body) return;
        var action = body.GetStr("action");
        if (string.IsNullOrEmpty(action)) return;

        switch (action)
        {
            case "pickFile":
                var side = body.GetStr("side") ?? "left";
                PresentOpenDialog(multiple: false, targetSide: side);
                break;

            case "pickBothFiles":
                PresentOpenDialog(multiple: true, targetSide: null);
                break;

            case "saveReport":
                var fileName = body.GetStr("fileName") ?? "对比报告.html";
                var content = body.GetStr("content") ?? "";
                PresentSaveReportDialog(fileName, content);
                break;

            case "nativeDropFiles":
                HandleWebViewDroppedFiles(body, e.AdditionalObjects);
                break;

            case "requestHistoryList":
                PushHistoryListToWeb();
                break;

            case "saveHistoryEntry":
                if (body["meta"] is JsonObject metaObj)
                {
                    SaveHistoryEntry(metaObj, body["snapshot"] as JsonObject);
                }
                break;

            case "togglePinHistory":
                var pinId = body.GetStr("id");
                var pinned = body.GetBool("pinned", false);
                if (!string.IsNullOrEmpty(pinId)) TogglePinHistory(pinId, pinned);
                break;

            case "deleteHistoryEntry":
                var delId = body.GetStr("id");
                if (!string.IsNullOrEmpty(delId)) DeleteHistoryEntry(delId);
                break;

            case "clearHistory":
                var keepPinned = body.GetBool("keepPinned", true);
                ClearHistory(keepPinned);
                break;

            case "openHistoryEntry":
                var openId = body.GetStr("id");
                if (!string.IsNullOrEmpty(openId)) OpenHistoryById(openId);
                break;

            case "watchPaths":
                UpdateWatchedPaths(body.GetStr("leftPath"), body.GetStr("rightPath"));
                break;

            case "reloadPaths":
                HandleReloadPaths(body.GetStr("leftPath"), body.GetStr("rightPath"));
                break;

            case "showUpdatePrompt":
                if (_cachedRelease is not null && IsNewerVersion(_cachedRelease.Version, CurrentVersion))
                {
                    PresentUpdateAvailableDialog(_cachedRelease);
                }
                else
                {
                    _ = CheckForUpdatesAsync(silent: false);
                }
                break;
        }
    }

    private void HandleWebViewDroppedFiles(JsonObject body, IReadOnlyList<object>? additionalObjects)
    {
        if (additionalObjects is null || additionalObjects.Count == 0) return;
        var paths = new List<string>();
        foreach (var obj in additionalObjects)
        {
            if (obj is CoreWebView2File wvFile && !string.IsNullOrEmpty(wvFile.Path) && File.Exists(wvFile.Path))
            {
                paths.Add(wvFile.Path);
            }
        }
        if (paths.Count == 0) return;

        var forcedSide = body.GetStr("side");
        var clientX = body.GetNum("clientX", 0);
        var clientY = body.GetNum("clientY", 0);

        if (paths.Count >= 2)
        {
            DeliverPathsToWeb(paths.Take(2).ToArray(), forcedSide: null, preserveViewPosition: false);
        }
        else if (!string.IsNullOrEmpty(forcedSide))
        {
            DeliverPathsToWeb(new[] { paths[0] }, forcedSide: forcedSide, preserveViewPosition: false);
        }
        else
        {
            var itemJson = EncodeFileItemJson(paths[0]);
            if (itemJson is not null && _isWebReady && _webView.CoreWebView2 is not null)
            {
                _ = _webView.CoreWebView2.ExecuteScriptAsync(
                    $"window.NativeHost.handleNativeDrop({clientX.ToString(System.Globalization.CultureInfo.InvariantCulture)}, {clientY.ToString(System.Globalization.CultureInfo.InvariantCulture)}, [{itemJson}]);"
                );
            }
        }
    }

    // =========================================================
    // File Dialogs & Serialization
    // =========================================================
    private void PresentOpenDialog(bool multiple, string? targetSide)
    {
        using var dlg = new OpenFileDialog
        {
            Title = multiple
                ? "选择要对比的文件（可按住 Ctrl 同时选中两个文件）"
                : (targetSide == "left" ? "选择左侧基准（旧版）文件" : "选择右侧对比（新版）文件"),
            Multiselect = multiple,
            Filter = "所有支持的文档|*.xlsx;*.xlsm;*.csv;*.tsv;*.docx;*.md;*.markdown;*.txt;*.json;*.xml;*.yaml;*.yml;*.c;*.h;*.cpp;*.py;*.js;*.ts;*.java;*.html;*.css;*.sql;*.log|Excel 与表格 (*.xlsx;*.csv;*.tsv)|*.xlsx;*.xlsm;*.csv;*.tsv|Word 文档 (*.docx)|*.docx|Markdown (*.md)|*.md;*.markdown|所有文件 (*.*)|*.*",
        };

        if (dlg.ShowDialog(this) == DialogResult.OK && dlg.FileNames.Length > 0)
        {
            DeliverPathsToWeb(dlg.FileNames, forcedSide: multiple ? null : targetSide, preserveViewPosition: false);
        }
    }

    private void PresentSaveReportDialog(string defaultName, string htmlContent)
    {
        using var dlg = new SaveFileDialog
        {
            Title = "导出独立离线 HTML 对比报告",
            FileName = SanitizeFileName(defaultName),
            Filter = "HTML 网页报告 (*.html)|*.html|所有文件 (*.*)|*.*",
            DefaultExt = "html",
            AddExtension = true,
        };

        if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.FileName))
        {
            try
            {
                File.WriteAllText(dlg.FileName, htmlContent, new UTF8Encoding(false));
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, $"保存对比报告失败：\n{ex.Message}", "保存失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
    }

    private static string SanitizeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var sb = new StringBuilder(name.Length);
        foreach (var ch in name)
        {
            sb.Append(Array.IndexOf(invalid, ch) >= 0 ? '_' : ch);
        }
        return sb.ToString();
    }

    private static byte[] ReadAllBytesShared(string fullPath)
    {
        using var fs = new FileStream(
            fullPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete
        );
        var initialCapacity = fs.CanSeek && fs.Length > 0 && fs.Length <= int.MaxValue
            ? (int)fs.Length
            : 0;
        using var ms = new MemoryStream(initialCapacity);
        fs.CopyTo(ms);
        return ms.ToArray();
    }

    private string? EncodeFileItemJson(string fullPath)
    {
        try
        {
            var normalizedPath = NormalizeWatchPath(fullPath) ?? fullPath;
            var bytes = ReadAllBytesShared(normalizedPath);
            RecordLoadedFileBaseline(normalizedPath, bytes.LongLength);
            var payload = new Dictionary<string, string>
            {
                ["fileName"] = Path.GetFileName(normalizedPath),
                ["filePath"] = normalizedPath,
                ["base64"] = Convert.ToBase64String(bytes),
            };
            return JsonSerializer.Serialize(payload);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"无法读取文件：{fullPath}\n{ex.Message}", "读取失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return null;
        }
    }

    private void DeliverPathsToWeb(string[] paths, string? forcedSide, bool preserveViewPosition)
    {
        if (!_isWebReady || _webView.CoreWebView2 is null || paths.Length == 0) return;

        var preserveFlag = preserveViewPosition ? "true" : "false";
        if (paths.Length >= 2)
        {
            var jsonA = EncodeFileItemJson(paths[0]);
            var jsonB = EncodeFileItemJson(paths[1]);
            if (jsonA is null || jsonB is null) return;
            _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.loadNativePair({jsonA}, {jsonB}, {preserveFlag});");
        }
        else
        {
            var jsonItem = EncodeFileItemJson(paths[0]);
            if (jsonItem is null) return;
            if (!string.IsNullOrEmpty(forcedSide))
            {
                _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.loadNativeItem('{forcedSide}', {jsonItem}, {preserveFlag});");
            }
            else
            {
                _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.handleNativeDrop(0, 0, [{jsonItem}]);");
            }
        }
    }

    // =========================================================
    // External File Change Detection & Reload Bridge
    // =========================================================
    private static string? NormalizeWatchPath(string? rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return null;
        var trimmed = rawPath.Trim();
        try
        {
            return Path.GetFullPath(trimmed);
        }
        catch
        {
            return trimmed;
        }
    }

    private static bool PathsMatch(string? a, string? b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
        return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    private static FileSignature? StatFileSignature(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return null;
        try
        {
            var fi = new FileInfo(path);
            fi.Refresh();
            if (!fi.Exists) return null;
            var mtimeMs = new DateTimeOffset(fi.LastWriteTimeUtc).ToUnixTimeMilliseconds();
            var size = fi.Length;
            return new FileSignature(mtimeMs, size);
        }
        catch
        {
            return null;
        }
    }

    private void RecordLoadedFileBaseline(string normalizedPath, long fallbackByteCount)
    {
        var sig = StatFileSignature(normalizedPath)
            ?? new FileSignature(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), fallbackByteCount);
        _lastLoadedSignatures[normalizedPath] = sig;

        if (PathsMatch(_watchedLeftPath, normalizedPath))
        {
            _watchedLeftBaseline = sig;
            _leftZeroSizeStreak = sig.Size == 0 ? 1 : 0;
            _leftZeroLastCheckTickMs = 0;
        }
        if (PathsMatch(_watchedRightPath, normalizedPath))
        {
            _watchedRightBaseline = sig;
            _rightZeroSizeStreak = sig.Size == 0 ? 1 : 0;
            _rightZeroLastCheckTickMs = 0;
        }

        CancelPendingSettle();
        _watchGeneration++;
        _lastNotifiedToken = null;
    }

    private void UpdateWatchedPaths(string? rawLeft, string? rawRight)
    {
        var newLeft = NormalizeWatchPath(rawLeft);
        var newRight = NormalizeWatchPath(rawRight);

        var oldLeft = _watchedLeftPath;
        var oldRight = _watchedRightPath;
        var oldLeftBase = _watchedLeftBaseline;
        var oldRightBase = _watchedRightBaseline;

        FileSignature? ResolveBaseline(
            string? newPath,
            string? sameSideOldPath,
            FileSignature? sameSideOldBase,
            string? oppositeOldPath,
            FileSignature? oppositeOldBase)
        {
            if (string.IsNullOrEmpty(newPath)) return null;
            if (PathsMatch(newPath, sameSideOldPath) && sameSideOldBase is not null)
            {
                return sameSideOldBase;
            }
            if (PathsMatch(newPath, oppositeOldPath) && oppositeOldBase is not null)
            {
                return oppositeOldBase;
            }
            if (_lastLoadedSignatures.TryGetValue(newPath, out var loadedSig))
            {
                return loadedSig;
            }
            return StatFileSignature(newPath);
        }

        var nextLeftBase = ResolveBaseline(newLeft, oldLeft, oldLeftBase, oldRight, oldRightBase);
        var nextRightBase = ResolveBaseline(newRight, oldRight, oldRightBase, oldLeft, oldLeftBase);

        var pathsChanged = !PathsMatch(newLeft, oldLeft)
            || (newLeft is null != oldLeft is null)
            || !PathsMatch(newRight, oldRight)
            || (newRight is null != oldRight is null);

        _watchedLeftPath = newLeft;
        _watchedRightPath = newRight;
        _watchedLeftBaseline = nextLeftBase;
        _watchedRightBaseline = nextRightBase;

        if (pathsChanged)
        {
            _leftZeroSizeStreak = nextLeftBase?.Size == 0 ? 1 : 0;
            _rightZeroSizeStreak = nextRightBase?.Size == 0 ? 1 : 0;
            _leftZeroLastCheckTickMs = 0;
            _rightZeroLastCheckTickMs = 0;
            CancelPendingSettle();
            _watchGeneration++;
            _lastNotifiedToken = null;
        }

        SyncFileWatchTimerState();
    }

    private void HandleReloadPaths(string? rawLeft, string? rawRight)
    {
        if (!_isWebReady || _webView.CoreWebView2 is null) return;

        var lp = NormalizeWatchPath(rawLeft);
        var rp = NormalizeWatchPath(rawRight);
        var hasLeft = !string.IsNullOrEmpty(lp) && File.Exists(lp);
        var hasRight = !string.IsNullOrEmpty(rp) && File.Exists(rp);

        if (hasLeft && hasRight)
        {
            var jsonA = EncodeFileItemJson(lp!);
            var jsonB = EncodeFileItemJson(rp!);
            if (jsonA is null || jsonB is null) return;
            _watchedLeftPath = lp;
            _watchedRightPath = rp;
            if (_lastLoadedSignatures.TryGetValue(lp!, out var sigA)) _watchedLeftBaseline = sigA;
            if (_lastLoadedSignatures.TryGetValue(rp!, out var sigB)) _watchedRightBaseline = sigB;
            _lastNotifiedToken = null;
            SyncFileWatchTimerState();
            _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.loadNativePair({jsonA}, {jsonB}, true);");
        }
        else if (hasLeft)
        {
            var jsonA = EncodeFileItemJson(lp!);
            if (jsonA is null) return;
            _watchedLeftPath = lp;
            if (_lastLoadedSignatures.TryGetValue(lp!, out var sigA)) _watchedLeftBaseline = sigA;
            _lastNotifiedToken = null;
            SyncFileWatchTimerState();
            _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.loadNativeItem('left', {jsonA}, true);");
        }
        else if (hasRight)
        {
            var jsonB = EncodeFileItemJson(rp!);
            if (jsonB is null) return;
            _watchedRightPath = rp;
            if (_lastLoadedSignatures.TryGetValue(rp!, out var sigB)) _watchedRightBaseline = sigB;
            _lastNotifiedToken = null;
            SyncFileWatchTimerState();
            _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.loadNativeItem('right', {jsonB}, true);");
        }
        else if (!string.IsNullOrEmpty(lp) || !string.IsNullOrEmpty(rp))
        {
            MessageBox.Show(this, "无法刷新文件：原路径文件不存在或已被移动。", "刷新提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void SyncFileWatchTimerState()
    {
        var shouldWatch = _watchedLeftPath is not null || _watchedRightPath is not null;
        if (shouldWatch)
        {
            if (!_fileWatchTimer.Enabled)
            {
                _fileWatchTimer.Start();
            }
        }
        else
        {
            if (_fileWatchTimer.Enabled)
            {
                _fileWatchTimer.Stop();
            }
            CancelPendingSettle();
        }
    }

    private void CancelPendingSettle()
    {
        _activeSettleId++;
        _isSettleInFlight = false;
        _inFlightProbeLeft = null;
        _inFlightProbeRight = null;
    }

    private static (FileSignature? EffectiveSig, bool Changed) ProbeSide(
        string? path,
        FileSignature? baseline,
        ref int zeroStreak,
        ref long zeroLastCheckTickMs,
        long nowTickMs)
    {
        if (string.IsNullOrEmpty(path))
        {
            zeroStreak = 0;
            zeroLastCheckTickMs = 0;
            return (null, false);
        }

        var sigOpt = StatFileSignature(path);
        if (sigOpt is not FileSignature sig)
        {
            // Ignore transient missing state during atomic delete + rename save
            return (null, false);
        }

        if (sig.Size == 0 && sig != baseline)
        {
            if (zeroStreak == 0)
            {
                zeroStreak = 1;
                zeroLastCheckTickMs = nowTickMs;
                return (null, false);
            }
            if (nowTickMs - zeroLastCheckTickMs >= 500)
            {
                zeroStreak++;
                zeroLastCheckTickMs = nowTickMs;
            }
            if (zeroStreak < 2)
            {
                return (null, false);
            }
            return (sig, true);
        }

        zeroStreak = sig.Size == 0 ? 1 : 0;
        zeroLastCheckTickMs = 0;
        return (sig, sig != baseline);
    }

    private static string BuildRevisionToken(
        string? leftPath,
        FileSignature? leftSig,
        string? rightPath,
        FileSignature? rightSig)
    {
        var lPart = !string.IsNullOrEmpty(leftPath) && leftSig is FileSignature ls
            ? $"{ls.MtimeMs}:{ls.Size}"
            : "none";
        var rPart = !string.IsNullOrEmpty(rightPath) && rightSig is FileSignature rs
            ? $"{rs.MtimeMs}:{rs.Size}"
            : "none";
        return $"L:{lPart}|R:{rPart}";
    }

    private static string FormatMtimeText(long mtimeMs)
    {
        try
        {
            return DateTimeOffset
                .FromUnixTimeMilliseconds(mtimeMs)
                .LocalDateTime
                .ToString("HH:mm:ss", System.Globalization.CultureInfo.InvariantCulture);
        }
        catch
        {
            return "";
        }
    }

    private void ProbeWatchedFiles()
    {
        if (!_isWebReady || _webView.CoreWebView2 is null) return;
        if (_watchedLeftPath is null && _watchedRightPath is null) return;

        var nowTickMs = Environment.TickCount64;
        var leftRes = ProbeSide(
            _watchedLeftPath,
            _watchedLeftBaseline,
            ref _leftZeroSizeStreak,
            ref _leftZeroLastCheckTickMs,
            nowTickMs
        );
        var rightRes = ProbeSide(
            _watchedRightPath,
            _watchedRightBaseline,
            ref _rightZeroSizeStreak,
            ref _rightZeroLastCheckTickMs,
            nowTickMs
        );

        if (!leftRes.Changed && !rightRes.Changed)
        {
            CancelPendingSettle();
            var leftAtBase = _watchedLeftPath is null
                || (leftRes.EffectiveSig is not null && leftRes.EffectiveSig == _watchedLeftBaseline);
            var rightAtBase = _watchedRightPath is null
                || (rightRes.EffectiveSig is not null && rightRes.EffectiveSig == _watchedRightBaseline);
            if (leftAtBase && rightAtBase)
            {
                _lastNotifiedToken = null;
            }
            return;
        }

        var candidateToken = BuildRevisionToken(
            _watchedLeftPath,
            leftRes.EffectiveSig,
            _watchedRightPath,
            rightRes.EffectiveSig
        );
        if (candidateToken == _lastNotifiedToken)
        {
            return;
        }

        if (_isSettleInFlight
            && _inFlightProbeLeft == leftRes.EffectiveSig
            && _inFlightProbeRight == rightRes.EffectiveSig)
        {
            return;
        }

        ScheduleSettleVerification(leftRes.EffectiveSig, rightRes.EffectiveSig);
    }

    private void ScheduleSettleVerification(FileSignature? probeLeftSig, FileSignature? probeRightSig)
    {
        CancelPendingSettle();
        var capturedGen = _watchGeneration;
        var settleId = ++_activeSettleId;
        _isSettleInFlight = true;
        _inFlightProbeLeft = probeLeftSig;
        _inFlightProbeRight = probeRightSig;

        _ = RunSettleDelayAsync(capturedGen, settleId, probeLeftSig, probeRightSig);
    }

    private async Task RunSettleDelayAsync(
        long capturedGen,
        long settleId,
        FileSignature? probeLeftSig,
        FileSignature? probeRightSig)
    {
        await Task.Delay(350).ConfigureAwait(false);
        SafeInvoke(() => CompleteSettleVerification(capturedGen, settleId, probeLeftSig, probeRightSig));
    }

    private void CompleteSettleVerification(
        long capturedGen,
        long settleId,
        FileSignature? probeLeftSig,
        FileSignature? probeRightSig)
    {
        if (capturedGen != _watchGeneration || settleId != _activeSettleId) return;
        _isSettleInFlight = false;

        if (!_isWebReady || _webView.CoreWebView2 is null) return;
        if (_watchedLeftPath is null && _watchedRightPath is null) return;

        FileSignature? settledLeft = null;
        if (!string.IsNullOrEmpty(_watchedLeftPath))
        {
            var sig = StatFileSignature(_watchedLeftPath);
            if (sig is FileSignature sl && !(sl.Size == 0 && sl != _watchedLeftBaseline && _leftZeroSizeStreak < 2))
            {
                settledLeft = sl;
            }
        }

        FileSignature? settledRight = null;
        if (!string.IsNullOrEmpty(_watchedRightPath))
        {
            var sig = StatFileSignature(_watchedRightPath);
            if (sig is FileSignature sr && !(sr.Size == 0 && sr != _watchedRightBaseline && _rightZeroSizeStreak < 2))
            {
                settledRight = sr;
            }
        }

        if (settledLeft != probeLeftSig || settledRight != probeRightSig)
        {
            var leftStillChanged = _watchedLeftPath is not null
                && settledLeft is not null
                && settledLeft != _watchedLeftBaseline;
            var rightStillChanged = _watchedRightPath is not null
                && settledRight is not null
                && settledRight != _watchedRightBaseline;
            if (leftStillChanged || rightStillChanged)
            {
                ScheduleSettleVerification(settledLeft, settledRight);
            }
            return;
        }

        var leftChanged = _watchedLeftPath is not null
            && settledLeft is not null
            && settledLeft != _watchedLeftBaseline;
        var rightChanged = _watchedRightPath is not null
            && settledRight is not null
            && settledRight != _watchedRightBaseline;
        if (!leftChanged && !rightChanged) return;

        var revisionToken = BuildRevisionToken(_watchedLeftPath, settledLeft, _watchedRightPath, settledRight);
        if (revisionToken == _lastNotifiedToken) return;
        _lastNotifiedToken = revisionToken;

        var payload = new JsonObject
        {
            ["leftChanged"] = leftChanged,
            ["rightChanged"] = rightChanged,
            ["leftName"] = !string.IsNullOrEmpty(_watchedLeftPath) ? Path.GetFileName(_watchedLeftPath) : "",
            ["rightName"] = !string.IsNullOrEmpty(_watchedRightPath) ? Path.GetFileName(_watchedRightPath) : "",
            ["leftMtimeText"] = settledLeft is FileSignature fsl ? FormatMtimeText(fsl.MtimeMs) : "",
            ["rightMtimeText"] = settledRight is FileSignature fsr ? FormatMtimeText(fsr.MtimeMs) : "",
            ["revisionToken"] = revisionToken,
        };
        var jsonStr = payload.ToJsonString();
        _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost && window.NativeHost.notifyFilesChanged({jsonStr});");
    }

    // =========================================================
    // Persistent Comparison History Management
    // =========================================================
    private string GetSnapshotPath(string id)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(id));
        var hex = Convert.ToHexString(hash).ToLowerInvariant();
        return Path.Combine(_snapshotsDir, $"{hex}.json");
    }

    private static List<JsonObject> SortHistory(IEnumerable<JsonObject> list)
    {
        return list
            .OrderByDescending(x => x.GetBool("pinned", false))
            .ThenByDescending(x => x.GetNum("updatedAt", 0))
            .ToList();
    }

    private void LoadHistoryFromDisk()
    {
        try
        {
            if (!File.Exists(_historyFilePath))
            {
                _historyEntries = new List<JsonObject>();
                return;
            }
            var node = JsonNode.Parse(File.ReadAllText(_historyFilePath, Encoding.UTF8));
            if (node is JsonArray arr)
            {
                var list = new List<JsonObject>();
                foreach (var item in arr)
                {
                    if (item is JsonObject obj)
                    {
                        list.Add(JsonNode.Parse(obj.ToJsonString())!.AsObject());
                    }
                }
                _historyEntries = SortHistory(list);
            }
        }
        catch
        {
            _historyEntries = new List<JsonObject>();
        }
    }

    private void PersistHistoryToDisk()
    {
        _historyEntries = SortHistory(_historyEntries);
        var unpinned = 0;
        var kept = new List<JsonObject>();
        var removedIds = new List<string>();

        foreach (var entry in _historyEntries)
        {
            var pinned = entry.GetBool("pinned", false);
            if (pinned)
            {
                kept.Add(entry);
            }
            else
            {
                unpinned++;
                if (unpinned <= MaxUnpinnedHistory)
                {
                    kept.Add(entry);
                }
                else if (entry.GetStr("id") is string oldId)
                {
                    removedIds.Add(oldId);
                }
            }
        }

        _historyEntries = kept;
        foreach (var id in removedIds)
        {
            TryDeleteFile(GetSnapshotPath(id));
        }

        try
        {
            var arr = new JsonArray();
            foreach (var entry in _historyEntries)
            {
                arr.Add(JsonNode.Parse(entry.ToJsonString()));
            }
            File.WriteAllText(
                _historyFilePath,
                arr.ToJsonString(new JsonSerializerOptions { WriteIndented = true }),
                new UTF8Encoding(false)
            );
        }
        catch
        {
            // Ignore write failures
        }

        RebuildRecentMenu();
    }

    private void PushHistoryListToWeb()
    {
        if (!_isWebReady || _webView.CoreWebView2 is null) return;
        var arr = new JsonArray();
        foreach (var entry in _historyEntries)
        {
            arr.Add(JsonNode.Parse(entry.ToJsonString()));
        }
        var json = arr.ToJsonString();
        _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost && window.NativeHost.receiveHistoryList({json});");
    }

    private void SaveHistoryEntry(JsonObject meta, JsonObject? snapshot)
    {
        var id = meta.GetStr("id");
        if (string.IsNullOrEmpty(id)) return;

        var clonedMeta = JsonNode.Parse(meta.ToJsonString())!.AsObject();
        var idx = _historyEntries.FindIndex(x => x.GetStr("id") == id);
        if (idx >= 0) _historyEntries[idx] = clonedMeta;
        else _historyEntries.Insert(0, clonedMeta);

        if (snapshot is not null)
        {
            try
            {
                File.WriteAllText(GetSnapshotPath(id), snapshot.ToJsonString(), new UTF8Encoding(false));
            }
            catch
            {
                // Ignore snapshot write failures
            }
        }

        PersistHistoryToDisk();
        PushHistoryListToWeb();
    }

    private void TogglePinHistory(string id, bool pinned)
    {
        var target = _historyEntries.FirstOrDefault(x => x.GetStr("id") == id);
        if (target is null) return;
        target["pinned"] = pinned;
        PersistHistoryToDisk();
        PushHistoryListToWeb();
    }

    private void DeleteHistoryEntry(string id)
    {
        _historyEntries.RemoveAll(x => x.GetStr("id") == id);
        TryDeleteFile(GetSnapshotPath(id));
        PersistHistoryToDisk();
        PushHistoryListToWeb();
    }

    private void ClearHistory(bool keepPinned)
    {
        foreach (var entry in _historyEntries)
        {
            var isPinned = entry.GetBool("pinned", false);
            if (keepPinned && isPinned) continue;
            if (entry.GetStr("id") is string id)
            {
                TryDeleteFile(GetSnapshotPath(id));
            }
        }
        _historyEntries = keepPinned
            ? _historyEntries.Where(x => x.GetBool("pinned", false)).ToList()
            : new List<JsonObject>();
        PersistHistoryToDisk();
        PushHistoryListToWeb();
    }

    private void OpenHistoryById(string id)
    {
        var entry = _historyEntries.FirstOrDefault(x => x.GetStr("id") == id);
        var leftPath = entry.GetStr("leftPath");
        var rightPath = entry.GetStr("rightPath");

        if (!string.IsNullOrEmpty(leftPath) && !string.IsNullOrEmpty(rightPath) &&
            File.Exists(leftPath) && File.Exists(rightPath))
        {
            DeliverPathsToWeb(new[] { leftPath, rightPath }, forcedSide: null, preserveViewPosition: false);
            return;
        }

        var snapPath = GetSnapshotPath(id);
        if (File.Exists(snapPath) && _isWebReady && _webView.CoreWebView2 is not null)
        {
            try
            {
                var snapJson = File.ReadAllText(snapPath, Encoding.UTF8);
                var metaJson = entry is not null ? entry.ToJsonString() : "null";
                var hadDiskPaths = !string.IsNullOrEmpty(leftPath) || !string.IsNullOrEmpty(rightPath);
                var noticeLiteral = hadDiskPaths
                    ? "'原路径文件已被移动或重命名，已为你加载上次保存的历史快照数据。'"
                    : "null";
                _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost.restoreHistorySnapshot({snapJson}, {metaJson}, {noticeLiteral});");
                return;
            }
            catch
            {
                // Fall through to error alert
            }
        }

        MessageBox.Show(this, "无法打开该历史记录：原文件已被移动或删除。", "历史记录提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    private void RebuildRecentMenu()
    {
        _recentMenu.DropDownItems.Clear();
        if (_historyEntries.Count == 0)
        {
            _recentMenu.DropDownItems.Add(new ToolStripMenuItem("暂无最近对比记录") { Enabled = false });
            return;
        }

        foreach (var entry in _historyEntries.Take(15))
        {
            var id = entry.GetStr("id");
            if (string.IsNullOrEmpty(id)) continue;
            var leftName = entry.GetStr("leftName") ?? "旧文件";
            var rightName = entry.GetStr("rightName") ?? "新文件";
            var pinPrefix = entry.GetBool("pinned", false) ? "★ " : "";
            var item = new ToolStripMenuItem($"{pinPrefix}{leftName}  ⇄  {rightName}");
            item.Click += (_, _) => OpenHistoryById(id);
            _recentMenu.DropDownItems.Add(item);
        }

        _recentMenu.DropDownItems.Add(new ToolStripSeparator());
        var clearItem = new ToolStripMenuItem("清空未收藏历史记录");
        clearItem.Click += (_, _) => ClearHistory(keepPinned: true);
        _recentMenu.DropDownItems.Add(clearItem);
    }

    // =========================================================
    // GitHub Release Auto-Updater for Windows
    // =========================================================
    private string? GetSkippedVersion()
    {
        try
        {
            if (!File.Exists(_settingsFilePath)) return null;
            var obj = JsonNode.Parse(File.ReadAllText(_settingsFilePath, Encoding.UTF8)) as JsonObject;
            return obj?["skippedVersion"]?.GetValue<string>();
        }
        catch
        {
            return null;
        }
    }

    private void SetSkippedVersion(string ver)
    {
        try
        {
            var obj = new JsonObject { ["skippedVersion"] = ver };
            File.WriteAllText(_settingsFilePath, obj.ToJsonString(), new UTF8Encoding(false));
        }
        catch
        {
            // Ignore
        }
    }

    public static bool IsNewerVersion(string remote, string local)
    {
        static int[] ParseParts(string raw)
        {
            var clean = Regex.Replace(raw.Trim(), "^[vV]", "");
            var core = clean.Split('-')[0];
            return core.Split('.').Select(s => int.TryParse(s, out var n) ? n : 0).ToArray();
        }

        var r = ParseParts(remote);
        var l = ParseParts(local);
        var len = Math.Max(r.Length, l.Length);
        for (var i = 0; i < len; i++)
        {
            var rv = i < r.Length ? r[i] : 0;
            var lv = i < l.Length ? l[i] : 0;
            if (rv != lv) return rv > lv;
        }
        return false;
    }

    private void NotifyWebUpdateBadge(string tagName)
    {
        if (!_isWebReady || _webView.CoreWebView2 is null) return;
        var safeTag = tagName.Replace("'", "");
        _ = _webView.CoreWebView2.ExecuteScriptAsync($"window.NativeHost && window.NativeHost.notifyUpdateAvailable('{safeTag}');");
    }

    private void SafeInvoke(Action action)
    {
        if (IsDisposed || Disposing || !IsHandleCreated) return;
        try { BeginInvoke(action); }
        catch { /* Ignore shutdown race */ }
    }

    private async Task CheckForUpdatesAsync(bool silent)
    {
        try
        {
            using var resp = await Http.GetAsync($"https://api.github.com/repos/{RepoSlug}/releases/latest");
            if (!resp.IsSuccessStatusCode)
            {
                if (!silent) SafeInvoke(() => PromptReleasePageFallback("获取 GitHub 最新版本信息失败，请稍后重试。"));
                return;
            }

            var text = await resp.Content.ReadAsStringAsync();
            if (JsonNode.Parse(text) is not JsonObject json) return;
            var tagName = json.GetStr("tag_name");
            if (string.IsNullOrWhiteSpace(tagName)) return;

            var cleanVer = Regex.Replace(tagName.Trim(), "^[vV]", "");
            var htmlUrl = json.GetStr("html_url") ?? ReleasesPageUrl;
            var notes = json.GetStr("body") ?? "暂无详细更新说明。";

            string? zipUrl = null, zipName = null, setupUrl = null, setupName = null, shaUrl = null;
            if (json["assets"] is JsonArray assets)
            {
                foreach (var node in assets)
                {
                    if (node is not JsonObject a) continue;
                    var name = a.GetStr("name");
                    var dl = a.GetStr("browser_download_url");
                    if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(dl)) continue;

                    if (name.EndsWith("-Windows-x64.zip", StringComparison.OrdinalIgnoreCase))
                    {
                        zipUrl = dl;
                        zipName = name;
                    }
                    else if (name.EndsWith("-Windows-x64-Setup.exe", StringComparison.OrdinalIgnoreCase))
                    {
                        setupUrl = dl;
                        setupName = name;
                    }
                    else if (name.Equals("SHA256SUMS.txt", StringComparison.OrdinalIgnoreCase))
                    {
                        shaUrl = dl;
                    }
                }
            }

            var info = new ReleaseInfo
            {
                TagName = tagName,
                Version = cleanVer,
                HtmlUrl = htmlUrl,
                Notes = notes,
                PortableZipUrl = zipUrl,
                PortableZipName = zipName,
                SetupExeUrl = setupUrl,
                SetupExeName = setupName,
                Sha256Url = shaUrl,
            };

            SafeInvoke(() =>
            {
                if (IsNewerVersion(info.Version, CurrentVersion))
                {
                    _cachedRelease = info;
                    NotifyWebUpdateBadge(info.TagName);
                    if (!silent || GetSkippedVersion() != info.Version)
                    {
                        PresentUpdateAvailableDialog(info);
                    }
                }
                else if (!silent)
                {
                    MessageBox.Show(
                        this,
                        $"你正在使用的 DocCompare v{CurrentVersion} 已是 GitHub 上的最新发布版本。",
                        "当前已是最新版本",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
            });
        }
        catch (Exception ex)
        {
            if (!silent)
            {
                SafeInvoke(() => PromptReleasePageFallback($"无法连接 GitHub 检查更新：\n{ex.Message}"));
            }
        }
    }

    private void PresentUpdateAvailableDialog(ReleaseInfo info)
    {
        using var titleFont = new Font(Font.FontFamily, 10F, FontStyle.Bold);
        using var primaryBtnFont = new Font(Font.FontFamily, Font.Size, FontStyle.Bold);
        using var dlg = new Form
        {
            Text = $"发现新版本 DocCompare {info.TagName}",
            AutoScaleDimensions = new SizeF(96F, 96F),
            AutoScaleMode = AutoScaleMode.Dpi,
            FormBorderStyle = FormBorderStyle.Sizable,
            MaximizeBox = true,
            MinimizeBox = false,
            StartPosition = FormStartPosition.CenterParent,
            Icon = Icon,
            ClientSize = new Size(ScalePx(620), ScalePx(440)),
            MinimumSize = new Size(ScalePx(500), ScalePx(340)),
        };

        var layout = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            RowCount = 4,
            Padding = new Padding(ScalePx(16)),
        };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var lblTitle = new Label
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            Font = titleFont,
            Text = $"当前版本：v{CurrentVersion}   →   最新版本：v{info.Version}",
            Margin = new Padding(0, 0, 0, ScalePx(4)),
        };

        var lblSub = new Label
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            ForeColor = SystemColors.GrayText,
            Text = "更新过程中会自动保留你所有的对比历史记录。",
            Margin = new Padding(0, 0, 0, ScalePx(10)),
        };

        var txtNotes = new TextBox
        {
            Dock = DockStyle.Fill,
            Multiline = true,
            ReadOnly = true,
            WordWrap = true,
            ScrollBars = ScrollBars.Vertical,
            BackColor = SystemColors.Window,
            Text = info.Notes.Replace("\r\n", "\n").Replace("\n", "\r\n"),
            Margin = new Padding(0, 0, 0, ScalePx(12)),
        };

        var buttonPanel = new FlowLayoutPanel
        {
            Dock = DockStyle.Fill,
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = true,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Margin = new Padding(0),
        };

        Button MakeDialogButton(string text, DialogResult result, bool isPrimary = false)
        {
            var b = new Button
            {
                Text = text,
                DialogResult = result,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                MinimumSize = new Size(ScalePx(92), ScalePx(34)),
                Padding = new Padding(ScalePx(12), ScalePx(4), ScalePx(12), ScalePx(4)),
                Margin = new Padding(0, ScalePx(2), ScalePx(8), ScalePx(2)),
                UseVisualStyleBackColor = true,
            };
            if (isPrimary)
            {
                b.Font = primaryBtnFont;
            }
            return b;
        }

        var hasInAppPackage = !string.IsNullOrEmpty(info.PortableZipUrl) || !string.IsNullOrEmpty(info.SetupExeUrl);
        var btnUpdate = MakeDialogButton(hasInAppPackage ? "立即下载并更新" : "前往 GitHub 下载", DialogResult.Yes, isPrimary: true);
        var btnLater = MakeDialogButton("稍后提醒", DialogResult.Cancel);
        var btnSkip = MakeDialogButton("跳过此版本", DialogResult.Ignore);
        var btnPage = MakeDialogButton("查看发布页...", DialogResult.None);
        btnPage.Click += (_, _) => OpenExternalUrl(info.HtmlUrl);

        buttonPanel.Controls.AddRange(new Control[] { btnUpdate, btnLater, btnSkip, btnPage });

        layout.Controls.Add(lblTitle, 0, 0);
        layout.Controls.Add(lblSub, 0, 1);
        layout.Controls.Add(txtNotes, 0, 2);
        layout.Controls.Add(buttonPanel, 0, 3);

        dlg.Controls.Add(layout);
        dlg.AcceptButton = btnUpdate;
        dlg.CancelButton = btnLater;
        dlg.Shown += (_, _) =>
        {
            txtNotes.SelectionStart = 0;
            txtNotes.SelectionLength = 0;
            txtNotes.ScrollToCaret();
            btnUpdate.Focus();
        };

        var choice = dlg.ShowDialog(this);
        if (choice == DialogResult.Yes)
        {
            if (hasInAppPackage) _ = DownloadAndInstallUpdateAsync(info);
            else OpenExternalUrl(info.HtmlUrl);
        }
        else if (choice == DialogResult.Ignore)
        {
            SetSkippedVersion(info.Version);
        }
    }

    private async Task DownloadAndInstallUpdateAsync(ReleaseInfo info)
    {
        var appDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var isDirWritable = IsDirectoryWritable(appDir);

        // Prefer Setup.exe when installed into a UAC-protected folder (e.g. C:\Program Files), otherwise atomic zip swap!
        var useSetupInstaller = (!isDirWritable && !string.IsNullOrEmpty(info.SetupExeUrl)) || string.IsNullOrEmpty(info.PortableZipUrl);
        var downloadUrl = useSetupInstaller ? info.SetupExeUrl : info.PortableZipUrl;
        var assetName = useSetupInstaller ? info.SetupExeName : info.PortableZipName;

        if (string.IsNullOrEmpty(downloadUrl) || string.IsNullOrEmpty(assetName))
        {
            OpenExternalUrl(info.HtmlUrl);
            return;
        }

        using var cts = new CancellationTokenSource();
        using var progressForm = new Form
        {
            Text = $"正在更新 DocCompare {info.TagName}",
            AutoScaleDimensions = new SizeF(96F, 96F),
            AutoScaleMode = AutoScaleMode.Dpi,
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            ControlBox = false,
            StartPosition = FormStartPosition.CenterParent,
            Icon = Icon,
            ClientSize = new Size(ScalePx(480), ScalePx(156)),
        };

        var progressLayout = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            RowCount = 3,
            Padding = new Padding(ScalePx(18), ScalePx(16), ScalePx(18), ScalePx(14)),
        };
        progressLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var lblStatus = new Label
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            Text = "正在连接 GitHub...",
            Margin = new Padding(0, 0, 0, ScalePx(10)),
        };
        var bar = new ProgressBar
        {
            Dock = DockStyle.Top,
            Height = ScalePx(22),
            Style = ProgressBarStyle.Marquee,
            Margin = new Padding(0),
        };
        var cancelFlow = new FlowLayoutPanel
        {
            Dock = DockStyle.Fill,
            FlowDirection = FlowDirection.RightToLeft,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Margin = new Padding(0, ScalePx(8), 0, 0),
        };
        var btnCancel = new Button
        {
            Text = "取消",
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = new Size(ScalePx(84), ScalePx(32)),
            Padding = new Padding(ScalePx(12), ScalePx(3), ScalePx(12), ScalePx(3)),
            Margin = new Padding(0),
            UseVisualStyleBackColor = true,
        };
        btnCancel.Click += (_, _) => cts.Cancel();
        cancelFlow.Controls.Add(btnCancel);

        progressLayout.Controls.Add(lblStatus, 0, 0);
        progressLayout.Controls.Add(bar, 0, 1);
        progressLayout.Controls.Add(cancelFlow, 0, 2);

        progressForm.Controls.Add(progressLayout);
        progressForm.Show(this);

        var tempRoot = Path.Combine(Path.GetTempPath(), $"DocCompareUpdate-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        var downloadedFile = Path.Combine(tempRoot, assetName);

        try
        {
            string? expectedSha = null;
            if (!string.IsNullOrEmpty(info.Sha256Url))
            {
                try
                {
                    var sums = await Http.GetStringAsync(info.Sha256Url, cts.Token);
                    expectedSha = ParseSha256(sums, assetName);
                }
                catch
                {
                    // Continue if SHA256SUMS fetch fails
                }
            }

            using (var resp = await Http.GetAsync(downloadUrl, HttpCompletionOption.ResponseHeadersRead, cts.Token))
            {
                resp.EnsureSuccessStatusCode();
                var totalBytes = resp.Content.Headers.ContentLength ?? -1L;
                if (totalBytes > 0)
                {
                    bar.Style = ProgressBarStyle.Continuous;
                    bar.Value = 0;
                }

                await using var netStream = await resp.Content.ReadAsStreamAsync(cts.Token);
                await using var fileStream = new FileStream(downloadedFile, FileMode.Create, FileAccess.Write, FileShare.None);
                var buffer = new byte[65536];
                long totalRead = 0;
                int read;
                while ((read = await netStream.ReadAsync(buffer, cts.Token)) > 0)
                {
                    await fileStream.WriteAsync(buffer.AsMemory(0, read), cts.Token);
                    totalRead += read;
                    if (totalBytes > 0)
                    {
                        var pct = (int)Math.Clamp(totalRead * 100L / totalBytes, 0, 100);
                        bar.Value = pct;
                        lblStatus.Text = $"正在下载更新包... {pct}% ({totalRead / 1048576.0:F2} MB / {totalBytes / 1048576.0:F2} MB)";
                    }
                    else
                    {
                        lblStatus.Text = $"正在下载更新包... {totalRead / 1048576.0:F2} MB";
                    }
                }
            }

            bar.Style = ProgressBarStyle.Marquee;
            lblStatus.Text = "正在校验 SHA-256 完整性...";
            Application.DoEvents();

            if (!string.IsNullOrEmpty(expectedSha))
            {
                var actualBytes = await File.ReadAllBytesAsync(downloadedFile, cts.Token);
                var actualSha = Convert.ToHexString(SHA256.HashData(actualBytes)).ToLowerInvariant();
                if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidOperationException("更新包 SHA-256 校验不一致，已中止安装以保护系统安全。");
                }
            }

            if (useSetupInstaller)
            {
                progressForm.Close();
                Process.Start(new ProcessStartInfo
                {
                    FileName = downloadedFile,
                    UseShellExecute = true,
                });
                Application.Exit();
                return;
            }

            lblStatus.Text = "正在解压并准备重启更新...";
            Application.DoEvents();

            var extractDir = Path.Combine(tempRoot, "extracted");
            ZipFile.ExtractToDirectory(downloadedFile, extractDir, overwriteFiles: true);

            // Locate extracted directory containing DocCompare.exe
            var newAppDir = Directory.Exists(Path.Combine(extractDir, "DocCompare")) &&
                            File.Exists(Path.Combine(extractDir, "DocCompare", "DocCompare.exe"))
                ? Path.Combine(extractDir, "DocCompare")
                : extractDir;

            if (!File.Exists(Path.Combine(newAppDir, "DocCompare.exe")))
            {
                throw new InvalidOperationException("更新压缩包中未找到有效的 DocCompare.exe。");
            }

            var currentExe = Environment.ProcessPath ?? Path.Combine(appDir, "DocCompare.exe");
            var currentPid = Environment.ProcessId;
            var batPath = Path.Combine(tempRoot, "apply_update.cmd");
            var batContent = $"""
                @echo off
                chcp 65001 >NUL
                setlocal
                for /L %%i in (1,1,40) do (
                    tasklist /FI "PID eq {currentPid}" 2>NUL | find /I "{currentPid}" >NUL
                    if errorlevel 1 goto do_copy
                    timeout /t 1 /nobreak >NUL
                )
                :do_copy
                xcopy "{newAppDir}\*" "{appDir}\" /E /H /Y /Q >NUL
                start "" "{currentExe}"
                rmdir /S /Q "{tempRoot}" 2>NUL
                """;
            File.WriteAllText(batPath, batContent, new UTF8Encoding(false));

            progressForm.Close();
            Process.Start(new ProcessStartInfo
            {
                FileName = "cmd.exe",
                Arguments = $"/C \"{batPath}\"",
                CreateNoWindow = true,
                UseShellExecute = false,
                WindowStyle = ProcessWindowStyle.Hidden,
            });
            Application.Exit();
        }
        catch (OperationCanceledException)
        {
            progressForm.Close();
            TryDeleteDir(tempRoot);
        }
        catch (Exception ex)
        {
            progressForm.Close();
            TryDeleteDir(tempRoot);
            PromptReleasePageFallback($"自动更新失败：\n{ex.Message}");
        }
    }

    private static string? ParseSha256(string content, string targetFileName)
    {
        foreach (var line in content.Split('\n'))
        {
            var trimmed = line.Trim();
            if (string.IsNullOrEmpty(trimmed)) continue;
            var parts = trimmed.Split(new[] { ' ', '\t', '*' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 2 && parts[^1].Equals(targetFileName, StringComparison.OrdinalIgnoreCase))
            {
                var hash = parts[0].ToLowerInvariant();
                if (hash.Length == 64) return hash;
            }
        }
        return null;
    }

    private static bool IsDirectoryWritable(string dirPath)
    {
        try
        {
            var probe = Path.Combine(dirPath, $".write_test_{Guid.NewGuid():N}");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void PromptReleasePageFallback(string msg)
    {
        var res = MessageBox.Show(
            this,
            $"{msg}\n\n是否打开 GitHub Releases 页面手动下载最新版本？",
            "检查更新提示",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning
        );
        if (res == DialogResult.Yes)
        {
            OpenExternalUrl(ReleasesPageUrl);
        }
    }

    private static void OpenExternalUrl(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
        }
        catch
        {
            // Ignore
        }
    }

    private static void TryDeleteFile(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void TryDeleteDir(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, true); } catch { }
    }
}
