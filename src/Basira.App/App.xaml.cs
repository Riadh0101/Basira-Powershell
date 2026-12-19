using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Windows;
using Basira.Core;

namespace Basira.App;

public partial class App : System.Windows.Application
{
    /// <summary>BASIRA_DATA_DIR redirects all app data; the tests use it so real settings are never touched.</summary>
    public static string DataDirectory { get; } =
        Environment.GetEnvironmentVariable("BASIRA_DATA_DIR") is { Length: > 0 } custom
            ? Path.GetFullPath(custom)
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Basira-PowerShell");

    public static bool IsAdministrator { get; } =
        new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);

    /// <summary>Distinct per user, data folder, version and elevation.</summary>
    public static string PipeName { get; } = "Basira." + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{Environment.UserName}|{DataDirectory.ToLowerInvariant()}|{typeof(App).Assembly.GetName().Version}|{IsAdministrator}")))[..24];

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if (e.Args.Contains("--broker"))
        {
            RunBroker(keepSessions: !IsAdministrator);
            return;
        }
        if (e.Args.Contains("--stop-broker")) // used by the uninstaller
        {
            using var client = BrokerClient.TryConnect(PipeName, 1000, _ => { }, () => { });
            client?.Send(new("shutdown"));
            client?.Dispose();
            Shutdown();
            return;
        }
        DispatcherUnhandledException += (_, args) =>
        {
            Log(args.Exception);
            MessageBox.Show($"Something went wrong:\n{args.Exception.Message}", "Basira-PowerShell");
            args.Handled = true;
        };
        MainWindow = new MainWindow(e.Args);
        MainWindow.Show();
    }

    private void RunBroker(bool keepSessions)
    {
        using var single = new Mutex(true, @"Local\" + PipeName + ".broker", out var first);
        if (first)
        {
            try
            {
                Task.Run(() => new Broker(PipeName, keepSessions).RunAsync(TimeSpan.FromSeconds(10))).GetAwaiter().GetResult();
            }
            catch (Exception error) { Log(error); }
        }
        Shutdown();
    }

    public static void Log(Exception error)
    {
        try
        {
            Directory.CreateDirectory(DataDirectory);
            File.AppendAllText(Path.Combine(DataDirectory, "errors.log"), $"{DateTime.Now:s} {error}{Environment.NewLine}");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
