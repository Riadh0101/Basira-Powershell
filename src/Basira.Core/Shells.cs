namespace Basira.Core;

public static class Shells
{
    public static string WindowsPowerShell { get; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");

    /// <summary>Full path of PowerShell 7, or null. Full paths only, so nothing in the current directory can be picked up.</summary>
    public static string? PowerShell7 { get; } = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"PowerShell\7"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\WindowsApps"),
        }
        .Select(directory => Path.Combine(directory, "pwsh.exe"))
        .FirstOrDefault(File.Exists);
}
