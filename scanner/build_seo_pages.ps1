<#
.SYNOPSIS
    파킹맵(ParkingMap) 금액대별 SEO 랜딩 페이지(/calc/*.html) + sitemap.xml + robots.txt 자동 생성기
.DESCRIPTION
    data/products.json, data/etfs.json, site.config.json을 읽어
    500만~3억 원 8개 금액대별 정적 HTML 페이지(구간금리 최적 배분, 단일 통장 TOP 10, 파킹형 ETF·ISA 비교)를
    사전 렌더링(Pre-render)하고 sitemap.xml, robots.txt를 최신화합니다.
#>
$ErrorActionPreference = 'Stop'

$root       = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root 'site.config.json'
$prodPath   = Join-Path $root 'data\products.json'
$etfPath    = Join-Path $root 'data\etfs.json'
$calcDir    = Join-Path $root 'calc'
$utf8NoBom  = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $calcDir)) { New-Item -ItemType Directory -Path $calcDir | Out-Null }

$cfg      = ([System.IO.File]::ReadAllText($configPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
$prodData = ([System.IO.File]::ReadAllText($prodPath,   [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
$etfData  = ([System.IO.File]::ReadAllText($etfPath,    [System.Text.Encoding]::UTF8)) | ConvertFrom-Json

$siteUrl   = $cfg.siteUrl.TrimEnd('/')
$taxRate   = [double]$prodData.meta.taxRateStandard
$protLimit = [double]$prodData.meta.depositProtectionLimit
$updatedAt = $prodData.meta.updatedAt
$dateYmd   = if ($updatedAt.Length -ge 10) { $updatedAt.Substring(0, 10) } else { (Get-Date).ToString('yyyy-MM-dd') }
$dateDot   = $dateYmd.Replace('-', '.')
$yearStr   = $dateYmd.Substring(0, 4)

function Esc([string]$s) {
    if ($null -eq $s) { return '' }
    return [System.Net.WebUtility]::HtmlEncode($s)
}

function FmtWon([double]$n) {
    return ([math]::Round($n)).ToString('N0') + '원'
}

function FmtKrAmt([double]$n) {
    $v = [long][math]::Round($n)
    if ($v -eq 0) { return '0원' }
    $eok  = [math]::Floor($v / 100000000)
    $man  = [math]::Floor(($v % 100000000) / 10000)
    $rest = $v % 10000
    $parts = @()
    if ($eok -gt 0) { $parts += ($eok.ToString('N0') + '억') }
    if ($man -gt 0) { $parts += ($man.ToString('N0') + '만') }
    if ($rest -gt 0 -and $eok -eq 0) { $parts += $rest.ToString('N0') }
    return ($parts -join ' ') + '원'
}

function Get-CompoundFactor([double]$ratePct, [string]$cycle) {
    $r = $ratePct / 100.0
    if ($r -le 0) { return 0.0 }
    switch ($cycle) {
        'daily'     { return [math]::Pow(1.0 + $r / 365.0, 365) - 1.0 }
        'monthly'   { return [math]::Pow(1.0 + $r / 12.0, 12) - 1.0 }
        'quarterly' { return [math]::Pow(1.0 + $r / 4.0, 4) - 1.0 }
        default     { return $r }
    }
}

function Calc-AccountYield($p, [double]$deposit, [bool]$useMax = $true) {
    $cap = if ($null -ne $p.maxDepositLimit) { [double]$p.maxDepositLimit } else { [double]::PositiveInfinity }
    $effDep = [math]::Min([math]::Max(0.0, $deposit), $cap)
    $tiers = if ($useMax) { $p.maxTiers } else { $p.baseTiers }
    $grossSimple = 0.0
    $grossComp   = 0.0

    foreach ($t in $tiers) {
        $tMin = [double]$t.min
        $tMax = if ($null -ne $t.max) { [double]$t.max } else { [double]::PositiveInfinity }
        if ($effDep -le $tMin) { break }
        $slice = [math]::Max(0.0, [math]::Min($effDep, $tMax) - $tMin)
        if ($slice -le 0) { continue }
        $r = [double]$t.rate
        $grossSimple += $slice * ($r / 100.0)
        $grossComp   += $slice * (Get-CompoundFactor $r $p.payoutCycle)
    }

    $tax = [math]::Floor($grossComp * $taxRate)
    $net = [math]::Max(0, [math]::Round($grossComp - $tax))
    $effRate = if ($deposit -gt 0) { ($grossSimple / $deposit) * 100.0 } else { 0.0 }
    return [pscustomobject]@{
        deposit     = $deposit
        annualGross = [math]::Round($grossComp)
        annualTax   = $tax
        annualNet   = $net
        monthlyNet  = [math]::Round($net / 12.0)
        dailyNet    = [math]::Round($net / 365.0)
        effRate     = $effRate
    }
}

function Allocate-Subset($subset, [double]$totalAmt) {
    $alloc = @{}
    $instUsed = @{}
    $nextIdx = @{}
    foreach ($p in $subset) {
        $alloc[$p.id] = 0.0
        if (-not $instUsed.ContainsKey($p.institutionId)) { $instUsed[$p.institutionId] = 0.0 }
        $nextIdx[$p.id] = 0
    }
    $rem = $totalAmt

    while ($rem -gt 0.5) {
        $bestP = $null
        $bestAmt = 0.0
        $bestScore = -1.0

        foreach ($p in $subset) {
            $cur = $alloc[$p.id]
            $acctCap = if ($null -ne $p.maxDepositLimit) { [math]::Max(0.0, [double]$p.maxDepositLimit - $cur) } else { [double]::PositiveInfinity }
            $instCap = if ($p.depositProtected) { [math]::Max(0.0, $protLimit - $instUsed[$p.institutionId]) } else { [double]::PositiveInfinity }
            $capLeft = [math]::Min($acctCap, $instCap)
            if ($capLeft -le 0.5) { continue }

            $tiers = $p.maxTiers
            $idx = $nextIdx[$p.id]
            while ($idx -lt $tiers.Count -and $null -ne $tiers[$idx].max -and $cur -ge [double]$tiers[$idx].max) {
                $idx++
            }
            $nextIdx[$p.id] = $idx
            if ($idx -ge $tiers.Count) { continue }

            $t = $tiers[$idx]
            $tMax = if ($null -ne $t.max) { [double]$t.max } else { [double]::PositiveInfinity }
            $tierLeft = [math]::Max(0.0, $tMax - $cur)
            $canAdd = [math]::Min($rem, [math]::Min($capLeft, $tierLeft))
            if ($canAdd -le 0.5) { continue }

            $y = Get-CompoundFactor ([double]$t.rate) $p.payoutCycle
            $score = $y + $(if ($p.depositProtected) { 1e-6 } else { 0.0 }) + $(if ($p.noConditionBase) { 5e-7 } else { 0.0 })
            if ($score -gt $bestScore) {
                $bestScore = $score
                $bestP = $p
                $bestAmt = $canAdd
            }
        }
        if ($null -eq $bestP) { break }
        $alloc[$bestP.id] += $bestAmt
        $instUsed[$bestP.institutionId] += $bestAmt
        $rem -= $bestAmt
    }

    $items = @()
    $totGross = 0.0; $totSimple = 0.0; $totTax = 0.0; $totNet = 0.0; $totAlloc = 0.0
    foreach ($p in $subset) {
        $amt = $alloc[$p.id]
        if ($amt -le 0.5) { continue }
        $res = Calc-AccountYield $p $amt $true
        $items += [pscustomobject]@{ product = $p; amount = $amt; res = $res }
        $totGross += $res.annualGross
        $totSimple += ($amt * ($res.effRate / 100.0))
        $totTax += $res.annualTax
        $totNet += $res.annualNet
        $totAlloc += $amt
    }
    $items = $items | Sort-Object -Property amount -Descending
    return [pscustomobject]@{
        items          = @($items)
        totalAllocated = $totAlloc
        totalGross     = [math]::Round($totGross)
        totalTax       = [math]::Round($totTax)
        totalNet       = [math]::Round($totNet)
        monthlyNet     = [math]::Round($totNet / 12.0)
        dailyNet       = [math]::Round($totNet / 365.0)
        effRate        = if ($totalAmt -gt 0) { ($totSimple / $totalAmt) * 100.0 } else { 0.0 }
    }
}

function Optimize-Split($products, [double]$totalAmt, [int]$maxK) {
    # 지배 비보호 단일구간 CMA 정리
    $bestFlatCma = $null
    $bestFlatY = -1.0
    $pool = @()
    foreach ($p in $products) {
        $isFlatCma = (-not $p.depositProtected) -and ($null -eq $p.maxDepositLimit) -and ($p.maxTiers.Count -eq 1) -and ($null -eq $p.maxTiers[0].max)
        if ($isFlatCma) {
            $y = Get-CompoundFactor ([double]$p.maxTiers[0].rate) $p.payoutCycle
            if ($y -gt $bestFlatY) { $bestFlatY = $y; $bestFlatCma = $p }
        } else {
            $pool += $p
        }
    }
    if ($null -ne $bestFlatCma) { $pool += $bestFlatCma }

    # 단일 최선안 (k=1)
    $singleBest = $null
    foreach ($p in $pool) {
        $r = Allocate-Subset @($p) $totalAmt
        if ($null -eq $singleBest -or $r.totalAllocated -gt $singleBest.totalAllocated -or ($r.totalAllocated -eq $singleBest.totalAllocated -and $r.totalNet -gt $singleBest.totalNet)) {
            $singleBest = $r
        }
    }

    # 반복적 탐욕 + 1-swap / 2-조합 보강 (PowerShell 고속 전역 근사/정확 탐색)
    $overall = $singleBest
    $n = $pool.Count

    # k=2,3 전수 탐색 (최대 C(19,3)=969건 -> <0.3초)
    $limitExact = [math]::Min($maxK, 3)
    if ($limitExact -ge 2) {
        for ($i = 0; $i -lt $n; $i++) {
            for ($j = $i + 1; $j -lt $n; $j++) {
                $r2 = Allocate-Subset @($pool[$i], $pool[$j]) $totalAmt
                if ($r2.totalAllocated -gt $overall.totalAllocated -or ($r2.totalAllocated -eq $overall.totalAllocated -and ($r2.totalNet - $overall.totalNet) -ge 1000)) {
                    $overall = $r2
                }
            }
        }
    }

    $topK3 = New-Object System.Collections.Generic.List[object]
    if ($limitExact -ge 3) {
        for ($i = 0; $i -lt $n; $i++) {
            for ($j = $i + 1; $j -lt $n; $j++) {
                for ($l = $j + 1; $l -lt $n; $l++) {
                    $sub = @($pool[$i], $pool[$j], $pool[$l])
                    $r3 = Allocate-Subset $sub $totalAmt
                    if ($maxK -ge 4) { $topK3.Add([pscustomobject]@{ sub = $sub; alloc = $r3.totalAllocated; net = $r3.totalNet }) }
                    if ($r3.totalAllocated -gt $overall.totalAllocated -or ($r3.totalAllocated -eq $overall.totalAllocated -and ($r3.totalNet - $overall.totalNet) -ge 1000)) {
                        $overall = $r3
                    }
                }
            }
        }
    }

    # k=4,5: 상위 50개 조합 확장 탐색
    $beam = @()
    if ($maxK -ge 4) {
        $beam = $topK3 | Sort-Object -Property @{Expression='alloc';Descending=$true}, @{Expression='net';Descending=$true} | Select-Object -First 45
        $seen = @{}
        $nextBeam = New-Object System.Collections.Generic.List[object]
        foreach ($b in $beam) {
            $ids = @($b.sub | ForEach-Object { $_.id })
            foreach ($cand in $pool) {
                if ($ids -contains $cand.id) { continue }
                $sub4 = @($b.sub) + @($cand)
                $key = (($sub4 | ForEach-Object { $_.id }) | Sort-Object) -join '|'
                if ($seen.ContainsKey($key)) { continue }
                $seen[$key] = $true
                $r4 = Allocate-Subset $sub4 $totalAmt
                if ($maxK -ge 5) { $nextBeam.Add([pscustomobject]@{ sub = $sub4; alloc = $r4.totalAllocated; net = $r4.totalNet }) }
                if ($r4.totalAllocated -gt $overall.totalAllocated -or ($r4.totalAllocated -eq $overall.totalAllocated -and ($r4.totalNet - $overall.totalNet) -ge 1000)) {
                    $overall = $r4
                }
            }
        }

        if ($maxK -ge 5) {
            $beam5 = $nextBeam | Sort-Object -Property @{Expression='alloc';Descending=$true}, @{Expression='net';Descending=$true} | Select-Object -First 35
            $seen5 = @{}
            foreach ($b in $beam5) {
                $ids = @($b.sub | ForEach-Object { $_.id })
                foreach ($cand in $pool) {
                    if ($ids -contains $cand.id) { continue }
                    $sub5 = @($b.sub) + @($cand)
                    $key = (($sub5 | ForEach-Object { $_.id }) | Sort-Object) -join '|'
                    if ($seen5.ContainsKey($key)) { continue }
                    $seen5[$key] = $true
                    $r5 = Allocate-Subset $sub5 $totalAmt
                    if ($r5.totalAllocated -gt $overall.totalAllocated -or ($r5.totalAllocated -eq $overall.totalAllocated -and ($r5.totalNet - $overall.totalNet) -ge 1000)) {
                        $overall = $r5
                    }
                }
            }
        }
    }

    return [pscustomobject]@{
        best       = $overall
        singleBest = $singleBest
        gainAnnual = [math]::Max(0, $overall.totalNet - $singleBest.totalNet)
    }
}

function Get-BracketGuide([long]$amt) {
    if ($amt -le 5000000) {
        return "500만 원 이하 소액 구간은 파킹통장 '쪼개기' 효율이 가장 극적으로 나타나는 구간입니다. OK짠테크통장Ⅱ(50만 원 이하 최고 7.0%), 우리은행 Npay·모니모 통장(200만 원 이하 최고 3.8~4.0%)처럼 소액 초고금리 한도만 꽉 채워도 일반 예금보다 훨씬 높은 실효금리를 얻을 수 있습니다."
    } elseif ($amt -le 10000000) {
        return "1,000만 원은 소액 초고금리 파킹통장(50만~200만 원)과 1,000만 원 한도 우대 상품(다올저축은행 Fi 커넥트Ⅱ, 광주은행 365파킹통장, 미래에셋 네이버통장)을 조합하기 가장 좋은 금액입니다. 우대조건 달성이 번거롭다면 조건 없는 네이버통장이나 파킹형 ETF(ISA 계좌) 1곳에 단순 거치하는 전략도 깔끔합니다."
    } elseif ($amt -le 20000000) {
        return "2,000만 원 구간부터는 50만~200만 원 소액 특판만으로 전체 자금을 소화할 수 없으므로, 애큐온저축은행 플러스자유예금(2,000만 원 한도)이나 다올·OK파킹플렉스 같은 중액 한도 통장을 중심축으로 삼아야 합니다. 중개형 ISA 계좌가 있다면 파킹형 ETF로 이자 비과세(200만 원 한도) 혜택을 100% 챙길 수 있습니다."
    } elseif ($amt -le 30000000) {
        return "3,000만 원은 직장인 비상금·전세자금 대기로 가장 많이 검색되는 구간입니다. 한 곳에 몰아넣기보다 애큐온(2,000만 한도) + 다올(1,000만 한도) + 소액 초고금리 통장으로 3분할하면 단일 통장 대비 연 수만 원의 추가 세후 이자를 확보할 수 있습니다. 3,000만 원의 연간 ETF 수익은 약 100만~117만 원 수준이라 ISA 일반형 비과세 한도(200만 원) 안에 완벽하게 들어와 세금 0원 효과가 매우 큽니다."
    } elseif ($amt -le 50000000) {
        return "5,000만 원은 2025년 9월 예금자보호 한도 상향(1억 원) 덕분에 단일 은행·저축은행에 전액 넣어도 안전하게 보호되는 구간입니다. 웰컴 직장인사랑(5,000만 원 한도)이나 애큐온·다올·OK파킹플렉스 분산 조합, 그리고 연 세후 수익을 극대화할 수 있는 ISA 파킹형 ETF를 함께 비교해 선택하세요."
    } elseif ($amt -le 100000000) {
        return "1억 원은 2025년 9월 1일부터 상향된 예금자보호 한도(금융사별 원리금 1억 원)의 딱 경계선입니다. 한 금융사에 정확히 1억 원을 넣으면 발생하는 이자만큼 보호 한도를 소폭 초과할 수 있으므로, 안전을 최우선으로 둔다면 2~4개 금융사로 분산하거나 원금을 9,700만 원 이하로 조절하는 것이 정석입니다. 또한 ISA 일반형(200만 비과세 + 초과 9.9%) 또는 서민형(400만 비과세) 활용 시 세금 절감액이 연 40만~60만 원에 달합니다."
    } elseif ($amt -le 200000000) {
        return "2억 원 이상 목돈은 반드시 2개 이상의 은행·저축은행으로 1억 원씩 분산해 예금자보호를 지키는 것이 핵심입니다. 한도 제한이 없는 초대형 IB 발행어음형 CMA나 케이뱅크 플러스박스(5천만 원 초과 연 2.50%·한도 무제한), 그리고 파킹형 ETF(머니마켓액티브·CD금리)를 병행해 유동성과 세후 수익률을 동시에 관리하세요."
    } else {
        return "3억 원 이상 고액 자금은 금융사별 예금자보호 1억 원 분산은 물론, 연간 세전 금융소득(이자+배당)이 2,000만 원에 근접하는지(금융소득종합과세 기준)도 함께 점검해야 합니다. 1금융권 고액 한도 상품(SC제일 Hi통장·케이뱅크 플러스박스), 발행어음형 CMA, 중개형 ISA 파킹형 ETF를 목적별로 분산 배치하는 전략을 권장합니다."
    }
}

$topEtf = $etfData.etfs | Sort-Object -Property annualizedYieldPct -Descending | Select-Object -First 1
$sitemapEntries = New-Object System.Collections.Generic.List[string]
$sitemapEntries.Add("  <url><loc>$siteUrl/</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>")
if (Test-Path (Join-Path $root 'deposit.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/deposit.html</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'loan.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/loan.html</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'exchange.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/exchange.html</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'car-insurance.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/car-insurance.html</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'salary.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/salary.html</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'yearend-tax.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/yearend-tax.html</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'realestate.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/realestate.html</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>")
}
if (Test-Path (Join-Path $root 'dividend.html')) {
    $sitemapEntries.Add("  <url><loc>$siteUrl/dividend.html</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>")
}

foreach ($item in $cfg.amounts) {
    $amt        = [long]$item.amount
    $slug       = $item.slug
    $label      = $item.label
    $shortLabel = $item.shortLabel
    $k          = [int]$item.k

    $opt = Optimize-Split $prodData.products $amt $k
    $best = $opt.best
    $single = $opt.singleBest

    # ETF 비교 (일반 15.4% vs ISA 일반형 200만 vs ISA 서민형 400만)
    $etfGross    = [math]::Round($amt * ([double]$topEtf.annualizedYieldPct / 100.0))
    $etfGenTax   = [math]::Floor($etfGross * $taxRate)
    $etfGenNet   = $etfGross - $etfGenTax
    $etfIsaNTax  = [math]::Floor([math]::Max(0, $etfGross - 2000000) * 0.099)
    $etfIsaNNet  = $etfGross - $etfIsaNTax
    $etfIsaLTax  = [math]::Floor([math]::Max(0, $etfGross - 4000000) * 0.099)
    $etfIsaLNet  = $etfGross - $etfIsaLTax

    # 단일 상품 TOP 10 랭킹
    $singleRank = $prodData.products | ForEach-Object {
        $yr = Calc-AccountYield $_ $amt $true
        $maxR = ($_.maxTiers | Measure-Object -Property rate -Maximum).Maximum
        [pscustomobject]@{ product = $_; yr = $yr; maxRate = [double]$maxR }
    } | Sort-Object -Property @{Expression={$_.yr.annualNet};Descending=$true} | Select-Object -First 10

    # 배분표 HTML
    $splitRowsHtml = ""
    $rank = 1
    foreach ($al in $best.items) {
        $p = $al.product
        $pct = if ($best.totalAllocated -gt 0) { [math]::Round(($al.amount / $best.totalAllocated) * 100, 1) } else { 0 }
        $protBadge = if ($p.depositProtected) { '<span class="badge badge-protected">예금자보호</span>' } else { '<span class="badge badge-cma">CMA</span>' }
        $liveBadge = if ($p.scanMode -eq 'live') { ' <span class="badge badge-live">실시간</span>' } else { '' }
        $splitRowsHtml += @"
            <tr>
              <td><span class="rank-num top3 num">$rank</span></td>
              <td><strong>$(Esc $p.bank) $(Esc $p.name)</strong> $protBadge$liveBadge<div class="rate-base">$(Esc $p.payoutLabel)</div></td>
              <td class="td-right num" style="font-weight:800;color:var(--brand);">$(FmtKrAmt $al.amount)<div class="rate-base">비중 $pct%</div></td>
              <td class="td-right num">연 $([math]::Round($al.res.effRate, 2).ToString('F2'))%</td>
              <td class="td-right num" style="font-weight:800;color:var(--profit);">$(FmtWon $al.res.monthlyNet)</td>
              <td class="td-right num" style="font-weight:700;">$(FmtWon $al.res.annualNet)</td>
            </tr>
"@
        $rank++
    }

    # TOP 10 HTML
    $top10RowsHtml = ""
    $rIdx = 1
    foreach ($sr in $singleRank) {
        $p = $sr.product
        $yr = $sr.yr
        $top3Cls = if ($rIdx -le 3) { 'top3' } else { '' }
        $top10RowsHtml += @"
            <tr>
              <td><span class="rank-num $top3Cls num">$rIdx</span></td>
              <td><strong>$(Esc $p.bank) $(Esc $p.name)</strong><div class="rate-base">$(Esc $p.categoryLabel) · $(Esc $p.payoutLabel)</div></td>
              <td class="td-right num">최고 $($sr.maxRate.ToString('F2'))%</td>
              <td class="td-right num" style="font-weight:700;">연 $($yr.effRate.ToString('F2'))%</td>
              <td class="td-right num" style="font-weight:800;color:var(--profit);">$(FmtWon $yr.monthlyNet)</td>
              <td class="td-right num">$(FmtWon $yr.annualNet)</td>
            </tr>
"@
        $rIdx++
    }

    # 다른 금액대 내부 링크
    $otherLinksHtml = ""
    foreach ($o in $cfg.amounts) {
        $activeCls = if ($o.slug -eq $slug) { ' active' } else { '' }
        $otherLinksHtml += "<a class=`"amount-link-pill$activeCls`" href=`"$($o.slug).html`">$(Esc $o.shortLabel) 이자</a>`n"
    }

    $guideText  = Get-BracketGuide $amt
    $pageUrl    = "$siteUrl/calc/$slug.html"
    $singleName = "$($single.items[0].product.bank) $($single.items[0].product.name)"
    $monthlyStr = FmtWon $best.monthlyNet
    $annualStr  = FmtWon $best.totalNet
    $dailyStr   = FmtWon $best.dailyNet
    $effRateStr = $best.effRate.ToString('F2')
    $isaDiffStr = FmtWon ([math]::Max(0, $etfIsaNNet - $best.totalNet))

    $html = @"
<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>$label 파킹통장 계산기 — 한달 이자 얼마? ($yearStr 세후 실수령·쪼개기·ETF 비교) | 파킹맵</title>
  <meta name="description" content="$label 을 파킹통장에 넣으면 세후 한달 이자는 약 $monthlyStr (연 $annualStr, 실효 연 $effRateStr%)입니다. $dateDot 최신 기준 최적 $($best.items.Count)개 통장 쪼개기 조합, 단일 통장 TOP 10, ISA 파킹형 ETF 비교를 확인하세요." />
  <link rel="canonical" href="$pageUrl" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="$label 파킹통장 한달 이자 $monthlyStr — 최적 쪼개기 &amp; ISA ETF 비교" />
  <meta property="og:description" content="세후 15.4% 반영 기준 $label 최적 배분표와 단일 통장 TOP 10, 파킹형 ETF(ISA 절세) 수익률을 한눈에 비교합니다." />
  <meta property="og:url" content="$pageUrl" />
  <link rel="icon" type="image/svg+xml" href="../favicon.svg" />
  <link rel="icon" href="../favicon.ico" sizes="48x48" />
  <link rel="apple-touch-icon" href="../apple-touch-icon.png" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css" />
  <link rel="stylesheet" href="../styles.css" />
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=$($cfg.adsenseClient)" crossorigin="anonymous"></script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {
        "@type": "Question",
        "name": "$label 을 파킹통장에 넣으면 한 달에 세후 이자를 얼마나 받나요?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "$dateDot 기준 $label 을 최적 $($best.items.Count)개 파킹통장에 분산 예치하면 이자소득세 15.4% 공제 후 매월 약 $monthlyStr (연 $annualStr, 실효 세전 연 $effRateStr%)을 받을 수 있습니다."
        }
      },
      {
        "@type": "Question",
        "name": "$label 은 파킹통장과 ISA 파킹형 ETF 중 어디가 유리한가요?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "파킹통장 최적 조합은 연 세후 $annualStr(예금자보호 적용)이며, 중개형 ISA 일반형(200만 원 비과세)으로 파킹형 ETF 1위($($topEtf.name))에 투자하면 연 세후 $(FmtWon $etfIsaNNet)으로 절세 효과가 발생합니다. 단, ETF는 예금자보호가 되지 않고 매도 후 T+2 영업일 출금이 필요합니다."
        }
      }
    ]
  }
  </script>
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="../" class="brand"><span class="brand-mark">P</span><span>파킹맵</span></a>
      <nav class="header-nav">
        <a href="../?amount=$amt&amp;k=$k" class="nav-active">파킹통장</a>
        <div class="nav-dropdown">
          <a href="../?amount=$amt&amp;tab=etf" class="nav-dropdown-trigger">파킹형 ETF <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../?amount=$amt&amp;tab=etf">파킹형 ETF (CD·KOFR)</a>
            <a href="../dividend.html">월배당 ETF 계산기</a>
          </div>
        </div>
        <a href="../deposit.html">예금·적금</a>
        <a href="../loan.html">대출계산기</a>
        <a href="../exchange.html">환율</a>
        <div class="nav-dropdown">
          <a href="../salary.html" class="nav-dropdown-trigger">연봉·퇴직금 <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../salary.html">연봉·퇴직금</a>
            <a href="../yearend-tax.html">연말정산 절세</a>
          </div>
        </div>
        <a href="../realestate.html">전세·월세</a>
        <a href="../car-insurance.html">자동차보험</a>
        <a href="../guide/">가이드</a>
      </nav>
      <div class="header-actions">
        <a href="../?amount=$amt&amp;k=$k" class="btn-primary" style="padding:8px 14px;font-size:0.84rem;">내 금액 직접 계산하기</a>
      </div>
    </div>
  </header>

  <main class="container seo-page">
    <nav class="breadcrumb" aria-label="경로">
      <a href="../">홈</a> <span>›</span> <span>금액별 이자 계산</span> <span>›</span> <strong>$label</strong>
    </nav>

    <section class="card seo-hero-card">
      <div class="hero-eyebrow">$dateDot 스캔 · 세후 15.4% · 예금자보호 1억</div>
      <h1 class="seo-h1">$label 파킹통장 계산기 — 한달 이자 얼마일까?</h1>
      <p class="seo-summary">
        $label 을 구간별 최고 효율의 <strong>$($best.items.Count)개 통장으로 쪼개 넣으면</strong> 세후 월 <strong class="num" style="color:var(--brand);">$monthlyStr</strong> (연 <strong class="num">$annualStr</strong>, 하루 약 <strong class="num">$dailyStr</strong>)을 받을 수 있습니다.
      </p>

      <div class="seo-kpi-grid">
        <div class="kpi-mini">
          <div class="kpi-mini-label">최적 조합 월 세후 이자</div>
          <div class="kpi-mini-val num" style="color:var(--brand);font-size:1.3rem;">$monthlyStr</div>
        </div>
        <div class="kpi-mini">
          <div class="kpi-mini-label">최적 조합 연 세후 이자</div>
          <div class="kpi-mini-val num" style="font-size:1.3rem;">$annualStr</div>
        </div>
        <div class="kpi-mini">
          <div class="kpi-mini-label">실효 세전 연 금리</div>
          <div class="kpi-mini-val num" style="font-size:1.3rem;">연 $effRateStr%</div>
        </div>
        <div class="kpi-mini">
          <div class="kpi-mini-label">ISA 파킹형 ETF 1위 (연 세후)</div>
          <div class="kpi-mini-val num" style="color:var(--profit);font-size:1.3rem;">$(FmtWon $etfIsaNNet)</div>
        </div>
      </div>

      <div class="seo-cta-row">
        <a href="../?amount=$amt&amp;k=$k" class="btn-primary">$label 시뮬레이터에서 조건 바꿔보기 →</a>
        <a href="../?amount=$amt&amp;tab=etf" class="btn-outline">$label 파킹형 ETF·ISA 비교 열기</a>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">1. $label 최적 통장 쪼개기 추천 조합 (최대 ${k}개)</h2>
      <p class="seo-body-text">$(Esc $guideText)</p>
      <div class="table-wrap">
        <table class="rate-table">
          <thead>
            <tr>
              <th style="width:44px;">순서</th>
              <th>금융사 / 상품명</th>
              <th class="td-right">추천 배정 금액</th>
              <th class="td-right">실효 세전 금리</th>
              <th class="td-right">세후 월 이자</th>
              <th class="td-right">세후 연 이자</th>
            </tr>
          </thead>
          <tbody>
$splitRowsHtml
          </tbody>
        </table>
      </div>
      <p class="seo-footnote num">
        * 단일 통장 1위($(Esc $singleName), 연 $(FmtWon $single.totalNet)) 대비 쪼개기 추가 수익: <strong>연 +$(FmtWon $opt.gainAnnual)</strong> (세후 기준)
      </p>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">2. $label 파킹통장 vs 파킹형 ETF (ISA 절세) 수익 비교</h2>
      <p class="seo-body-text">
        동일한 $label 을 은행 파킹통장과 국내 파킹형 ETF 1위(<strong>$(Esc $topEtf.name)</strong>, 최근 3개월 기준가 연환산 $($topEtf.annualizedYieldPct.ToString('F2'))%)에 넣었을 때의 세금과 실수령액 비교입니다.
      </p>
      <div class="table-wrap">
        <table class="rate-table">
          <thead>
            <tr>
              <th>운용 방식</th>
              <th>과세 기준</th>
              <th class="td-right">연 예상 세금</th>
              <th class="td-right">세후 월 실수령</th>
              <th class="td-right">세후 연 실수령</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>파킹통장 최적 $($best.items.Count)개 조합</strong></td>
              <td>일반과세 15.4% · 예금자보호</td>
              <td class="td-right num">$(FmtWon $best.totalTax)</td>
              <td class="td-right num"><strong>$monthlyStr</strong></td>
              <td class="td-right num"><strong>$annualStr</strong></td>
            </tr>
            <tr>
              <td><strong>파킹형 ETF 1위 (일반계좌)</strong></td>
              <td>배당소득세 15.4% · 비보호</td>
              <td class="td-right num">$(FmtWon $etfGenTax)</td>
              <td class="td-right num">$(FmtWon ([math]::Round($etfGenNet / 12.0)))</td>
              <td class="td-right num">$(FmtWon $etfGenNet)</td>
            </tr>
            <tr style="background:#f2fdf9;">
              <td><strong>파킹형 ETF 1위 (ISA 일반형)</strong> <span class="badge badge-daily">절세 추천</span></td>
              <td>200만 원 비과세 + 초과 9.9%</td>
              <td class="td-right num">$(FmtWon $etfIsaNTax)</td>
              <td class="td-right num" style="color:#087f5b;font-weight:800;">$(FmtWon ([math]::Round($etfIsaNNet / 12.0)))</td>
              <td class="td-right num" style="color:#087f5b;font-weight:800;">$(FmtWon $etfIsaNNet)</td>
            </tr>
            <tr>
              <td><strong>파킹형 ETF 1위 (ISA 서민형)</strong></td>
              <td>400만 원 비과세 + 초과 9.9%</td>
              <td class="td-right num">$(FmtWon $etfIsaLTax)</td>
              <td class="td-right num" style="font-weight:700;">$(FmtWon ([math]::Round($etfIsaLNet / 12.0)))</td>
              <td class="td-right num" style="font-weight:700;">$(FmtWon $etfIsaLNet)</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="seo-footnote">
        * ISA 일반형 활용 시 파킹통장 최적 조합 대비 <strong>연 +$isaDiffStr</strong> 차이를 보입니다. 다만 ETF는 실적배당형 상품으로 예금자보호 대상이 아니며 매도 후 영업일 T+2일에 출금 가능합니다.
      </p>
    </section>

    <details class="m-fold" open style="margin-bottom:14px;">
      <summary class="m-fold-summary">
        <span>🏆 $label 단일 통장 실수령 TOP 10</span>
        <span class="m-fold-arrow"></span>
      </summary>
      <div class="m-fold-body">
        <section class="card seo-section-card">
          <h2 class="card-title">3. $label 을 1개 통장에 몰아넣을 때 실수령 TOP 10</h2>
          <p class="seo-body-text">
            광고 속 최고금리가 높아도 소액 한도 제한이 걸려 있으면 $label 전체에 적용되는 실효금리는 크게 낮아집니다. 실제 $label 전액 예치 기준 세후 실수령 순위입니다.
          </p>
          <div class="table-wrap">
            <table class="rate-table">
              <thead>
                <tr>
                  <th style="width:44px;">순위</th>
                  <th>금융사 / 상품명</th>
                  <th class="td-right">광고 최고금리</th>
                  <th class="td-right">$shortLabel 실효금리</th>
                  <th class="td-right">세후 월 이자</th>
                  <th class="td-right">세후 연 이자</th>
                </tr>
              </thead>
              <tbody>
$top10RowsHtml
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </details>

    <details class="m-fold" open>
      <summary class="m-fold-summary">
        <span>📌 다른 금액대 파킹통장 이자 바로보기</span>
        <span class="m-fold-arrow"></span>
      </summary>
      <div class="m-fold-body">
        <section class="card seo-section-card">
          <h2 class="card-title">다른 금액대 파킹통장 이자 바로보기</h2>
          <div class="amount-links-grid">
$otherLinksHtml
          </div>
        </section>
      </div>
    </details>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-disclaimer">
        <strong>안내:</strong> 본 페이지의 숫자는 $dateDot 기준 공개된 금리·ETF 공시 데이터를 바탕으로 계산된 모의 추정치이며, 금융상품 가입 권유가 아닙니다. 실제 금리와 우대조건은 각 금융사 공식 앱에서 최종 확인하세요.
      </div>
      <div class="footer-bottom">
        <span>© $yearStr ParkingMap · 파킹통장·CMA·ETF 시뮬레이터</span>
        <div class="footer-links">
          <a href="../">홈</a>
          <a href="../about.html">소개·계산기준</a>
          <a href="../privacy.html">개인정보처리방침</a>
          <a href="../terms.html">이용약관</a>
        </div>
      </div>
    </div>
  </footer>
  <script src="../js/engine.js"></script>
</body>
</html>
"@

    $outPath = Join-Path $calcDir "$slug.html"
    [System.IO.File]::WriteAllText($outPath, $html, $utf8NoBom)
    $sitemapEntries.Add("  <url><loc>$pageUrl</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>")
}

# 주요 통화별 SEO 환산표 4종 (/fx/usd.html, jpy.html, eur.html, cny.html) 자동 생성
$fxJsonPath = Join-Path $root 'data\fx.json'
$fxDir = Join-Path $root 'fx'
if (Test-Path $fxJsonPath) {
    if (-not (Test-Path $fxDir)) { New-Item -ItemType Directory -Path $fxDir | Out-Null }
    $fxData = ([System.IO.File]::ReadAllText($fxJsonPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
    $seoFxTargets = @(
        @{ code='USD'; slug='usd'; shortName='달러'; titleKw='달러 환율 계산기'; sampleText='1달러·8달러·100달러·100만원'; fList=@(1,5,8,10,20,50,100,500,1000,5000,10000) },
        @{ code='JPY'; slug='jpy'; shortName='엔화'; titleKw='엔화 환율 계산기'; sampleText='100엔·1,000엔·1만엔·100만원'; fList=@(100,500,1000,3000,5000,10000,30000,50000,100000,300000) },
        @{ code='EUR'; slug='eur'; shortName='유로'; titleKw='유로 환율 계산기'; sampleText='1유로·10유로·100유로·100만원'; fList=@(1,5,10,20,50,100,500,1000,5000) },
        @{ code='CNY'; slug='cny'; shortName='위안화'; titleKw='위안화 환율 계산기'; sampleText='1위안·100위안·1,000위안·100만원'; fList=@(1,10,50,100,500,1000,5000,10000) }
    )
    $kSamples = @(10000,50000,100000,300000,500000,1000000,3000000,5000000,10000000)

    foreach ($ft in $seoFxTargets) {
        $cur = $fxData.currencies | Where-Object { $_.code -eq $ft.code } | Select-Object -First 1
        if (-not $cur) { continue }
        $perOne = [double]$cur.krwPerUnit / [double]$cur.unit
        $buyCash = [double]$cur.krwPerUnit * (1.0 + [double]$cur.cashSpreadPct / 100.0)
        $sellCash = [double]$cur.krwPerUnit * (1.0 - [double]$cur.cashSpreadPct / 100.0)
        $buy90 = [double]$cur.krwPerUnit * (1.0 + ([double]$cur.cashSpreadPct / 100.0) * 0.1)
        $oneMilForeign = 1000000.0 / $perOne
        $oneMilStr = if ($cur.unit -ge 100) { ([math]::Round($oneMilForeign)).ToString('N0') } else { $oneMilForeign.ToString('N2') }

        $fRows = ""
        foreach ($fv in $ft.fList) {
            $kw = FmtWon ($fv * $perOne)
            $kw90 = FmtWon ($fv * $perOne * (1.0 + ([double]$cur.cashSpreadPct / 100.0) * 0.1))
            $fRows += "            <tr><td class=`"num`" style=`"font-weight:700;`">$($cur.symbol)$($fv.ToString('N0')) $($cur.code)</td><td class=`"td-right num`" style=`"font-weight:800;color:var(--brand);`">$kw</td><td class=`"td-right num`">$kw90</td></tr>`n"
        }

        $kRows = ""
        foreach ($kv in $kSamples) {
            $fvVal = $kv / $perOne
            $fvFmt = if ($cur.unit -ge 100) { ([math]::Round($fvVal)).ToString('N0') } else { $fvVal.ToString('N2') }
            $kRows += "            <tr><td class=`"num`" style=`"font-weight:700;`">$(FmtKrAmt $kv)</td><td class=`"td-right num`" style=`"font-weight:800;color:var(--profit);`">$($cur.symbol)$fvFmt $($cur.code)</td></tr>`n"
        }

        $otherFxLinks = ""
        foreach ($o in $seoFxTargets) {
            $act = if ($o.slug -eq $ft.slug) { ' active' } else { '' }
            $otherFxLinks += "<a class=`"amount-link-pill$act`" href=`"$($o.slug).html`">$($o.shortName) 환율 환산표</a>`n"
        }

        $fxPageUrl = "$siteUrl/fx/$($ft.slug).html"
        $unitStr = "$($cur.unit) $($cur.code)"
        $rateFmt = ([double]$cur.krwPerUnit).ToString('N2')
        $fxHtml = @"
<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>$($ft.titleKw) — 오늘 $($ft.sampleText) 한국돈 얼마? ($dateDot) | 파킹맵</title>
  <meta name="description" content="$dateDot 기준 $unitStr = ${rateFmt}원! $($ft.shortName)($($cur.code)) ↔ 한국돈(KRW) 금액별 빠른 환산표(100만원 = $($cur.symbol)$oneMilStr $($cur.code))와 트래블카드 100%·은행 90% 우대 환전가를 확인하세요." />
  <link rel="canonical" href="$fxPageUrl" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="$($ft.titleKw) ($unitStr = ${rateFmt}원) — 빠른 환산표" />
  <meta property="og:description" content="$($ft.sampleText) 실시간 원화 환산표와 환전 우대율별 실제 결제 금액 비교" />
  <meta property="og:url" content="$fxPageUrl" />
  <link rel="icon" type="image/svg+xml" href="../favicon.svg" />
  <link rel="icon" href="../favicon.ico" sizes="48x48" />
  <link rel="apple-touch-icon" href="../apple-touch-icon.png" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css" />
  <link rel="stylesheet" href="../styles.css" />
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=$($cfg.adsenseClient)" crossorigin="anonymous"></script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {
        "@type": "Question",
        "name": "오늘 $unitStr 은 한국돈으로 얼마인가요?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "$dateDot 기준 $unitStr 매매기준율은 약 ${rateFmt}원이며, 은행 90% 우대 환전 시 약 $($buy90.ToString('N2'))원, 일반 현찰 살 때 약 $($buyCash.ToString('N2'))원입니다."
        }
      },
      {
        "@type": "Question",
        "name": "한국돈 100만 원은 $($ft.shortName)($($cur.code))로 얼마인가요?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "$dateDot 매매기준율(${rateFmt}원) 기준 한국돈 100만 원은 약 $($cur.symbol)$oneMilStr $($cur.code) 입니다."
        }
      }
    ]
  }
  </script>
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="../" class="brand"><span class="brand-mark">P</span><span>파킹맵</span></a>
      <nav class="header-nav">
        <a href="../">파킹통장</a>
        <div class="nav-dropdown">
          <a href="../?tab=etf" class="nav-dropdown-trigger">파킹형 ETF <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../?tab=etf">파킹형 ETF (CD·KOFR)</a>
            <a href="../dividend.html">월배당 ETF 계산기</a>
          </div>
        </div>
        <a href="../deposit.html">예금·적금</a>
        <a href="../loan.html">대출계산기</a>
        <a href="../exchange.html" style="color:var(--brand);">환율</a>
        <div class="nav-dropdown">
          <a href="../salary.html" class="nav-dropdown-trigger">연봉·퇴직금 <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../salary.html">연봉·퇴직금</a>
            <a href="../yearend-tax.html">연말정산 절세</a>
          </div>
        </div>
        <a href="../realestate.html">전세·월세</a>
        <a href="../car-insurance.html">자동차보험</a>
        <a href="../guide/">가이드</a>
      </nav>
      <div class="header-actions">
        <a href="../exchange.html?cur=$($cur.code)" class="btn-primary" style="padding:8px 14px;font-size:0.84rem;">직접 금액 계산하기</a>
      </div>
    </div>
  </header>

  <main class="container seo-page">
    <nav class="breadcrumb" aria-label="경로">
      <a href="../">홈</a> <span>›</span> <a href="../exchange.html">환율 계산기</a> <span>›</span> <strong>$($ft.shortName) ($($cur.code))</strong>
    </nav>

    <section class="card seo-hero-card">
      <div class="hero-eyebrow">$dateDot 자동 스캔 · 실시간 매매기준율 &amp; 환전 우대율</div>
      <h1 class="seo-h1">$($cur.flag) $($ft.titleKw) — $unitStr = ${rateFmt}원</h1>
      <p class="seo-summary">
        오늘 매매기준율 기준 <strong>$unitStr = ${rateFmt}원</strong>이며, 한국돈 <strong>100만 원은 약 $($cur.symbol)$oneMilStr $($cur.code)</strong>입니다.
      </p>

      <div class="seo-kpi-grid">
        <div class="kpi-mini"><div class="kpi-mini-label">매매기준율 ($unitStr)</div><div class="kpi-mini-val num" style="color:var(--brand);font-size:1.3rem;">${rateFmt}원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">90% 우대 살 때</div><div class="kpi-mini-val num" style="color:var(--profit);font-size:1.3rem;">$($buy90.ToString('N2'))원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">현찰 살 때 (추정)</div><div class="kpi-mini-val num" style="font-size:1.3rem;">$($buyCash.ToString('N2'))원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">100만 원 → $($cur.code)</div><div class="kpi-mini-val num" style="font-size:1.3rem;">$($cur.symbol)$oneMilStr</div></div>
      </div>

      <div class="seo-cta-row">
        <a href="../exchange.html?cur=$($cur.code)" class="btn-primary">원하는 $($ft.shortName) 금액 직접 계산하기 →</a>
        <a href="../exchange.html?cur=$($cur.code)&amp;krw=1000000" class="btn-outline">100만 원 환전 수수료 비교</a>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">1. $($ft.shortName)($($cur.code)) → 한국돈(KRW) 금액별 환산표</h2>
      <div class="table-wrap">
        <table class="rate-table">
          <thead><tr><th>$($ft.shortName) 금액</th><th class="td-right">매매기준율 (100% 우대)</th><th class="td-right">90% 환율 우대 살 때</th></tr></thead>
          <tbody>
$fRows
          </tbody>
        </table>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">2. 한국돈(KRW) → $($ft.shortName)($($cur.code)) 금액별 환산표</h2>
      <div class="table-wrap">
        <table class="rate-table">
          <thead><tr><th>한국돈 금액</th><th class="td-right">환산 $($ft.shortName) (매매기준율)</th></tr></thead>
          <tbody>
$kRows
          </tbody>
        </table>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">다른 주요 통화 환산표 보기</h2>
      <div class="amount-links-grid">
$otherFxLinks
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-disclaimer"><strong>안내:</strong> 본 환산표는 $dateDot 기준 국제 시장 환율을 바탕으로 계산된 참고용 정보입니다. 실제 은행·카드사 결제 금액은 고시 회차 및 우대율에 따라 달라질 수 있습니다.</div>
      <div class="footer-bottom">
        <span>© $yearStr ParkingMap · 파킹통장·예적금·대출·환율 계산기</span>
        <div class="footer-links">
          <a href="../">홈</a>
          <a href="../exchange.html">환율 계산기</a>
          <a href="../about.html">소개·계산기준</a>
          <a href="../privacy.html">개인정보처리방침</a>
          <a href="../terms.html">이용약관</a>
        </div>
      </div>
    </div>
  </footer>
</body>
</html>
"@
        [System.IO.File]::WriteAllText((Join-Path $fxDir "$($ft.slug).html"), $fxHtml, $utf8NoBom)
        $sitemapEntries.Add("  <url><loc>$fxPageUrl</loc><lastmod>$dateYmd</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>")
    }
}

# 심층 가이드 페이지 canonical 최신화 + sitemap 등록
$guideDir = Join-Path $root 'guide'
if (Test-Path $guideDir) {
    $guideIndex = Join-Path $guideDir 'index.html'
    if (Test-Path $guideIndex) {
        $gHtml = [System.IO.File]::ReadAllText($guideIndex, [System.Text.Encoding]::UTF8)
        $gHtml = [regex]::Replace($gHtml, '<link rel="canonical" href="[^"]+" />', "<link rel=`"canonical`" href=`"$siteUrl/guide/`" />")
        [System.IO.File]::WriteAllText($guideIndex, $gHtml, $utf8NoBom)
        $sitemapEntries.Add("  <url><loc>$siteUrl/guide/</loc><lastmod>$dateYmd</lastmod><changefreq>weekly</changefreq><priority>0.85</priority></url>")
    }
    foreach ($gf in (Get-ChildItem $guideDir -Filter '*.html' | Where-Object { $_.Name -ne 'index.html' } | Sort-Object Name)) {
        $gHtml = [System.IO.File]::ReadAllText($gf.FullName, [System.Text.Encoding]::UTF8)
        $gUrl = "$siteUrl/guide/$($gf.Name)"
        $gHtml = [regex]::Replace($gHtml, '<link rel="canonical" href="[^"]+" />', "<link rel=`"canonical`" href=`"$gUrl`" />")
        [System.IO.File]::WriteAllText($gf.FullName, $gHtml, $utf8NoBom)
        $sitemapEntries.Add("  <url><loc>$gUrl</loc><lastmod>$dateYmd</lastmod><changefreq>monthly</changefreq><priority>0.8</priority></url>")
    }
}

# 정책 페이지 3종 canonical 최신화 + sitemap 등록
foreach ($doc in @('about.html', 'privacy.html', 'terms.html')) {
    $docPath = Join-Path $root $doc
    if (Test-Path $docPath) {
        $docHtml = [System.IO.File]::ReadAllText($docPath, [System.Text.Encoding]::UTF8)
        $docHtml = [regex]::Replace($docHtml, '<link rel="canonical" href="[^"]+" />', "<link rel=`"canonical`" href=`"$siteUrl/$doc`" />")
        [System.IO.File]::WriteAllText($docPath, $docHtml, $utf8NoBom)
        $sitemapEntries.Add("  <url><loc>$siteUrl/$doc</loc><lastmod>$dateYmd</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>")
    }
}

# 매년 1월 1일 자동 연도 갱신 (저작권 연도 + 에버그린 계산기 제목/배지)
$evergreenFiles = @('index.html', 'deposit.html', 'loan.html')
$yearTargets = @()
$yearTargets += Get-ChildItem $root -Filter '*.html'
if (Test-Path $guideDir) { $yearTargets += Get-ChildItem $guideDir -Filter '*.html' }
foreach ($hf in $yearTargets) {
    $orig = [System.IO.File]::ReadAllText($hf.FullName, [System.Text.Encoding]::UTF8)
    $upd = [regex]::Replace($orig, '©\s*20\d{2}\s+ParkingMap', "© $yearStr ParkingMap")
    if ($evergreenFiles -contains $hf.Name) {
        $upd = [regex]::Replace($upd, '20\d{2}(\s+(?:파킹통장|정기예금|대출 이자|최신 1금융권))', "${yearStr}`$1")
    }
    if ($upd -ne $orig) {
        [System.IO.File]::WriteAllText($hf.FullName, $upd, $utf8NoBom)
    }
}

# sitemap.xml & robots.txt 재생성
$sitemapXml = "<?xml version=`"1.0`" encoding=`"UTF-8`"?>`n<urlset xmlns=`"http://www.sitemaps.org/schemas/sitemap/0.9`">`n" + ($sitemapEntries -join "`n") + "`n</urlset>`n"
[System.IO.File]::WriteAllText((Join-Path $root 'sitemap.xml'), $sitemapXml, $utf8NoBom)

$robotsTxt = "User-agent: *`nAllow: /`n`nSitemap: $siteUrl/sitemap.xml`n"
[System.IO.File]::WriteAllText((Join-Path $root 'robots.txt'), $robotsTxt, $utf8NoBom)

Write-Output "[OK] 금액대별 SEO 페이지 $($cfg.amounts.Count)종 생성 (/calc/*.html) + sitemap.xml ($($sitemapEntries.Count) URLs) 갱신 완료"
