using System.Runtime.InteropServices;
using System.Text;
using Basira.Core;
using Xunit;

namespace Basira.Tests;

public class CoreTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("basira-test-").FullName;

    public void Dispose() => Directory.Delete(_folder, true);

    [Theory]
    [InlineData("plain")]
    [InlineData("two words")]
    [InlineData("say \"hi\"")]
    [InlineData(@"C:\dir with space\")]
    [InlineData("a\\\\\"b")]
    [InlineData("")]
    public void Quoting_round_trips_through_Windows_parsing(string argument)
    {
        var parsed = CommandLineToArgvW("x.exe " + Launch.Quote(argument), out var count);
        try
        {
            Assert.Equal(2, count);
            Assert.Equal(argument, Marshal.PtrToStringUni(Marshal.ReadIntPtr(parsed, IntPtr.Size)));
        }
        finally { LocalFree(parsed); }
    }

    [Theory]
    [InlineData("a.ps1", "'a.ps1'")]
    [InlineData("o'brien.ps1", "'o''brien.ps1'")]
    [InlineData("x\u2019; rm y #.ps1", "'x\u2019\u2019; rm y #.ps1'")]
    public void PowerShell_literals_cannot_be_broken_out_of(string value, string expected) =>
        Assert.Equal(expected, Launch.PowerShellLiteral(value));

    [Fact]
    public void Integration_is_only_added_when_the_profile_does_not_choose_what_runs()
    {
        Assert.Contains("-NoExit", Launch.CommandLine(Shells.WindowsPowerShell, "-NoProfile", null));
        Assert.DoesNotContain("-NoExit", Launch.CommandLine(Shells.WindowsPowerShell, "-File x.ps1", null));
        Assert.DoesNotContain("-NoExit", Launch.CommandLine(Shells.WindowsPowerShell, "-c exit", null));
        Assert.DoesNotContain("-NoExit", Launch.CommandLine(@"C:\Windows\System32\cmd.exe", null, "ignored"));
    }

    [Fact]
    public void Store_saves_atomically_and_sets_damaged_files_aside()
    {
        var store = new Store(_folder);
        Assert.Null(store.Load("settings"));
        store.Save("settings", """{"theme":"Nord"}""");
        Assert.ThrowsAny<Exception>(() => store.Save("settings", "{broken"));
        Assert.Equal("Nord", (string?)store.Load("settings")!["theme"]);
        File.WriteAllText(Path.Combine(_folder, "settings.json"), "{broken");
        Assert.Null(store.Load("settings"));
        Assert.True(File.Exists(Path.Combine(_folder, "settings.json.bad")));
    }

    [Fact]
    public void Log_stripper_handles_sequences_split_between_chunks()
    {
        var stripper = new AnsiStripper();
        var bytes = Encoding.UTF8.GetBytes("\x1b[31mred\x1b[0m \x1b]9;9;C:\\x\aبصيرة\r\n");
        var text = string.Concat(bytes.Select(b => stripper.Strip([b])));
        Assert.Equal("red بصيرة\n", text);
    }

    [Theory]
    [InlineData("utf8")]
    [InlineData("utf8bom")]
    [InlineData("utf16le")]
    [InlineData("utf16be")]
    public void Editor_keeps_the_file_encoding(string encoding)
    {
        var path = Path.Combine(_folder, encoding + ".ps1");
        TextFile.Write(path, "Write-Output 'بصيرة é'", encoding);
        var before = File.ReadAllBytes(path);
        var (content, detected) = TextFile.Read(path);
        Assert.Equal((encoding, "Write-Output 'بصيرة é'"), (detected, content));
        TextFile.Write(path, content, detected);
        Assert.Equal(before, File.ReadAllBytes(path));
    }

    [Fact]
    public void Editor_reads_ansi_files_and_rejects_binary_ones()
    {
        var path = Path.Combine(_folder, "a.txt");
        File.WriteAllBytes(path, [0x63, 0x61, 0x66, 0xE9]);
        Assert.Equal(("café", "latin1"), TextFile.Read(path));
        File.WriteAllBytes(path, [0x4D, 0x5A, 0, 0]);
        Assert.Throws<IOException>(() => TextFile.Read(path));
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CommandLineToArgvW(string commandLine, out int count);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);
}
