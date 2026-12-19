using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Text.Json;

namespace Basira.Core;

/// <summary>
/// Owns the terminal processes so they outlive the GUI. One per user (and one per elevation level).
/// The pipe is restricted to the current user at the same elevation by <see cref="PipeOptions.CurrentUserOnly"/>.
/// </summary>
public sealed class Broker(string pipeName, bool keepSessions = true)
{
    private const int ReplayLimit = 2 * 1024 * 1024;
    private const int MaxSessions = 100;

    private readonly ConcurrentDictionary<string, Session> _sessions = new();
    private readonly CancellationTokenSource _stop = new();
    private int _clients;

    /// <summary>Serves until told to shut down, or until idle: no GUI and nothing running.</summary>
    public async Task RunAsync(TimeSpan idle)
    {
        _ = Task.Run(async () =>
        {
            var since = DateTime.UtcNow;
            while (!_stop.IsCancellationRequested)
            {
                await Task.Delay(200);
                if (Volatile.Read(ref _clients) > 0 || _sessions.Values.Any(s => s.ExitCode is null)) since = DateTime.UtcNow;
                else if (DateTime.UtcNow - since > idle) _stop.Cancel();
            }
        });
        try
        {
            while (!_stop.IsCancellationRequested)
            {
                var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                try { await pipe.WaitForConnectionAsync(_stop.Token); }
                catch { pipe.Dispose(); throw; }
                Interlocked.Increment(ref _clients);
                new Thread(() => Serve(pipe)) { IsBackground = true }.Start();
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            _stop.Cancel();
            var processes = _sessions.Values.Select(s => s.Process).OfType<ConPtySession>().ToList();
            foreach (var process in processes) process.Dispose();
            foreach (var process in processes) process.WaitForExit(TimeSpan.FromSeconds(5));
        }
    }

    private void Serve(NamedPipeServerStream pipe)
    {
        var client = new Client(pipe);
        try
        {
            while (Protocol.Read(pipe) is { } message) Handle(client, message);
        }
        catch (Exception error) when (error is IOException or InvalidDataException or JsonException or ObjectDisposedException) { }
        finally
        {
            client.Dispose();
            foreach (var session in _sessions.Values) session.Detach(client);
            if (!keepSessions)
                foreach (var id in _sessions.Keys) Kill(id);
            Interlocked.Decrement(ref _clients);
        }
    }

    private void Handle(Client client, Message message)
    {
        var id = message.Id ?? "";
        switch (message.T)
        {
            case "create" when message.Spec is { } spec && id.Length > 0:
                Create(client, id, spec, message.Cols, message.Rows);
                break;
            case "attach":
                if (_sessions.TryGetValue(id, out var found)) found.Attach(client, message.Cols, message.Rows);
                else client.Send(new("missing", id));
                break;
            case "detach":
                if (_sessions.TryGetValue(id, out var detached)) detached.Detach(client);
                break;
            case "input" when message.Data is { } data:
                if (_sessions.TryGetValue(id, out var target)) target.Process?.Write(data);
                break;
            case "resize":
                if (_sessions.TryGetValue(id, out var sized)) sized.Process?.Resize(message.Cols, message.Rows);
                break;
            case "cwd":
                if (_sessions.TryGetValue(id, out var moved)) moved.Directory = message.Text;
                break;
            case "kill":
                Kill(id);
                break;
            case "list":
                client.Send(new("list", Sessions: _sessions.Select(s => s.Value.Info(s.Key)).ToArray()));
                break;
            case "shutdown":
                _stop.Cancel();
                break;
        }
    }

    private void Create(Client client, string id, LaunchSpec spec, int cols, int rows)
    {
        if (_sessions.ContainsKey(id) || _sessions.Count >= MaxSessions)
        {
            client.Send(new("created", id, Text: "Session limit reached or duplicate id."));
            return;
        }
        var session = new Session(id, spec);
        _sessions[id] = session;
        session.Attach(client, 0, 0);
        try
        {
            session.Start(cols, rows);
        }
        catch (Exception error)
        {
            _sessions.TryRemove(id, out _);
            client.Send(new("created", id, Text: error.Message));
        }
    }

    private void Kill(string id)
    {
        if (_sessions.TryRemove(id, out var session)) session.Process?.Dispose();
    }

    private sealed class Session(string id, LaunchSpec spec)
    {
        private readonly object _gate = new();
        private readonly Queue<byte[]> _replay = new();
        private int _replayBytes;
        private Client? _owner;

        public ConPtySession? Process { get; private set; }
        public int? ExitCode { get; private set; }
        public string? Directory { get; set; } = spec.Directory;

        public void Start(int cols, int rows)
        {
            lock (_gate) // holds back output until "created" has been queued
            {
                Process = new ConPtySession(spec.CommandLine, spec.Directory, cols, rows, OnOutput, OnExit, spec.Environment);
                _owner?.Send(new("created", id, Code: Process.ProcessId));
            }
        }

        public void Attach(Client client, int cols, int rows)
        {
            lock (_gate)
            {
                if (_owner != client) _owner?.Send(new("detached", id));
                _owner = client;
                if (Process is null) return;
                client.Send(new("replay", id, _replay.SelectMany(chunk => chunk).ToArray(), Code: Process.ProcessId));
                if (ExitCode is { } code) client.Send(new("exit", id, Code: code));
                else if (cols > 0) Process.Resize(cols, rows);
            }
        }

        public void Detach(Client client)
        {
            // Not under _gate: the output thread may be blocked on this very client while holding it.
            Interlocked.CompareExchange(ref _owner, null, client);
        }

        public SessionInfo Info(string key) =>
            new(key, Process?.ProcessId ?? 0, spec.Title, Directory, _owner is not null, ExitCode);

        private void OnOutput(byte[] data)
        {
            lock (_gate)
            {
                _replay.Enqueue(data);
                _replayBytes += data.Length;
                while (_replayBytes > ReplayLimit) _replayBytes -= _replay.Dequeue().Length;
                _owner?.Send(new("output", id, data));
            }
        }

        private void OnExit(int code)
        {
            lock (_gate)
            {
                ExitCode = code;
                _owner?.Send(new("exit", id, Code: code));
            }
        }
    }

    /// <summary>Outgoing queue per GUI. Bounded, so a slow GUI slows the shell instead of growing memory.</summary>
    private sealed class Client : IDisposable
    {
        private readonly BlockingCollection<Message> _queue = new(64);
        private readonly CancellationTokenSource _gone = new();
        private readonly NamedPipeServerStream _pipe;

        public Client(NamedPipeServerStream pipe)
        {
            _pipe = pipe;
            new Thread(() =>
            {
                try
                {
                    foreach (var message in _queue.GetConsumingEnumerable(_gone.Token)) Protocol.Write(_pipe, message);
                }
                catch (Exception error) when (error is IOException or OperationCanceledException or ObjectDisposedException) { }
                _gone.Cancel();
            }) { IsBackground = true }.Start();
        }

        public void Send(Message message)
        {
            try { _queue.Add(message, _gone.Token); }
            catch (OperationCanceledException) { } // GUI left; output stays in the replay buffer
        }

        public void Dispose()
        {
            _gone.Cancel();
            _pipe.Dispose();
        }
    }
}
