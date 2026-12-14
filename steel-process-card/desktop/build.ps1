$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$dir = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$exe = Join-Path $dir 'SteelCardAssistant.exe'
$icon = Join-Path $dir 'brand.ico'
$logo = Join-Path $PSScriptRoot 'brand.png'
$bitmap = [Drawing.Bitmap]::new($logo)
$sizes = @(16,20,24,32,40,48,64,128,256)
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    foreach ($size in $sizes) {
        $frame = [Drawing.Bitmap]::new($size,$size)
        $graphics = [Drawing.Graphics]::FromImage($frame)
        $png = [IO.MemoryStream]::new()
        try {
            $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
            $height = [int]($size * $bitmap.Height / $bitmap.Width)
            $graphics.DrawImage($bitmap,0,[int](($size-$height)/2),$size,$height)
            $frame.Save($png,[Drawing.Imaging.ImageFormat]::Png)
            $writer.Write([byte]($size % 256))
            $writer.Write([byte]($size % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$png.Length)
            $writer.Write([uint32]$offset)
            $position = $writer.BaseStream.Position
            $writer.BaseStream.Position = $offset
            $writer.Write($png.ToArray())
            $offset += $png.Length
            $writer.BaseStream.Position = $position
        } finally { $png.Dispose(); $graphics.Dispose(); $frame.Dispose() }
    }
} finally { $writer.Dispose(); $bitmap.Dispose() }
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 /optimize+ /nowarn:0649 "/resource:$logo,brand.png" "/out:$exe" "/win32icon:$icon" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.Web.Extensions.dll /r:System.Net.Http.dll (Join-Path $PSScriptRoot 'Assistant.cs')
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
$test = Start-Process -FilePath $exe -ArgumentList '--test' -WindowStyle Hidden -Wait -PassThru
if ($test.ExitCode -ne 0) { throw "Test failed: $($test.ExitCode)" }
$setup = Join-Path $dir 'SteelCardAssistant-Setup-1.1.1.exe'
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 /optimize+ "/out:$setup" "/win32icon:$icon" "/resource:$icon,brand.ico" "/resource:$exe,SteelCardAssistant.exe" /r:System.Windows.Forms.dll /r:Microsoft.CSharp.dll (Join-Path $PSScriptRoot 'Setup.cs')
if ($LASTEXITCODE -ne 0) { throw 'Installer build failed' }
$test = Start-Process -FilePath $setup -ArgumentList '--test' -WindowStyle Hidden -Wait -PassThru
if ($test.ExitCode -ne 0) { throw 'Installer payload test failed' }
Write-Output "Self-test passed: $setup"
