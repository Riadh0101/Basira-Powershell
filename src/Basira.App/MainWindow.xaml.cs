using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Basira.Core;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

namespace Basira.App;

public partial class MainWindow : Window
{
    private const string Origin = "https://basira.local/";
    private const string Secret = "dpapi:";

    private readonly string[] _args;
    private readonly Store _store = new(App.DataDirectory);
    private readonly SemaphoreSlim _unacknowledged = new(64);
    private readonly CancellationTokenSource _closing = new();
    private readonly HashSet<string> _sessions = [];
    private readonly HashSet<string> _files = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, (StreamWriter Writer, AnsiStripper Stripper)> _logs = [];
    private readonly Forms.NotifyIcon _tray = new() { Text = "Basira-PowerShell", Icon = System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath!) };
    private readonly Mutex? _slotLock;
    private readonly int _slot;
    private BrokerClient? _broker;
    private bool _dirty, _keepSessions = true, _minimizeToTray;
    private int _watchedPid;
    private (int Pid, TimeSpan Cpu, DateTime At) _sample;

    public MainWindow(string[] args)
    {
        _args = args;
        InitializeComponent();

        // Each open window owns a numbered slot, so windows keep separate layouts.
        var prefix = @"Local\" + App.PipeName + ".window.";
        for (_slot = 0; _slot < 16; _slot++)
        {
            var candidate = new Mutex(true, prefix + _slot, out var created);
            if (created) { _slotLock = candidate; break; }
            candidate.Dispose();
        }

        if (App.IsAdministrator) Title = "Administrator: Basira-PowerShell";
        _tray.DoubleClick += (_, _) => Restore();
        StateChanged += (_, _) =>
        {
            if (WindowState == WindowState.Minimized && _minimizeToTray) { _tray.Visible = true; Hide(); }
        };
        Activated += (_, _) => View.Focus();
        Loaded += async (_, _) => await InitializeViewAsync();
        Closing += OnClosing;
        Closed += OnClosed;

        var monitor = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        monitor.Tick += (_, _) => SendStats();
        monitor.Start();
    }

    private void Restore()
    {
        Show();
        WindowState = WindowState.Normal;
        Activate();
        _tray.Visible = false;
    }

    private void OnClosing(object? sender, CancelEventArgs e)
    {
        if (_dirty && MessageBox.Show(this, "The editor has unsaved changes. Close and lose them?", Title,
                MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes)
            e.Cancel = true;
    }

    private void OnClosed(object? sender, EventArgs e)
    {
        _closing.Cancel();
        foreach (var id in _sessions)
            _broker?.Send(new(_keepSessions && !App.IsAdministrator ? "detach" : "kill", id));
        _broker?.Dispose();
        foreach (var log in _logs.Values) log.Writer.Dispose();
        _tray.Dispose();
        _slotLock?.Dispose();
        View.Dispose();
    }

    private async Task InitializeViewAsync()
    {
        try
        {
            // An elevated process cannot share a WebView2 profile with a normal one.
            var data = Path.Combine(App.DataDirectory, App.IsAdministrator ? "WebView2-admin" : "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: data);
            await View.EnsureCoreWebView2Async(environment);

            var core = View.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping("basira.local", Path.Combine(AppContext.BaseDirectory, "wwwroot"),
                CoreWebView2HostResourceAccessKind.DenyCors);
            core.Settings.AreBrowserAcceleratorKeysEnabled = false; // F5/Ctrl+R belong to the shell
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            // The page can type into a shell, so nothing but our own bundled page may ever load.
            core.NavigationStarting += (_, e) => e.Cancel = !e.Uri.StartsWith(Origin, StringComparison.Ordinal);
            core.NewWindowRequested += (_, e) => e.Handled = true;
            View.AllowExternalDrop = false;
            core.WebMessageReceived += OnMessage;
            core.ProcessFailed += (_, e) => MessageBox.Show(this, $"The view failed ({e.ProcessFailedKind}). Reopen the app; sessions keep running.", Title);
            core.Navigate(Origin + "index.html");
            View.Focus();
        }
        catch (Exception error)
        {
            App.Log(error);
            MessageBox.Show(this, $"The window could not start. Is the Microsoft Edge WebView2 Runtime installed?\n\n{error.Message}",
                "Basira-PowerShell", MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    // ---- page -> host ----

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin, StringComparison.Ordinal)) return;
        try
        {
            using var document = JsonDocument.Parse(e.TryGetWebMessageAsString());
            Handle(document.RootElement);
        }
        catch (Exception error)
        {
            App.Log(error);
            Post(new { t = "error", text = error.Message });
        }
    }

    private static string Text(JsonElement m, string name) =>
        m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";

    private static int Number(JsonElement m, string name) =>
        m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (int)v.GetDouble() : 0;

    private static bool Flag(JsonElement m, string name) =>
        m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    private void Handle(JsonElement m)
    {
        var id = Text(m, "id");
        switch (Text(m, "t"))
        {
            case "init": Initialize(); break;
            case "reconnect": _ = ConnectAsync("reconnected"); break;
            case "create": Create(m, id); break;
            case "attach":
                _sessions.Add(id);
                _broker?.Send(new("attach", id, Cols: Number(m, "c"), Rows: Number(m, "r")));
                break;
            case "input": _broker?.Send(new("input", id, Encoding.UTF8.GetBytes(Text(m, "d")))); break;
            case "binary": _broker?.Send(new("input", id, Encoding.Latin1.GetBytes(Text(m, "d")))); break;
            case "resize": _broker?.Send(new("resize", id, Cols: Number(m, "c"), Rows: Number(m, "r"))); break;
            case "cwd": _broker?.Send(new("cwd", id, Text: Text(m, "d"))); break;
            case "kill":
                _sessions.Remove(id);
                StopLog(id);
                _broker?.Send(new("kill", id));
                break;
            case "detach":
                _sessions.Remove(id);
                StopLog(id);
                _broker?.Send(new("detach", id));
                break;
            case "list": _broker?.Send(new("list")); break;
            case "ack": _unacknowledged.Release(); break;
            case "save": Save(Text(m, "kind"), m.GetProperty("data")); break;
            case "protect": Post(new { t = "protected", @ref = Text(m, "ref"), value = Protect(Text(m, "value")) }); break;
            case "dirty": _dirty = Flag(m, "value"); break;
            case "watch": _watchedPid = Number(m, "pid"); break;
            case "window": ApplyWindow(m); break;
            case "newWindow": Start(Environment.ProcessPath!, "", elevate: false); break;
            case "admin": Start(Environment.ProcessPath!, "--profile " + Launch.Quote(Text(m, "profile")), elevate: true); break;
            case "notify": Notify(Text(m, "title"), Text(m, "text")); break;
            case "copy": TryClipboard(() => Clipboard.SetText(Text(m, "text"))); break;
            case "paste": TryClipboard(() => Post(new { t = "paste", id, text = Clipboard.GetText() })); break;
            case "openFile": OpenFile(); break;
            case "openPath": ReadFile(Text(m, "path"), restoring: true); break;
            case "saveFile": SaveFile(m); break;
            case "export": Export(Text(m, "name"), Text(m, "text")); break;
            case "log": ToggleLog(id, Flag(m, "on")); break;
            case "pickImage": PickImage(); break;
            case "importProfiles": ImportProfiles(); break;
            case "exportProfiles": Export("basira-profiles.json", m.GetProperty("data").GetRawText()); break;
            case "close": Close(); break;
        }
    }

    private void Initialize()
    {
        var settings = _store.Load("settings");
        var state = App.IsAdministrator ? null : _store.Load("state-" + _slot);
        if (state?["editor"]?["docs"] is JsonArray docs)
            foreach (var doc in docs)
                if ((string?)doc?["path"] is { Length: > 0 } path) _files.Add(path);

        var profileArgument = Array.IndexOf(_args, "--profile");
        Post(new
        {
            t = "init",
            settings,
            state,
            history = _store.Load("history"),
            hasPwsh = Shells.PowerShell7 is not null,
            admin = App.IsAdministrator,
            profile = profileArgument >= 0 && profileArgument + 1 < _args.Length ? _args[profileArgument + 1] : null,
            version = typeof(App).Assembly.GetName().Version!.ToString(3),
            image = LoadImage((string?)settings?["backgroundImage"]),
        });
        _ = ConnectAsync("connected");
    }

    private async Task ConnectAsync(string notice)
    {
        _broker?.Dispose();
        _broker = await Task.Run(() =>
        {
            var client = Connect(300);
            if (client is not null) return client;
            var start = new ProcessStartInfo(Environment.ProcessPath!, "--broker")
            {
                UseShellExecute = true, // the broker must not inherit our handles
                WorkingDirectory = Environment.SystemDirectory,
            };
            Process.Start(start)?.Dispose();
            for (var i = 0; i < 20 && client is null; i++) client = Connect(500);
            return client;
        });
        Post(new { t = _broker is null ? "lost" : notice });

        BrokerClient? Connect(int wait) => BrokerClient.TryConnect(App.PipeName, wait, OnBroker,
            () => Dispatcher.BeginInvoke(() => Post(new { t = "lost" })));
    }

    private void Create(JsonElement m, string id)
    {
        var profile = m.GetProperty("profile");
        var executable = Resolve(Text(profile, "exe"));
        var directory = new[] { Text(m, "cwd"), Text(profile, "dir") }
            .Select(Environment.ExpandEnvironmentVariables)
            .FirstOrDefault(Directory.Exists) ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        var environment = Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>()
            .ToDictionary(v => (string)v.Key, v => (string)v.Value!, StringComparer.OrdinalIgnoreCase);
        environment.Remove("BASIRA_DATA_DIR");
        environment.Remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
        if (profile.TryGetProperty("env", out var variables) && variables.ValueKind == JsonValueKind.Array)
            foreach (var variable in variables.EnumerateArray())
            {
                var name = Text(variable, "name");
                if (name.Length > 0 && !name.Contains('=') && !name.Contains('\0'))
                    environment[name] = Unprotect(Text(variable, "value")).Replace("\0", "");
            }

        var line = Launch.CommandLine(executable, Text(profile, "args"), Text(profile, "command"));
        _sessions.Add(id);
        _broker?.Send(new("create", id, Cols: Number(m, "c"), Rows: Number(m, "r"),
            Spec: new(line, directory, environment, Text(profile, "name"))));
    }

    /// <summary>Known shell names or a full path; never a search of the current directory or PATH.</summary>
    private static string Resolve(string executable)
    {
        var path = executable.ToLowerInvariant() switch
        {
            "" or "auto" => Shells.PowerShell7 ?? Shells.WindowsPowerShell,
            "pwsh" => Shells.PowerShell7 ?? throw new FileNotFoundException("PowerShell 7 is not installed."),
            "powershell" => Shells.WindowsPowerShell,
            "cmd" => Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            _ => Environment.ExpandEnvironmentVariables(executable),
        };
        if (!Path.IsPathFullyQualified(path) || !File.Exists(path))
            throw new FileNotFoundException($"Executable not found (use a full path): {executable}");
        return path;
    }

    private void Save(string kind, JsonElement data)
    {
        if (kind == "settings")
        {
            _keepSessions = !data.TryGetProperty("keepSessions", out var keep) || keep.ValueKind != JsonValueKind.False;
            _minimizeToTray = Flag(data, "minimizeToTray");
        }
        if (App.IsAdministrator) return; // an elevated window never rewrites the user's files
        var name = kind switch { "settings" => "settings", "history" => "history", "state" => "state-" + _slot, _ => null };
        if (name is not null) _store.Save(name, data.GetRawText());
    }

    private static string Protect(string value) => Secret + Convert.ToBase64String(
        ProtectedData.Protect(Encoding.UTF8.GetBytes(value), null, DataProtectionScope.CurrentUser));

    private static string Unprotect(string value)
    {
        if (!value.StartsWith(Secret, StringComparison.Ordinal)) return value;
        return Encoding.UTF8.GetString(ProtectedData.Unprotect(
            Convert.FromBase64String(value[Secret.Length..]), null, DataProtectionScope.CurrentUser));
    }

    private void Start(string file, string arguments, bool elevate)
    {
        try
        {
            Process.Start(new ProcessStartInfo(file, arguments) { UseShellExecute = true, Verb = elevate ? "runas" : "" })?.Dispose();
        }
        catch (Win32Exception error) // includes "the user said No to the UAC prompt"
        {
            Post(new { t = "error", text = error.Message });
        }
    }

    private void ApplyWindow(JsonElement m)
    {
        Topmost = Flag(m, "top");
        var handle = new WindowInteropHelper(this).Handle;
        var dark = Flag(m, "dark") ? 1 : 0;
        DwmSetWindowAttribute(handle, 20 /* immersive dark title bar */, ref dark, sizeof(int));

        var opacity = Math.Clamp(Number(m, "opacity"), 40, 100);
        const int extendedStyle = -20, layered = 0x80000, useAlpha = 2;
        var style = GetWindowLongPtr(handle, extendedStyle).ToInt64();
        SetWindowLongPtr(handle, extendedStyle, new IntPtr(opacity < 100 ? style | layered : style & ~layered));
        if (opacity < 100) SetLayeredWindowAttributes(handle, 0, (byte)(opacity * 255 / 100), useAlpha);
    }

    private void Notify(string title, string text)
    {
        if (IsActive) return;
        var wasVisible = _tray.Visible;
        _tray.Visible = true;
        _tray.ShowBalloonTip(5000, title.Length == 0 ? "Basira-PowerShell" : title, text.Length == 0 ? " " : text, Forms.ToolTipIcon.Info);
        if (!wasVisible)
            _tray.BalloonTipClosed += Hide;

        void Hide(object? sender, EventArgs e)
        {
            _tray.BalloonTipClosed -= Hide;
            if (IsVisible) _tray.Visible = false;
        }
    }

    private void TryClipboard(Action action)
    {
        try { action(); }
        catch (ExternalException) { Post(new { t = "error", text = "The clipboard is busy. Try again." }); }
    }

    private void SendStats()
    {
        if (_watchedPid == 0) return;
        try
        {
            using var shell = Process.GetProcessById(_watchedPid);
            var now = DateTime.UtcNow;
            var cpu = shell.TotalProcessorTime;
            var percent = _sample.Pid == _watchedPid
                ? (cpu - _sample.Cpu).TotalMilliseconds / (now - _sample.At).TotalMilliseconds / Environment.ProcessorCount * 100
                : 0;
            _sample = (_watchedPid, cpu, now);
            Post(new { t = "stats", cpu = Math.Round(percent, 1), memory = shell.WorkingSet64 / 1048576 });
        }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException or Win32Exception)
        {
            _watchedPid = 0;
        }
    }

    // ---- files ----

    private void OpenFile()
    {
        var dialog = new OpenFileDialog { Filter = "All files|*.*|PowerShell|*.ps1;*.psm1;*.psd1" };
        if (dialog.ShowDialog(this) != true) return;
        _files.Add(dialog.FileName);
        ReadFile(dialog.FileName, restoring: false);
    }

    private void ReadFile(string path, bool restoring)
    {
        if (!_files.Contains(path)) return; // only files the user picked
        try
        {
            var (content, encoding) = TextFile.Read(path);
            Post(new { t = "fileOpened", path, content, encoding, restoring });
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Post(new { t = "error", text = $"{path}: {error.Message}" });
        }
    }

    private void SaveFile(JsonElement m)
    {
        var path = Text(m, "path");
        if (Flag(m, "as") || path.Length == 0 || !_files.Contains(path))
        {
            var dialog = new SaveFileDialog { FileName = Path.GetFileName(path.Length > 0 ? path : "script.ps1"), Filter = "All files|*.*" };
            if (dialog.ShowDialog(this) != true) return;
            path = dialog.FileName;
            _files.Add(path);
        }
        TextFile.Write(path, Text(m, "content"), Text(m, "encoding"));
        Post(new { t = "fileSaved", doc = Text(m, "doc"), path, run = Flag(m, "run"), literal = Launch.PowerShellLiteral(path) });
    }

    private void Export(string name, string text)
    {
        var dialog = new SaveFileDialog { FileName = name, Filter = "All files|*.*" };
        if (dialog.ShowDialog(this) == true) File.WriteAllText(dialog.FileName, text);
    }

    private void PickImage()
    {
        var dialog = new OpenFileDialog { Filter = "Images|*.png;*.jpg;*.jpeg;*.gif;*.bmp;*.webp" };
        if (dialog.ShowDialog(this) != true) return;
        var data = LoadImage(dialog.FileName);
        Post(data is null
            ? new { t = "error", text = "The image could not be read (limit 10 MB)." }
            : (object)new { t = "image", path = dialog.FileName, data });
    }

    private static string? LoadImage(string? path)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(path) || new FileInfo(path).Length > TextFile.MaxBytes) return null;
        var type = Path.GetExtension(path).TrimStart('.').ToLowerInvariant();
        if (type is not ("png" or "jpg" or "jpeg" or "gif" or "bmp" or "webp")) return null;
        return $"data:image/{(type == "jpg" ? "jpeg" : type)};base64,{Convert.ToBase64String(File.ReadAllBytes(path))}";
    }

    private void ImportProfiles()
    {
        var dialog = new OpenFileDialog { Filter = "Profiles|*.json" };
        if (dialog.ShowDialog(this) != true) return;
        var (content, _) = TextFile.Read(dialog.FileName);
        Post(new { t = "profiles", data = JsonNode.Parse(content) });
    }

    private void ToggleLog(string id, bool on)
    {
        StopLog(id);
        if (!on) return;
        var dialog = new SaveFileDialog { FileName = $"session-{DateTime.Now:yyyyMMdd-HHmmss}.log", Filter = "Log|*.log;*.txt" };
        if (dialog.ShowDialog(this) != true)
        {
            Post(new { t = "logging", id, on = false });
            return;
        }
        var writer = new StreamWriter(dialog.FileName, append: true) { AutoFlush = true };
        lock (_logs) _logs[id] = (writer, new AnsiStripper());
        Post(new { t = "logging", id, on = true });
    }

    private void StopLog(string id)
    {
        lock (_logs)
            if (_logs.Remove(id, out var log)) log.Writer.Dispose();
    }

    // ---- broker -> page ----

    // Runs on the pipe's read thread.
    private void OnBroker(Message message)
    {
        if (message.T is "output" or "replay")
        {
            if (message.T == "output")
                lock (_logs)
                    if (_logs.TryGetValue(message.Id!, out var log)) log.Writer.Write(log.Stripper.Strip(message.Data ?? []));
            try { _unacknowledged.Wait(_closing.Token); } // a full window slows the shell down
            catch (OperationCanceledException) { return; }
        }
        Dispatcher.BeginInvoke(() => Post(message.T switch
        {
            "output" or "replay" => new { t = message.T, id = message.Id, d = Convert.ToBase64String(message.Data ?? []), pid = message.Code },
            "created" => new { t = "created", id = message.Id, pid = message.Code, error = message.Text },
            "exit" => new { t = "exit", id = message.Id, code = message.Code },
            "list" => new { t = "list", sessions = message.Sessions },
            _ => (object)new { t = message.T, id = message.Id },
        }));
    }

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    private void Post(object message)
    {
        if (!_closing.IsCancellationRequested)
            View.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(message, Json));
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr window, int index, IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetLayeredWindowAttributes(IntPtr window, uint key, byte alpha, uint flags);
}
