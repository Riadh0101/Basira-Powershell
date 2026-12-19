using System.Collections.Concurrent;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Basira.Core;

/// <summary>One real console process attached to its own Windows pseudoconsole (ConPTY).</summary>
public sealed class ConPtySession : IDisposable
{
    private readonly object _gate = new();
    private readonly BlockingCollection<byte[]> _input = new();
    private readonly FileStream _writer;
    private readonly FileStream _reader;
    private readonly IntPtr _process;
    private readonly ManualResetEventSlim _ended = new();
    private volatile bool _closed;
    private IntPtr _console;

    public int ProcessId { get; }

    /// <param name="onOutput">Raw UTF-8/VT bytes, called on a background thread. Blocking it pauses the child.</param>
    /// <param name="onExit">Exit code, called once on a background thread after all output was delivered.</param>
    public ConPtySession(string commandLine, string? workingDirectory, int columns, int rows,
        Action<byte[]> onOutput, Action<int> onExit, IReadOnlyDictionary<string, string>? environment = null)
    {
        SafeFileHandle inputRead, inputWrite, outputRead, outputWrite;
        Check(CreatePipe(out inputRead, out inputWrite, IntPtr.Zero, 0));
        Check(CreatePipe(out outputRead, out outputWrite, IntPtr.Zero, 0));

        var hr = CreatePseudoConsole(Size(columns, rows), inputRead, outputWrite, 0, out _console);
        if (hr != 0) Marshal.ThrowExceptionForHR(hr);

        var attributes = IntPtr.Zero;
        var block = environment is null ? IntPtr.Zero : Marshal.StringToHGlobalUni(EnvironmentBlock(environment));
        try
        {
            var size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            attributes = Marshal.AllocHGlobal(size);
            Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size));
            Check(UpdateProcThreadAttribute(attributes, 0, PseudoConsoleAttribute, _console, IntPtr.Size, IntPtr.Zero, IntPtr.Zero));

            var startup = new STARTUPINFOEX { lpAttributeList = attributes };
            startup.StartupInfo.cb = Marshal.SizeOf<STARTUPINFOEX>();
            // Null std handles: otherwise a parent with redirected stdio leaks it into the child.
            startup.StartupInfo.dwFlags = UseStdHandles;

            // CreateProcessW may modify the command line buffer, so pass a writable copy.
            var buffer = (commandLine + '\0').ToCharArray();
            // An "ignore Ctrl+C" flag in our own process would be inherited, leaving the shell uninterruptible.
            SetConsoleCtrlHandler(IntPtr.Zero, false);
            Check(CreateProcess(null, buffer, IntPtr.Zero, IntPtr.Zero, false, ExtendedStartupInfoPresent | UnicodeEnvironment,
                block, workingDirectory, ref startup, out var info));
            CloseHandle(info.hThread);
            _process = info.hProcess;
            ProcessId = info.dwProcessId;
        }
        catch
        {
            ClosePseudoConsole(_console);
            inputWrite.Dispose();
            outputRead.Dispose();
            throw;
        }
        finally
        {
            inputRead.Dispose();
            outputWrite.Dispose();
            Marshal.FreeHGlobal(block);
            if (attributes != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(attributes);
                Marshal.FreeHGlobal(attributes);
            }
        }

        _writer = new FileStream(inputWrite, FileAccess.Write, 1);
        _reader = new FileStream(outputRead, FileAccess.Read, 1);

        var reader = Background(() => ReadLoop(onOutput));
        Background(WriteLoop);
        Background(() =>
        {
            // A shell still starting up misses the console close event and would live on; end it after a grace period.
            var closedFor = 0;
            while (WaitForSingleObject(_process, 200) == TimedOut)
                if (_closed && (closedFor += 200) >= 3000) TerminateProcess(_process, 1);
            GetExitCodeProcess(_process, out var code);
            Close();           // flushes remaining output, then ends the read loop
            reader.Join();
            CloseHandle(_process);
            _reader.Dispose();
            _ended.Set();
            onExit((int)code);
        });
    }

    /// <summary>Queues keyboard input; never blocks the caller.</summary>
    public void Write(byte[] data)
    {
        lock (_gate)
            if (!_input.IsAddingCompleted) _input.Add(data);
    }

    public void Resize(int columns, int rows)
    {
        lock (_gate)
            if (_console != IntPtr.Zero) ResizePseudoConsole(_console, Size(columns, rows));
    }

    /// <summary>Ends the session and the processes attached to its console.</summary>
    public void Dispose()
    {
        _closed = true;
        Close();
    }

    /// <summary>True once the process has ended. Call before this program itself exits.</summary>
    public bool WaitForExit(TimeSpan timeout) => _ended.Wait(timeout);

    private void Close()
    {
        IntPtr console;
        lock (_gate)
        {
            console = _console;
            _console = IntPtr.Zero;
            _input.CompleteAdding();
        }
        // Outside the lock: on older Windows this blocks until the output pipe is drained.
        if (console != IntPtr.Zero) ClosePseudoConsole(console);
    }

    private void ReadLoop(Action<byte[]> onOutput)
    {
        var buffer = new byte[16 * 1024];
        try
        {
            int read;
            while ((read = _reader.Read(buffer, 0, buffer.Length)) > 0)
                onOutput(buffer[..read]);
        }
        catch (IOException) { } // pipe broken: the console is gone
    }

    private void WriteLoop()
    {
        try
        {
            foreach (var data in _input.GetConsumingEnumerable())
                _writer.Write(data);
        }
        catch (IOException) { } // child exited while input was pending
        finally { _writer.Dispose(); }
    }

    private static string EnvironmentBlock(IReadOnlyDictionary<string, string> variables) =>
        string.Concat(variables.OrderBy(v => v.Key, StringComparer.OrdinalIgnoreCase).Select(v => $"{v.Key}={v.Value}\0")) + "\0";

    private static Thread Background(ThreadStart work)
    {
        var thread = new Thread(work) { IsBackground = true };
        thread.Start();
        return thread;
    }

    private static COORD Size(int columns, int rows) =>
        new() { X = (short)Math.Clamp(columns, 1, short.MaxValue), Y = (short)Math.Clamp(rows, 1, short.MaxValue) };

    private static void Check(bool ok)
    {
        if (!ok) throw new Win32Exception();
    }

    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const uint UnicodeEnvironment = 0x400;
    private const int UseStdHandles = 0x100;
    private const uint TimedOut = 0x102;
    private static readonly IntPtr PseudoConsoleAttribute = 0x00020016;

    [StructLayout(LayoutKind.Sequential)]
    private struct COORD { public short X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr attributes, int size);

    [DllImport("kernel32.dll")]
    private static extern int CreatePseudoConsole(COORD size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr console);

    [DllImport("kernel32.dll")]
    private static extern int ResizePseudoConsole(IntPtr console, COORD size);

    [DllImport("kernel32.dll")]
    private static extern void ClosePseudoConsole(IntPtr console);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);

    [DllImport("kernel32.dll", EntryPoint = "CreateProcessW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string? application, [In, Out] char[] commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string? directory,
        ref STARTUPINFOEX startup, out PROCESS_INFORMATION information);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
}
