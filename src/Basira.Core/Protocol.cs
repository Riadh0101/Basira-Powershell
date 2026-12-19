using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Basira.Core;

/// <summary>What to start. The GUI resolves profiles into this; the broker only runs it.</summary>
public sealed record LaunchSpec(string CommandLine, string? Directory, Dictionary<string, string>? Environment, string Title);

public sealed record SessionInfo(string Id, int Pid, string Title, string? Directory, bool Attached, int? ExitCode);

/// <summary>One frame between GUI and broker; unused members are omitted.</summary>
public sealed record Message(
    string T,
    string? Id = null,
    byte[]? Data = null,
    int Cols = 0,
    int Rows = 0,
    int Code = 0,
    string? Text = null,
    LaunchSpec? Spec = null,
    SessionInfo[]? Sessions = null);

public static class Protocol
{
    private const int MaxFrame = 8 * 1024 * 1024;

    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault,
    };

    public static void Write(Stream stream, Message message)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(message, Options);
        var frame = new byte[body.Length + 4];
        BinaryPrimitives.WriteInt32LittleEndian(frame, body.Length);
        body.CopyTo(frame, 4);
        stream.Write(frame);
    }

    /// <summary>Null when the other side is gone.</summary>
    public static Message? Read(Stream stream)
    {
        Span<byte> header = stackalloc byte[4];
        if (stream.ReadAtLeast(header, 4, false) < 4) return null;
        var length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length is <= 0 or > MaxFrame) throw new InvalidDataException("Bad frame length.");
        var body = new byte[length];
        if (stream.ReadAtLeast(body, length, false) < length) return null;
        return JsonSerializer.Deserialize<Message>(body, Options) ?? throw new InvalidDataException("Empty frame.");
    }
}
