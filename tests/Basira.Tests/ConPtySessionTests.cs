using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Basira.Core;
using Xunit;

namespace Basira.Tests;

/// <summary>These run real PowerShell processes through a real pseudoconsole.</summary>
public class ConPtySessionTests
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);

    public static TheoryData<string> AllShells()
    {
        var data = new TheoryData<string> { Shells.WindowsPowerShell };
        if (Shells.PowerShell7 is { } seven) data.Add(seven);
        return data;
    }

    [Fact]
    public void PowerShell7_is_installed() => Assert.NotNull(Shells.PowerShell7);

    [Theory, MemberData(nameof(AllShells))]
    public async Task Runs_a_command_and_reports_the_exit_code(string shell)
    {
        using var run = new Run(shell, "-Command \"Write-Output ('ba' + 'sira'); exit 7\"");
        Assert.Equal(7, await run.Exit.WaitAsync(Timeout));
        Assert.Contains("basira", run.Text);
    }

    [Theory, MemberData(nameof(AllShells))]
    public async Task Accepts_typed_input_resize_and_exit(string shell)
    {
        using var run = new Run(shell, "");
        await run.WaitFor("PS ");
        run.Session.Resize(132, 40);
        run.Type("'w=' + [Console]::WindowWidth\r");
        await run.WaitFor("w=132");
        run.Type("exit 3\r");
        Assert.Equal(3, await run.Exit.WaitAsync(Timeout));
    }

    [Theory, MemberData(nameof(AllShells))]
    public async Task Carries_Arabic_text_both_ways(string shell)
    {
        using var run = new Run(shell, "");
        await run.WaitFor("PS ");
        // Typed Arabic must arrive as the right code points, and printed Arabic must come back intact.
        run.Type("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s='بصيرة'; 'codes=' + (([int[]][char[]]$s) -join ',')\r");
        await run.WaitFor("codes=1576,1589,1610,1585,1577");
        run.Type("'out=' + $s\r");
        await run.WaitFor("out=بصيرة");
    }

    [Theory, MemberData(nameof(AllShells))]
    public async Task Ctrl_C_interrupts_even_if_the_launcher_ignored_it(string shell)
    {
        SetConsoleCtrlHandler(IntPtr.Zero, true); // inherited by children unless the session undoes it
        using var run = new Run(shell, "");
        await run.WaitFor("PS ");
        run.Type("'sleep' + 'ing'; Start-Sleep 600\r");
        await run.WaitFor("sleeping");
        await Task.Delay(500);
        run.Type("\x03");
        await Task.Delay(500);
        run.Type("'inter' + 'rupted'\r");
        await run.WaitFor("interrupted");
    }

    [DllImport("kernel32.dll")]
    private static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);

    [Theory, MemberData(nameof(AllShells))]
    public async Task Runs_native_commands(string shell)
    {
        using var run = new Run(shell, "-Command \"cmd /c echo native-ok\"");
        await run.Exit.WaitAsync(Timeout);
        Assert.Contains("native-ok", run.Text);
    }

    [Fact]
    public async Task Sessions_are_independent_and_dispose_kills_the_process()
    {
        using var first = new Run(Shells.WindowsPowerShell, "");
        using var second = new Run(Shells.WindowsPowerShell, "");
        await first.WaitFor("PS ");
        await second.WaitFor("PS ");

        var process = Process.GetProcessById(first.Session.ProcessId);
        first.Session.Dispose();
        await first.Exit.WaitAsync(Timeout);
        Assert.True(process.WaitForExit(Timeout));

        second.Type("'still-' + 'alive'\r");
        await second.WaitFor("still-alive");
        first.Type("ignored after dispose\r"); // must not throw
        first.Session.Resize(10, 10);
    }

    [Fact]
    public async Task Closing_while_the_shell_is_still_starting_leaves_no_orphan()
    {
        foreach (var delay in new[] { 0, 20, 80, 200 })
        {
            using var run = new Run(Shells.WindowsPowerShell, "");
            var process = Process.GetProcessById(run.Session.ProcessId);
            await Task.Delay(delay);
            run.Session.Dispose();
            Assert.True(process.WaitForExit(Timeout), $"orphan after {delay} ms");
        }
    }

    private sealed class Run : IDisposable
    {
        private readonly MemoryStream _output = new();
        private readonly TaskCompletionSource<int> _exit = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Run(string shell, string arguments)
        {
            Session = new ConPtySession($"\"{shell}\" -NoLogo -NoProfile {arguments}", null, 120, 30,
                data => { lock (_output) _output.Write(data); },
                code => _exit.SetResult(code));
        }

        public ConPtySession Session { get; }
        public Task<int> Exit => _exit.Task;
        public string Text { get { lock (_output) return Encoding.UTF8.GetString(_output.ToArray()); } }
        public void Type(string text) => Session.Write(Encoding.UTF8.GetBytes(text));

        public async Task WaitFor(string expected)
        {
            var clock = Stopwatch.StartNew();
            while (!Text.Contains(expected))
            {
                Assert.True(clock.Elapsed < Timeout, $"Timed out waiting for '{expected}'. Output:\n{Text}");
                await Task.Delay(50);
            }
        }

        public void Dispose() => Session.Dispose();
    }
}
