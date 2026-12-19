using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Text.Json;

namespace Basira.Core;

/// <summary>GUI side of the broker pipe.</summary>
public sealed class BrokerClient : IDisposable
{
    private readonly NamedPipeClientStream _pipe;
    private readonly BlockingCollection<Message> _outgoing = new();
    private Thread _sender = null!;
    private volatile bool _disposed;

    private BrokerClient(NamedPipeClientStream pipe) => _pipe = pipe;

    /// <summary>Null when no broker is listening. Handlers run on a background thread.</summary>
    public static BrokerClient? TryConnect(string pipeName, int milliseconds, Action<Message> onMessage, Action onLost)
    {
        var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        try { pipe.Connect(milliseconds); }
        catch (Exception error) when (error is TimeoutException or IOException or UnauthorizedAccessException)
        {
            pipe.Dispose();
            return null;
        }

        var client = new BrokerClient(pipe);
        new Thread(() =>
        {
            try
            {
                while (Protocol.Read(pipe) is { } message) onMessage(message);
            }
            catch (Exception error) when (error is IOException or InvalidDataException or JsonException or ObjectDisposedException or OperationCanceledException) { }
            if (!client._disposed) onLost();
        }) { IsBackground = true }.Start();
        client._sender = new Thread(() =>
        {
            try
            {
                foreach (var message in client._outgoing.GetConsumingEnumerable()) Protocol.Write(pipe, message);
            }
            catch (Exception error) when (error is IOException or ObjectDisposedException) { }
        }) { IsBackground = true };
        client._sender.Start();
        return client;
    }

    public void Send(Message message)
    {
        if (!_outgoing.IsAddingCompleted) _outgoing.Add(message);
    }

    public void Dispose()
    {
        _disposed = true;
        _outgoing.CompleteAdding();
        // Let queued detach/kill messages leave before the pipe closes.
        _sender.Join(TimeSpan.FromSeconds(2));
        _pipe.Dispose();
    }
}
