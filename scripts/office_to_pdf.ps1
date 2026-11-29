param(
  [Parameter(Mandatory=$true)][string]$InputPath,
  [Parameter(Mandatory=$true)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$inFull = [System.IO.Path]::GetFullPath($InputPath)
$outFull = [System.IO.Path]::GetFullPath($OutputPath)
$outDir = [System.IO.Path]::GetDirectoryName($outFull)
if (-not (Test-Path $outDir)) {
  New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}
if (-not (Test-Path $inFull)) {
  throw "Input file not found: $inFull"
}

$ext = [System.IO.Path]::GetExtension($inFull).ToLowerInvariant()

function Convert-WordToPdf([string]$src, [string]$dst) {
  $lastErr = $null
  foreach ($prog in @('Word.Application', 'KWPS.Application')) {
    $app = $null
    $doc = $null
    try {
      $app = New-Object -ComObject $prog
      try { $app.Visible = $false } catch {}
      try { $app.DisplayAlerts = 0 } catch {}
      # ReadOnly=$true, AddToRecentFiles=$false
      $doc = $app.Documents.Open($src, $false, $true, $false)
      # 17 = wdExportFormatPDF
      $doc.ExportAsFixedFormat($dst, 17)
      if (Test-Path $dst) {
        Write-Output "OK:$prog"
        return
      }
    } catch {
      $lastErr = "$prog failed: $($_.Exception.Message)"
    } finally {
      if ($doc -ne $null) {
        try { $doc.Close($false) } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) } catch {}
      }
      if ($app -ne $null) {
        try { $app.Quit() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
      }
      [GC]::Collect()
      [GC]::WaitForPendingFinalizers()
    }
  }
  throw "Word conversion failed. Last error: $lastErr"
}

function Convert-PptToPdf([string]$src, [string]$dst) {
  $lastErr = $null
  foreach ($prog in @('PowerPoint.Application', 'KWPP.Application')) {
    $app = $null
    $pres = $null
    try {
      $app = New-Object -ComObject $prog
      try { $app.DisplayAlerts = 1 } catch {}
      # ReadOnly=-1 (msoTrue), Untitled=0 (msoFalse), WithWindow=0 (msoFalse)
      $pres = $app.Presentations.Open($src, -1, 0, 0)
      # 32 = ppSaveAsPDF
      $pres.SaveAs($dst, 32)
      if (Test-Path $dst) {
        Write-Output "OK:$prog"
        return
      }
    } catch {
      $lastErr = "$prog failed: $($_.Exception.Message)"
    } finally {
      if ($pres -ne $null) {
        try { $pres.Close() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($pres) } catch {}
      }
      if ($app -ne $null) {
        try { $app.Quit() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
      }
      [GC]::Collect()
      [GC]::WaitForPendingFinalizers()
    }
  }
  throw "PowerPoint conversion failed. Last error: $lastErr"
}

if ($ext -in @('.docx', '.doc', '.rtf')) {
  Convert-WordToPdf -src $inFull -dst $outFull
} elseif ($ext -in @('.pptx', '.ppt')) {
  Convert-PptToPdf -src $inFull -dst $outFull
} else {
  throw "Unsupported Office extension: $ext"
}
