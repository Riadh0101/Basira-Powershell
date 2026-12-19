using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Basira.Core;

/// <summary>Small JSON documents on disk: atomic writes, and a damaged file is set aside rather than lost.</summary>
public sealed class Store(string directory)
{
    public JsonNode? Load(string name)
    {
        var path = Path.Combine(directory, name + ".json");
        if (!File.Exists(path)) return null;
        try { return JsonNode.Parse(File.ReadAllText(path)); }
        catch (JsonException)
        {
            File.Move(path, path + ".bad", true);
            return null;
        }
    }

    public void Save(string name, string json)
    {
        using (JsonDocument.Parse(json)) { } // never replace a good file with a bad one
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, name + ".json");
        var temporary = path + "." + Environment.ProcessId + ".tmp";
        File.WriteAllText(temporary, json);
        File.Move(temporary, path, true);
    }
}

/// <summary>Removes VT escape sequences from a stream of text for plain-text logs. Keeps state across chunks.</summary>
public sealed class AnsiStripper
{
    private enum State { Text, Escape, Csi, String, StringEscape, Skip }

    private readonly Decoder _decoder = Encoding.UTF8.GetDecoder();
    private State _state;

    public string Strip(byte[] data)
    {
        var chars = new char[data.Length + 4];
        var count = _decoder.GetChars(data, 0, data.Length, chars, 0);
        var text = new StringBuilder(count);
        foreach (var c in chars.AsSpan(0, count))
        {
            switch (_state)
            {
                case State.Text:
                    if (c == '\x1b') _state = State.Escape;
                    else if (c >= ' ' || c is '\n' or '\t') text.Append(c);
                    break;
                case State.Escape:
                    _state = c switch { '[' => State.Csi, ']' or 'P' or '_' or '^' => State.String, '(' or ')' => State.Skip, _ => State.Text };
                    break;
                case State.Csi:
                    if (c is >= '@' and <= '~') _state = State.Text;
                    break;
                case State.String:
                    if (c == '\a') _state = State.Text;
                    else if (c == '\x1b') _state = State.StringEscape;
                    break;
                default: // the second byte of ESC \ , or a charset designator
                    _state = State.Text;
                    break;
            }
        }
        return text.ToString();
    }
}

/// <summary>Editor file access that keeps the file's encoding.</summary>
public static class TextFile
{
    public const long MaxBytes = 10 * 1024 * 1024;

    public static (string Content, string Encoding) Read(string path)
    {
        if (new FileInfo(path).Length > MaxBytes) throw new IOException("The file is larger than 10 MB.");
        var bytes = File.ReadAllBytes(path);
        if (bytes is [0xEF, 0xBB, 0xBF, ..]) return (Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3), "utf8bom");
        if (bytes is [0xFF, 0xFE, ..]) return (Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2), "utf16le");
        if (bytes is [0xFE, 0xFF, ..]) return (Encoding.BigEndianUnicode.GetString(bytes, 2, bytes.Length - 2), "utf16be");
        if (bytes.Contains((byte)0)) throw new IOException("This looks like a binary file.");
        try { return (new UTF8Encoding(false, true).GetString(bytes), "utf8"); }
        catch (DecoderFallbackException) { return (Encoding.Latin1.GetString(bytes), "latin1"); }
    }

    public static void Write(string path, string content, string encoding)
    {
        Encoding target = encoding switch
        {
            "utf8bom" => new UTF8Encoding(true),
            "utf16le" => Encoding.Unicode,
            "utf16be" => Encoding.BigEndianUnicode,
            // Fall back to UTF-8 rather than turn new characters into '?'.
            "latin1" when content.All(c => c <= 0xFF) => Encoding.Latin1,
            _ => new UTF8Encoding(false),
        };
        File.WriteAllText(path, content, target);
    }
}
