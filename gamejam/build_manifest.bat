@echo off
rem ---------------------------------------------------------------------------
rem  Builds manifest.json for the Game Jam Guide page (gamejam.html).
rem
rem  Put this file in the vault folder, next to your notes, and double-click it.
rem  It scans this folder and every subfolder, then writes manifest.json here:
rem    - every .md note, with its tags (frontmatter "tags:" and inline #tags)
rem    - every other file (images etc.) so ![[picture.png]] embeds can be found
rem  Run it again whenever you add, rename, move or retag notes.
rem  Notes tagged #recommended show up in the Recommended box on the page.
rem
rem  Needs nothing but Windows (it uses the PowerShell that comes with it).
rem ---------------------------------------------------------------------------
setlocal
set "GJ_SELF=%~f0"
set "GJ_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c=[IO.File]::ReadAllText($env:GJ_SELF); $i=$c.LastIndexOf(([string][char]10)+'#PS-START',[StringComparison]::Ordinal); Invoke-Expression $c.Substring($i+1)"
if errorlevel 1 echo.& echo Something went wrong, manifest.json was not updated.
echo.
pause
exit /b
#PS-START
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $env:GJ_DIR).ProviderPath.TrimEnd('\')
$skipDirs = @('.obsidian', '.git', '.trash', 'node_modules')
$nl = "`n"

function Clean([string]$t) {
  return $t.Trim().Trim([char]39, [char]34).TrimStart('#').Trim()
}

function FrontmatterTags([string]$block) {
  $tags = New-Object System.Collections.Generic.List[string]
  $lines = $block -split "`n"
  $i = 0
  while ($i -lt $lines.Count) {
    $m = [regex]::Match($lines[$i], '^tags?\s*:\s*(.*)$', 'IgnoreCase')
    $i++
    if (-not $m.Success) { continue }
    $value = $m.Groups[1].Value.Trim()
    if ($value) {
      foreach ($t in ($value.Trim('[', ']') -split '[,\s]+')) { if ($t) { $tags.Add($t) } }
    } else {
      while ($i -lt $lines.Count) {
        $item = [regex]::Match($lines[$i], '^\s*-\s*(.+?)\s*$')
        if (-not $item.Success) { break }
        $tags.Add($item.Groups[1].Value)
        $i++
      }
    }
  }
  return $tags.ToArray()
}

function NoteTags([string]$text) {
  $tags = New-Object System.Collections.Generic.List[string]
  $fm = [regex]::Match($text, '\A\uFEFF?---[ \t]*\n(.*?)\n---[ \t]*(?:\n|\z)', 'Singleline')
  if ($fm.Success) {
    foreach ($t in @(FrontmatterTags $fm.Groups[1].Value)) { $tags.Add($t) }
    $text = $text.Substring($fm.Length)
  }
  $text = [regex]::Replace($text, '<!--.*?-->', '', 'Singleline')
  $text = [regex]::Replace($text, '^[ \t]*(```|~~~).*?^[ \t]*\1[ \t]*$', '', 'Singleline,Multiline')
  $text = [regex]::Replace($text, '`[^`\n]*`', '')
  foreach ($m in [regex]::Matches($text, '(?<![\w/#&(\[])#([\w/-]+)')) {
    $t = $m.Groups[1].Value
    if ($t -match '[^\W\d]') { $tags.Add($t) }
  }
  $seen = @{}
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($t in $tags) {
    $c = Clean $t
    if ($c -and -not $seen.ContainsKey($c.ToLowerInvariant())) {
      $seen[$c.ToLowerInvariant()] = 1
      $out.Add($c)
    }
  }
  return $out.ToArray()
}

function J([string]$s) {
  $s = $s.Replace('\', '\\').Replace('"', '\"').Replace("`r", '\r').Replace("`n", '\n').Replace("`t", '\t')
  return '"' + $s + '"'
}

$entries = Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {
  [pscustomobject]@{ Full = $_.FullName; Rel = $_.FullName.Substring($root.Length + 1).Replace('\', '/') }
} | Sort-Object { $_.Rel.ToLowerInvariant() }

$notes = New-Object System.Collections.Generic.List[object]
$files = New-Object System.Collections.Generic.List[string]
foreach ($e in $entries) {
  $skip = $false
  foreach ($part in $e.Rel.Split('/')) {
    if ($part.StartsWith('.') -or ($skipDirs -contains $part)) { $skip = $true }
  }
  if ($skip -or $e.Rel -eq 'manifest.json' -or $e.Rel -match '\.(bat|cmd|ps1)$') { continue }
  if ($e.Rel -match '\.md$') {
    $text = [IO.File]::ReadAllText($e.Full) -replace "`r`n", "`n"
    $notes.Add([pscustomobject]@{ Path = $e.Rel; Tags = @(NoteTags $text) })
  } else {
    $files.Add($e.Rel)
  }
}

$noteJson = @()
foreach ($n in $notes) {
  if ($n.Tags.Count -gt 0) {
    $tagJson = '[' + $nl + '        ' + (($n.Tags | ForEach-Object { J $_ }) -join (',' + $nl + '        ')) + $nl + '      ]'
  } else {
    $tagJson = '[]'
  }
  $noteJson += '    {' + $nl + '      "path": ' + (J $n.Path) + ',' + $nl + '      "tags": ' + $tagJson + $nl + '    }'
}
if ($noteJson.Count -gt 0) { $notesBlock = '[' + $nl + ($noteJson -join (',' + $nl)) + $nl + '  ]' } else { $notesBlock = '[]' }
if ($files.Count -gt 0) { $filesBlock = '[' + $nl + '    ' + (($files | ForEach-Object { J $_ }) -join (',' + $nl + '    ')) + $nl + '  ]' } else { $filesBlock = '[]' }
$json = '{' + $nl + '  "notes": ' + $notesBlock + ',' + $nl + '  "files": ' + $filesBlock + $nl + '}' + $nl

$outPath = Join-Path $root 'manifest.json'
[IO.File]::WriteAllText($outPath, $json, (New-Object System.Text.UTF8Encoding($false)))
$rec = @($notes | Where-Object { $_.Tags -contains 'recommended' }).Count
Write-Host ('Wrote {0}: {1} notes ({2} recommended), {3} other files' -f $outPath, $notes.Count, $rec, $files.Count)
