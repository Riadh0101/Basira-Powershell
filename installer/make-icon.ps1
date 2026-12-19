# Regenerates src/Basira.App/app.ico (a 256 px PNG inside an .ico container).
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object Drawing.Bitmap 256, 256
$g = [Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.Clear([Drawing.Color]::FromArgb(255, 27, 30, 43))
$pen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(255, 122, 162, 247)), 28
$pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
$g.DrawLines($pen, [Drawing.Point[]]@((New-Object Drawing.Point 52, 70), (New-Object Drawing.Point 116, 128), (New-Object Drawing.Point 52, 186)))
$g.DrawLine($pen, 140, 192, 208, 192)
$png = New-Object IO.MemoryStream
$bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
$out = New-Object IO.MemoryStream
$w = New-Object IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
$w.Write($png.ToArray())
[IO.File]::WriteAllBytes((Join-Path $PSScriptRoot '..\src\Basira.App\app.ico'), $out.ToArray())
