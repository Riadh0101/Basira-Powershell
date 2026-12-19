using System.Text;

namespace Basira.Core;

public static class Launch
{
    // Reports the working directory (OSC 9;9) and each finished command (OSC 7701) without replacing the user's prompt.
    // No double quotes allowed in here.
    private const string Integration =
        "$global:__bp=$function:prompt;$global:__bh=0;function global:prompt{$h=Get-History -Count 1;$o=& $global:__bp;" +
        "if($h -and $h.Id -ne $global:__bh){$global:__bh=$h.Id;[Console]::Write([string][char]27+']7701;'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($h.CommandLine))+[char]7)};" +
        "if($PWD.Provider.Name -eq 'FileSystem'){[Console]::Write([string][char]27+']9;9;'+$PWD.ProviderPath+[char]7)};$o}";

    public static bool IsPowerShell(string executable) =>
        Path.GetFileNameWithoutExtension(executable).ToLowerInvariant() is "pwsh" or "powershell";

    public static string CommandLine(string executable, string? arguments, string? startupCommand)
    {
        var line = new StringBuilder(Quote(executable));
        if (!string.IsNullOrWhiteSpace(arguments)) line.Append(' ').Append(arguments.Trim());
        if (!IsPowerShell(executable)) return line.ToString();

        // If the profile's own arguments already choose what to run, leave them alone.
        var runsSomething = (arguments ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries)
            .Any(a => a.Length > 1 && a[0] is '-' or '/' &&
                      new[] { "command", "file", "encodedcommand", "noninteractive" }.Any(n => n.StartsWith(a[1..], StringComparison.OrdinalIgnoreCase)));
        if (runsSomething) return line.ToString();

        var script = string.IsNullOrWhiteSpace(startupCommand) ? Integration : Integration + ";" + startupCommand;
        return line.Append(" -NoLogo -NoExit -Command ").Append(Quote(script)).ToString();
    }

    /// <summary>Quotes one argument the way CommandLineToArgvW reads it back.</summary>
    public static string Quote(string argument)
    {
        var result = new StringBuilder("\"");
        var slashes = 0;
        foreach (var c in argument)
        {
            if (c == '\\') { slashes++; continue; }
            result.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    /// <summary>A PowerShell single-quoted literal. PowerShell also treats curly quotes as quote characters.</summary>
    public static string PowerShellLiteral(string value)
    {
        var result = new StringBuilder("'");
        foreach (var c in value)
        {
            result.Append(c);
            if (c is '\'' or '\u2018' or '\u2019' or '\u201A' or '\u201B') result.Append(c);
        }
        return result.Append('\'').ToString();
    }
}
