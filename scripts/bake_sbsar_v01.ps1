#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)][string[]]$InputPath,
    [string]$RendererPath,
    [ValidateSet(256,512,1024,2048)][int]$Resolution = 1024,
    [string]$Graph
)

$ErrorActionPreference = 'Stop'
if (!$RendererPath) {
    $command = Get-Command sbsrender.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { $RendererPath = $command.Source }
    else {
        $RendererPath = Get-PSDrive -PSProvider FileSystem | ForEach-Object {
            Join-Path $_.Root 'Program Files\Adobe\Adobe Substance 3D Designer\sbsrender.exe'
        } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    }
}
if (!$RendererPath -or !(Test-Path -LiteralPath $RendererPath -PathType Leaf)) {
    throw '请用 -RendererPath 指定已安装的 Adobe sbsrender.exe 完整路径。'
}

$archives = @(foreach ($path in $InputPath) {
    $item = Get-Item -LiteralPath $path
    if ($item.PSIsContainer) { Get-ChildItem -LiteralPath $item.FullName -File -Filter '*.sbsar' }
    elseif ($item.Extension -ieq '.sbsar') { $item }
    else { throw "需要 .sbsar 文件或目录：$path" }
})
if (!$archives.Count) { throw '所选目录中没有 .sbsar 文件。' }
$usages = @{ basecolor='basecolor'; diffuse='diffuse'; normal='normal'; roughness='roughness';
    metallic='metallic'; ambientocclusion='ao'; emissive='emissive' }
foreach ($archive in $archives) {
    $metadata = & $RendererPath info --input $archive.FullName
    if ($LASTEXITCODE -ne 0) { throw "读取失败：$($archive.FullName)" }
    $graphs = @{}
    $selectedGraph = $null
    foreach ($line in $metadata) {
        if ($line -match '^GRAPH-URL\s+(.+?)\s*$') {
            $selectedGraph = $Matches[1]
            $graphs[$selectedGraph] = @{}
        }
        elseif ($selectedGraph -and $line -match '^\s+OUTPUT\s+([A-Za-z0-9_-]+)\s+(\S+)') {
            $node = $Matches[1]
            $channel = $usages[$Matches[2]]
            if ($channel) { $graphs[$selectedGraph][$channel] = $node }
        }
    }
    if ($Graph) { $selectedGraph = $Graph }
    elseif ($graphs.Count -ne 1) {
        throw "请使用 -Graph 选择一个图：$($graphs.Keys -join ', ')"
    }
    if (!$selectedGraph -or !$graphs.ContainsKey($selectedGraph)) { throw '找不到指定的材质图。' }
    $channels = $graphs[$selectedGraph]
    if ($channels.ContainsKey('basecolor')) { $channels.Remove('diffuse') }
    if (!$channels.Count) { throw '材质图中没有可识别的 PBR 输出。' }

    $destinations = @{}
    foreach ($channel in $channels.Keys) {
        $target = Join-Path $archive.DirectoryName ("{0}_{1}.png" -f $archive.BaseName,$channel)
        if (Test-Path -LiteralPath $target) { throw "输出文件已存在：$target" }
        $destinations[$channel] = $target
    }
    # Stage in a new sibling directory for same-volume, non-overwriting moves.
    $stage = Join-Path $archive.DirectoryName ('.prism-bake-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
    try {
        $exp = [int][Math]::Log($Resolution, 2)
        $arguments = @('render','--engine','sse2','--input',$archive.FullName,'--input-graph',$selectedGraph,
            '--set-value',('$outputsize@' + "$exp,$exp"),'--output-format','png','--output-bit-depth','8',
            '--output-path',$stage,'--output-name','{outputNodeName}','--no-report')
        foreach ($node in $channels.Values) { $arguments += @('--input-graph-output', $node) }
        & $RendererPath @arguments
        if ($LASTEXITCODE -ne 0) { throw "烘焙失败：$($archive.Name)" }
        # Disabled outputs may be omitted by the engine. Only publish actual images.
        $count = 0
        foreach ($channel in $channels.Keys) {
            $rendered = Join-Path $stage ($channels[$channel] + '.png')
            if (Test-Path -LiteralPath $rendered -PathType Leaf) {
                [IO.File]::Move($rendered, $destinations[$channel])
                Write-Output $destinations[$channel]
                $count++
            }
        }
        if (!$count) { throw "所选图没有生成 PNG：$($archive.Name)" }
    }
    finally {
        foreach ($node in $channels.Values) {
            $stagedFile = Join-Path $stage ($node + '.png')
            if (Test-Path -LiteralPath $stagedFile -PathType Leaf) { Remove-Item -LiteralPath $stagedFile }
        }
        [IO.Directory]::Delete($stage, $false)
    }
}
