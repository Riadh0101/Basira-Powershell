using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using Basira.Core;
using Xunit;

namespace Basira.Tests;

/// <summary>A real broker on a real named pipe running real shells.</summary>
public class BrokerTests
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);

    private static LaunchSpec Shell(string? executable = null, string? startup = null) => new(
        Launch.CommandLine(executable ?? Shells.WindowsPowerShell, "-NoProfile", startup), null, null, "test");

    [Fact]
    public async Task Session_survives_the_gui_and_replays_on_reconnect()
    {
        var name = "Basira.test." + Guid.NewGuid().ToString("N");
        var broker = new Broker(name).RunAsync(TimeSpan.FromSeconds(1));

        int pid;
        using (var first = Gui.Connect(name))
        {
            first.Send(new("create", "one", Cols: 100, Rows: 30, Spec: Shell()));
            pid = (await first.Next("created")).Code;
            await first.Output("PS ");
            first.Type("one", "$x = 'kept-' + 'value'; $x\r");
            await first.Output("kept-value");
        } // GUI closes

        await Task.Delay(1500); // longer than the idle timeout: a running session keeps the broker alive
        Assert.False(broker.IsCompleted);
        Assert.False(Process.GetProcessById(pid).HasExited);

        using var second = Gui.Connect(name);
        second.Send(new("list"));
        var listed = Assert.Single((await second.Next("list")).Sessions!);
        Assert.Equal(("one", pid, false), (listed.Id, listed.Pid, listed.Attached));

        second.Send(new("attach", "one", Cols: 100, Rows: 30));
        Assert.Contains("kept-value", Encoding.UTF8.GetString((await second.Next("replay")).Data!));
        second.Type("one", "'again ' + $x\r");
        await second.Output("again kept-value");

        second.Send(new("attach", "nothing"));
        Assert.Equal("nothing", (await second.Next("missing")).Id);

        second.Send(new("kill", "one"));
        second.Send(new("list"));
        Assert.Empty((await second.Next("list")).Sessions ?? []);
        second.Dispose();
        await broker.WaitAsync(Timeout); // idle: nothing running, nobody connected
        Assert.True(Process.GetProcesses().All(p => p.Id != pid));
    }

    [Fact]
    public async Task A_second_window_takes_over_and_shutdown_ends_sessions()
    {
        var name = "Basira.test." + Guid.NewGuid().ToString("N");
        var broker = new Broker(name).RunAsync(TimeSpan.FromMinutes(1));
        using var first = Gui.Connect(name);
        first.Send(new("create", "s", Cols: 80, Rows: 25, Spec: Shell()));
        var pid = (await first.Next("created")).Code;
        using var second = Gui.Connect(name);
        second.Send(new("attach", "s", Cols: 80, Rows: 25));
        Assert.Equal("s", (await first.Next("detached")).Id);
        var process = Process.GetProcessById(pid);
        second.Send(new("shutdown"));
        await broker.WaitAsync(Timeout);
        Assert.True(process.WaitForExit(Timeout));
    }

    [Fact]
    public async Task Messages_sent_just_before_the_gui_exits_still_arrive()
    {
        for (var i = 0; i < 20; i++)
        {
            var name = "Basira.test." + Guid.NewGuid().ToString("N");
            var broker = new Broker(name).RunAsync(TimeSpan.FromMinutes(1));
            var gui = Gui.Connect(name);
            gui.Send(new("shutdown"));
            gui.Dispose();
            await broker.WaitAsync(Timeout);
        }
    }

    [Fact]
    public async Task Failed_start_is_reported()
    {
        var name = "Basira.test." + Guid.NewGuid().ToString("N");
        var broker = new Broker(name).RunAsync(TimeSpan.FromSeconds(1));
        using var gui = Gui.Connect(name);
        gui.Send(new("create", "bad", Cols: 80, Rows: 25, Spec: new(@"""C:\no\such.exe""", null, null, "bad")));
        Assert.False(string.IsNullOrEmpty((await gui.Next("created")).Text));
        gui.Send(new("shutdown"));
        await broker.WaitAsync(Timeout);
    }

    [Fact]
    public async Task Shell_integration_reports_directory_and_commands_and_keeps_startup_command_and_environment()
    {
        var environment = Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>()
            .ToDictionary(v => (string)v.Key, v => (string)v.Value!, StringComparer.OrdinalIgnoreCase);
        environment["BASIRA_TEST"] = "from-profile";
        foreach (var executable in new[] { Shells.WindowsPowerShell, Shells.PowerShell7! })
        {
            var name = "Basira.test." + Guid.NewGuid().ToString("N");
            var broker = new Broker(name).RunAsync(TimeSpan.FromMinutes(1));
            using var gui = Gui.Connect(name);
            var spec = Shell(executable, "Write-Output ('start' + \" $env:BASIRA_TEST \" + 'done')") with { Environment = environment };
            gui.Send(new("create", "s", Cols: 120, Rows: 30, Spec: spec));
            await gui.Output("start from-profile done");
            gui.Type("s", "cd C:\\Windows\r");
            await gui.Output("]9;9;C:\\Windows");
            await gui.Output("]7701;" + Convert.ToBase64String("cd C:\\Windows"u8));
            gui.Send(new("shutdown"));
            await broker.WaitAsync(Timeout);
        }
    }

    private sealed class Gui : IDisposable
    {
        private readonly BlockingCollection<Message> _inbox = new();
        private readonly StringBuilder _output = new();
        private BrokerClient _client = null!;

        public static Gui Connect(string name)
        {
            var gui = new Gui();
            gui._client = BrokerClient.TryConnect(name, 5000, m => gui._inbox.Add(m), () => { })
                ?? throw new InvalidOperationException("No broker.");
            return gui;
        }

        public void Send(Message message) => _client.Send(message);
        public void Type(string id, string text) => Send(new("input", id, Encoding.UTF8.GetBytes(text)));

        public Task<Message> Next(string type) => Task.Run(() =>
        {
            while (_inbox.TryTake(out var message, Timeout))
            {
                if (message.T == type) return message;
                if (message.T == "output") _output.Append(Encoding.UTF8.GetString(message.Data!));
            }
            throw new TimeoutException($"No '{type}' message. Output:\n{_output}");
        });

        public async Task Output(string expected)
        {
            while (!_output.ToString().Contains(expected))
                _output.Append(Encoding.UTF8.GetString((await Next("output")).Data!));
        }

        public void Dispose() => _client.Dispose();
    }
}
