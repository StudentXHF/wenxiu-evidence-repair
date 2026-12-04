param(
    [Parameter(Mandatory = $true)][string]$ManifestPath,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)

# Offline Windows speech only. Narration is text, never SSML or shell code.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Speech

$manifestFile = (Resolve-Path -LiteralPath $ManifestPath).Path
$manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.schemaVersion -ne 1 -or @($manifest.scenes).Count -lt 1) {
    throw 'Invalid demo manifest.'
}
$destination = [System.IO.Path]::GetFullPath($OutputDirectory)
[System.IO.Directory]::CreateDirectory($destination) | Out-Null
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voiceName = [string]$manifest.voice
    $installed = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name })
    if ($installed -notcontains $voiceName) {
        throw ('Requested local speech voice is unavailable: ' + $voiceName + '. Installed: ' + ($installed -join ', '))
    }
    $speaker.SelectVoice($voiceName)
    $rate = [int]$manifest.speechRate
    if ($rate -lt -3 -or $rate -gt 3) { throw 'speechRate must be between -3 and 3.' }
    $speaker.Rate = $rate
    $speaker.Volume = 100
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo -ArgumentList 24000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
    $records = @()
    $index = 0
    foreach ($scene in @($manifest.scenes)) {
        $index += 1
        $narration = [string]$scene.narration
        if ([string]::IsNullOrWhiteSpace($narration)) { throw ('Empty narration in scene ' + $index) }
        $name = 'speech-{0:D3}.wav' -f $index
        $waveFile = [System.IO.Path]::Combine($destination, $name)
        $speaker.SetOutputToWaveFile($waveFile, $format)
        $speaker.Speak($narration)
        $speaker.SetOutputToNull()
        if ((Get-Item -LiteralPath $waveFile).Length -le 44) { throw ('Empty WAV: ' + $name) }
        $records += [pscustomobject]@{ number = $index; file = $name; voice = $voiceName }
        Write-Host ('Synthesized local narration ' + $index + '/' + @($manifest.scenes).Count)
    }
    [pscustomobject]@{ engine = 'Windows System.Speech'; voice = $voiceName; speechRate = $rate; scenes = $records } |
        ConvertTo-Json -Depth 5 |
        Set-Content -LiteralPath ([System.IO.Path]::Combine($destination, 'synthesis.json')) -Encoding UTF8
}
finally {
    $speaker.Dispose()
}
