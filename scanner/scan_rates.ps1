<#
.SYNOPSIS
    파킹맵(ParkingMap) Windows PowerShell 네이티브 실시간 은행·ETF 크롤러 & 번들 빌더
.DESCRIPTION
    Python/Node 설치 없이 Windows에서 바로 실행할 수 있습니다.
    1) data/products.json & data/etfs.json 스키마 검증
    2) -FetchLive 옵션 시 실시간 크롤링 실행:
       - 케이뱅크 플러스박스 (5천만 이하 기본금리 / 5천만 초과 우대금리 / 한도 무제한 실시간 파싱)
       - 카카오뱅크 세이프박스 (기본금리 및 공시 기준일 실시간 파싱)
       - 네이버페이 파킹통장 특판 프로모션 (__NEXT_DATA__ 파싱)
       - 네이버 금융 파킹형 ETF 실시간 API (9개 CD/KOFR/머니마켓 ETF 현재가·NAV·순자산·3개월 수익률 연환산)
    3) data/products.json, data/etfs.json 갱신 및 file:// 무설치 실행용 data/products-bundle.js 재생성
#>
param(
    [switch]$FetchLive,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root         = Split-Path -Parent $PSScriptRoot
$productsPath = Join-Path $root 'data\products.json'
$etfsPath     = Join-Path $root 'data\etfs.json'
$depositsPath = Join-Path $root 'data\deposits.json'
$fxPath       = Join-Path $root 'data\fx.json'
$dividendsPath = Join-Path $root 'data\dividends.json'
$bundlePath   = Join-Path $root 'data\products-bundle.js'
$sourcesPath  = Join-Path $root 'scanner\sources.json'
$reportPath   = Join-Path $root 'scanner\last-scan-report.json'

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$nowKst = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss+09:00")

function Get-Utf8String([string]$Url) {
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0')
    $wc.Headers.Add('Accept-Language', 'ko-KR,ko;q=0.9')
    return $wc.DownloadString($Url)
}

function Strip-Html([string]$Html) {
    $s = [regex]::Replace($Html, '(?is)<(script|style|noscript).*?</\1>', ' ')
    $s = [regex]::Replace($s, '(?s)<[^>]+>', ' ')
    $s = [System.Net.WebUtility]::HtmlDecode($s)
    return ([regex]::Replace($s, '\s+', ' ')).Trim()
}

function Ensure-Prop($Obj, [string]$Name, $Value) {
    if ($Obj.PSObject.Properties.Match($Name).Count -gt 0) {
        $Obj.$Name = $Value
    } else {
        $Obj | Add-Member -NotePropertyName $Name -NotePropertyValue $Value
    }
}

$rawProductsJson = [System.IO.File]::ReadAllText($productsPath, [System.Text.Encoding]::UTF8)
$data = $rawProductsJson | ConvertFrom-Json

$etfData = $null
if (Test-Path $etfsPath) {
    $etfData = ([System.IO.File]::ReadAllText($etfsPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
}

$depositData = $null
if (Test-Path $depositsPath) {
    $depositData = ([System.IO.File]::ReadAllText($depositsPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
}

$fxData = $null
if (Test-Path $fxPath) {
    $fxData = ([System.IO.File]::ReadAllText($fxPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
}

$dividendsData = $null
if (Test-Path $dividendsPath) {
    $dividendsData = ([System.IO.File]::ReadAllText($dividendsPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
}

$bankScanLogs = @()
$etfScanCount = 0
$divEtfLiveCount = 0
$usEtfLiveCount = 0
$depositLiveCount = 0
$fxLiveCount = 0
$livePromos   = @()

if ($FetchLive -and (Test-Path $sourcesPath)) {
    $sources = ([System.IO.File]::ReadAllText($sourcesPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json

    # A. 실시간 은행 크롤러
    foreach ($t in $sources.targets) {
        if (-not $t.enabled) { continue }
        $prod = $data.products | Where-Object { $_.id -eq $t.productId } | Select-Object -First 1
        if (-not $prod) { continue }

        $log = [ordered]@{
            productId = $t.productId
            name      = $t.name
            adapter   = $t.adapter
            status    = 'checked'
            changed   = $false
            detail    = ''
        }

        try {
            $html = Get-Utf8String $t.url
            $plain = Strip-Html $html

            if ($t.adapter -eq 'kakaobank_safebox') {
                $mRate = [regex]::Match($plain, '기본금리[^%]{0,40}연\s*([0-9]+\.[0-9]+)\s*%')
                if (-not $mRate.Success) { $mRate = [regex]::Match($plain, '연\s*([0-9]+\.[0-9]+)\s*%') }
                $mDate = [regex]::Match($plain, '(20[0-9]{2}\.[0-9]{2}\.[0-9]{2})\s*기준')

                if ($mRate.Success) {
                    $newRate = [math]::Round([double]$mRate.Groups[1].Value, 2)
                    $oldRate = [double]$prod.baseTiers[0].rate
                    if ($newRate -ge 0.1 -and $newRate -le 15.0) {
                        $log.status = 'live_synced'
                        $log.detail = "연 $newRate%" + $(if ($mDate.Success) { " ($($mDate.Groups[1].Value) 기준)" } else { '' })
                        if ([math]::Abs($newRate - $oldRate) -ge 0.005) {
                            $log.changed = $true
                            $log.detail = "$oldRate% -> $newRate%"
                        }
                        if (-not $DryRun) {
                            $prod.baseTiers[0].rate = $newRate
                            $prod.maxTiers[0].rate  = $newRate
                            Ensure-Prop $prod 'scanMode' 'live'
                            Ensure-Prop $prod 'lastScannedAt' $nowKst
                        }
                    }
                } else {
                    $log.status = 'no_match'
                }
            }
            elseif ($t.adapter -eq 'kbank_plusbox') {
                $mBase = [regex]::Match($plain, '기본\s*연\s*([0-9]+\.[0-9]+)\s*%')
                $mMax  = [regex]::Match($plain, '최고\s*연\s*([0-9]+\.[0-9]+)\s*%')
                $unlimited = $plain -match '가입한도\s*무제한'

                if ($mBase.Success -and $mMax.Success) {
                    $baseR = [math]::Round([double]$mBase.Groups[1].Value, 2)
                    $maxR  = [math]::Round([double]$mMax.Groups[1].Value, 2)
                    $oldBase = [double]$prod.baseTiers[0].rate
                    $oldMax  = [double]$prod.baseTiers[$prod.baseTiers.Count - 1].rate

                    if ($baseR -ge 0.1 -and $maxR -le 15.0) {
                        $log.status = 'live_synced'
                        $log.detail = "5천만 이하 연 $baseR% / 초과 연 $maxR%" + $(if ($unlimited) { ' · 한도 무제한' } else { '' })
                        if ([math]::Abs($baseR - $oldBase) -ge 0.005 -or [math]::Abs($maxR - $oldMax) -ge 0.005) {
                            $log.changed = $true
                            $log.detail = "[$oldBase%/$oldMax%] -> [$baseR%/$maxR%]"
                        }
                        if (-not $DryRun) {
                            $newTiers = @(
                                [pscustomobject]@{ min = 0; max = 50000000; rate = $baseR },
                                [pscustomobject]@{ min = 50000000; max = $null; rate = $maxR }
                            )
                            $prod.baseTiers = $newTiers
                            $prod.maxTiers  = $newTiers
                            if ($unlimited) { $prod.maxDepositLimit = $null }
                            Ensure-Prop $prod 'scanMode' 'live'
                            Ensure-Prop $prod 'lastScannedAt' $nowKst
                        }
                    }
                } else {
                    $log.status = 'no_match'
                }
            }
            else {
                $mFlat = [regex]::Match($plain, $t.ratePattern)
                if ($mFlat.Success) {
                    $rVal = [math]::Round([double]$mFlat.Groups[1].Value, 2)
                    $log.status = 'matched'
                    $log.detail = "감지: 연 $rVal%"
                } else {
                    $log.status = 'spa_fallback_kept'
                    $log.detail = '동적 SPA 페이지 — 기존 공시값 유지'
                }
            }
        } catch {
            $log.status = 'fetch_error'
            $log.detail = $_.Exception.Message
        }

        $bankScanLogs += [pscustomobject]$log
    }

    # B. 네이버페이 파킹통장 실시간 특판 배너 스캔
    if ($sources.naverPayPromo -and $sources.naverPayPromo.enabled) {
        try {
            $npHtml = Get-Utf8String $sources.naverPayPromo.url
            $mNext = [regex]::Match($npHtml, '<script id="__NEXT_DATA__"[^>]*>(.*?)</script>')
            if ($mNext.Success) {
                $npObj = $mNext.Groups[1].Value | ConvertFrom-Json
                foreach ($q in $npObj.props.pageProps.dehydratedState.queries) {
                    $res = $q.state.data.result
                    if ($res -is [System.Array]) {
                        foreach ($item in $res) {
                            if ($item.title -and $item.subTitle) {
                                $cleanTitle = ([regex]::Replace($item.title, '<[^>]+>', ' ') -replace '\s+', ' ').Trim()
                                if (($cleanTitle -match '파킹|통장|CMA|예금') -and ($cleanTitle -notmatch '보험') -and ($item.subTitle -notmatch '보험')) {
                                    $livePromos += [pscustomobject]@{
                                        title       = $cleanTitle
                                        rateText    = $item.subTitle
                                        description = $item.description
                                        scannedAt   = $nowKst
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } catch {
            # Optional promo scan failure is non-fatal
        }
    }

    # C. 네이버 금융 파킹형 ETF 실시간 API 스캔 (원화 CD·KOFR·머니마켓·초단기채·통안채 전 종목 자동 발견!)
    if ($etfData -and $sources.naverEtfApi -and $sources.naverEtfApi.enabled) {
        try {
            $etfResp = Invoke-RestMethod -Uri $sources.naverEtfApi.endpoint -TimeoutSec 12 -Headers @{'User-Agent'='Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0'}
            $existingByCode = @{}
            foreach ($e in $etfData.etfs) { $existingByCode[$e.ticker] = $e }

            $issuerMap = @{
                'KODEX'  = '삼성자산운용'; 'TIGER'  = '미래에셋자산운용'; 'RISE'   = 'KB자산운용'
                'ACE'    = '한국투자신탁운용'; 'SOL'    = '신한자산운용'; 'PLUS'   = '한화자산운용'
                '1Q'     = '하나자산운용'; 'KIWOOM' = '키움투자자산운용'; 'HANARO' = 'NH-Amundi자산운용'
                'WON'    = '우리자산운용'; 'MIDAS'  = '마이다스에셋자산운용'; 'IBK'    = 'IBK자산운용'
                'HK'     = '흥국자산운용'; 'TIMEFOLIO' = '타임폴리오자산운용'
            }

            $discovered = @()
            foreach ($row in $etfResp.result.etfItemList) {
                $nm = [string]$row.itemname
                $aum = [int]$row.marketSum
                $r3m = [double]$row.threeMonthEarnRate
                $isMatch = ($nm -match 'CD금리|KOFR|머니마켓|CD1년|초단기|통안채') -and
                           ($nm -notmatch '미국|달러|USD|엔화|유로|일본|중국|차이나|SOFR|레버리지|인버스|액티브채권|회사채|하이일드') -and
                           ($aum -ge 500) -and ($r3m -gt 0.2) -and ($r3m -lt 2.0)
                if (-not $isMatch -and -not $existingByCode.ContainsKey($row.itemcode)) { continue }

                $ann = [math]::Round(([math]::Pow(1 + ($r3m / 100.0), 4) - 1) * 100, 2)
                if ($existingByCode.ContainsKey($row.itemcode)) {
                    $curEtf = $existingByCode[$row.itemcode]
                    $curEtf.name = $nm
                    $curEtf.nowVal = [int]$row.nowVal
                    $curEtf.nav    = [double]$row.nav
                    $curEtf.aumEok = $aum
                    $curEtf.threeMonthReturnPct = [math]::Round($r3m, 4)
                    $curEtf.annualizedYieldPct  = $ann
                    Ensure-Prop $curEtf 'scanMode' 'live'
                    Ensure-Prop $curEtf 'lastScannedAt' $nowKst
                    $discovered += $curEtf
                } else {
                    $prefix = ($nm -split '\s+')[0]
                    $issuer = if ($issuerMap.ContainsKey($prefix)) { $issuerMap[$prefix] } else { $prefix }
                    $etype = 'mmf'; $etLabel = '머니마켓'; $defaultTer = 0.05; $rNote = '초단기 국공채·CP·전단채 분산 운용 파킹형 ETF'
                    if ($nm -match 'KOFR') {
                        $etype = 'kofr'; $etLabel = 'KOFR'; $defaultTer = 0.03; $rNote = '한국 무위험지표금리(KOFR) 익일물 매일 복리 추종'
                    } elseif ($nm -match 'CD금리|CD1년') {
                        $etype = 'cd'; $etLabel = 'CD금리'; $defaultTer = 0.03; $rNote = '양도성예금증서(CD) 금리 매일 복리 추종'
                    } elseif ($nm -match '초단기|통안채') {
                        $etype = 'short_bond'; $etLabel = '초단기채'; $defaultTer = 0.05; $rNote = '단기 통안채·초단기 우량채권 중심 파킹형 ETF'
                    }
                    $discovered += [pscustomobject]@{
                        ticker              = $row.itemcode
                        name                = $nm
                        issuer              = $issuer
                        type                = $etype
                        typeLabel           = $etLabel
                        ter                 = $defaultTer
                        nowVal              = [int]$row.nowVal
                        nav                 = [double]$row.nav
                        aumEok              = $aum
                        threeMonthReturnPct = [math]::Round($r3m, 4)
                        annualizedYieldPct  = $ann
                        riskNote            = $rNote
                        officialUrl         = "https://finance.naver.com/item/main.naver?code=$($row.itemcode)"
                        scanMode            = 'live'
                        lastScannedAt       = $nowKst
                    }
                }
                $etfScanCount++
            }
            if (-not $DryRun -and $discovered.Count -gt 0) {
                $etfData.etfs = @($discovered | Sort-Object -Property aumEok -Descending)
                $etfData.meta.updatedAt = $nowKst
            }
            # C-2. 동일 API 응답에서 인기 월배당 ETF 12종 실시간 시세(현재가·NAV·순자산·3개월수익률) 동기화
            if ($dividendsData -and $dividendsData.etfs) {
                $rowByCode = @{}
                foreach ($row in $etfResp.result.etfItemList) { $rowByCode[$row.itemcode] = $row }
                foreach ($dEtf in $dividendsData.etfs) {
                    if ($rowByCode.ContainsKey($dEtf.ticker)) {
                        $r = $rowByCode[$dEtf.ticker]
                        if (-not $DryRun) {
                            $dEtf.name = [string]$r.itemname
                            $dEtf.nowVal = [int]$r.nowVal
                            $dEtf.nav = [double]$r.nav
                            $dEtf.aumEok = [int]$r.marketSum
                            $dEtf.threeMonthReturnPct = [math]::Round([double]$r.threeMonthEarnRate, 2)
                            Ensure-Prop $dEtf 'lastScannedAt' $nowKst
                        }
                        $divEtfLiveCount++
                    }
                }
                if (-not $DryRun -and $divEtfLiveCount -gt 0) {
                    $dividendsData.meta.updatedAt = $nowKst
                }
            }
        } catch {
            Write-Warning "네이버 금융 ETF 실시간 API 스캔 실패: $($_.Exception.Message)"
        }
    }

    # C-3. 해외(미국) 달러 파킹 ETF 6종 + 미국 배당주·ETF 10종 실시간 스캔 (Yahoo Finance v8, 무중단)
    $yfHeaders = @{ 'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0' }
    $usLists = @()
    if ($etfData -and $etfData.usEtfs) { $usLists += ,@($etfData.usEtfs) }
    if ($dividendsData -and $dividendsData.usEtfs) { $usLists += ,@($dividendsData.usEtfs) }
    foreach ($uList in $usLists) {
        foreach ($uItem in $uList) {
            try {
                $sym = [string]$uItem.ticker
                $uUrl = "https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1y&interval=1mo&events=div"
                $yResp = Invoke-RestMethod -Uri $uUrl -Headers $yfHeaders -TimeoutSec 10
                $res0 = $yResp.chart.result[0]
                $price = [math]::Round([double]$res0.meta.regularMarketPrice, 2)
                if ($price -gt 0) {
                    $sumDiv = 0.0
                    if ($res0.events -and $res0.events.dividends) {
                        foreach ($dp in $res0.events.dividends.PSObject.Properties) {
                            $sumDiv += [double]$dp.Value.amount
                        }
                    }
                    $ttmYield = [math]::Round(($sumDiv / $price) * 100.0, 2)
                    if (-not $DryRun) {
                        $uItem.priceUsd = $price
                        if ($sumDiv -gt 0 -and $ttmYield -ge 0.1 -and $ttmYield -le 35.0) {
                            $uItem.ttmDivUsd = [math]::Round($sumDiv, 3)
                            $uItem.ttmYieldPct = $ttmYield
                        }
                        Ensure-Prop $uItem 'scanMode' 'live'
                        Ensure-Prop $uItem 'lastScannedAt' $nowKst
                    }
                    $usEtfLiveCount++
                }
            } catch {
                # 개별 미국 종목 일시 오류 시 기존 시세 유지 (무중단)
            }
            Start-Sleep -Milliseconds 250
        }
    }

    # D. 정기예금·적금 실시간 은행 공시 스캔 (카카오뱅크 정기예금, 카카오뱅크 26주적금, 케이뱅크 자유적금)
    if ($depositData) {
        try {
            $kkDepPlain = Strip-Html (Get-Utf8String 'https://www.kakaobank.com/products/deposit')
            $kkDep = $depositData.deposits | Where-Object { $_.id -eq 'kakaobank-deposit' } | Select-Object -First 1
            if ($kkDep) {
                $m6  = [regex]::Match($kkDepPlain, '6개월\s*이상\s*12개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m12 = [regex]::Match($kkDepPlain, '12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m24 = [regex]::Match($kkDepPlain, '24개월\s*이상\s*36개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m36 = [regex]::Match($kkDepPlain, '36개월\s*연\s*([0-9]+\.[0-9]+)%')
                if ($m12.Success -and -not $DryRun) {
                    if ($m6.Success)  { $r6  = [double]$m6.Groups[1].Value;  $kkDep.rates.'6'.base  = $r6;  $kkDep.rates.'6'.max  = $r6 }
                    $r12 = [double]$m12.Groups[1].Value; $kkDep.rates.'12'.base = $r12; $kkDep.rates.'12'.max = $r12
                    if ($m24.Success) { $r24 = [double]$m24.Groups[1].Value; $kkDep.rates.'24'.base = $r24; $kkDep.rates.'24'.max = $r24 }
                    if ($m36.Success) { $r36 = [double]$m36.Groups[1].Value; $kkDep.rates.'36'.base = $r36; $kkDep.rates.'36'.max = $r36 }
                    Ensure-Prop $kkDep 'scanMode' 'live'
                    Ensure-Prop $kkDep 'lastScannedAt' $nowKst
                    $depositLiveCount++
                }
            }
        } catch {}

        try {
            $kk26Plain = Strip-Html (Get-Utf8String 'https://www.kakaobank.com/products/26weeks')
            $kk26 = $depositData.savings | Where-Object { $_.id -eq 'kakaobank-26weeks' } | Select-Object -First 1
            if ($kk26) {
                $mBase = [regex]::Match($kk26Plain, '기본금리[^%]{0,20}연\s*([0-9]+\.[0-9]+)%')
                $mMax  = [regex]::Match($kk26Plain, '최고\s*연\s*([0-9]+\.[0-9]+)%')
                if ($mBase.Success -and $mMax.Success -and -not $DryRun) {
                    $rb = [double]$mBase.Groups[1].Value
                    $rm = [double]$mMax.Groups[1].Value
                    foreach ($term in @('6','12','24','36')) {
                        $kk26.rates.$term.base = $rb
                        $kk26.rates.$term.max  = $rm
                    }
                    Ensure-Prop $kk26 'scanMode' 'live'
                    Ensure-Prop $kk26 'lastScannedAt' $nowKst
                    $depositLiveCount++
                }
            }
        } catch {}

        try {
            $kbSavPlain = Strip-Html (Get-Utf8String 'https://www.kbanknow.com/ib20/mnu/FPMDPT050000')
            $kbSav = $depositData.savings | Where-Object { $_.id -eq 'kbank-free-saving' } | Select-Object -First 1
            if ($kbSav) {
                $mBase = [regex]::Match($kbSavPlain, '기본\s*연\s*([0-9]+\.[0-9]+)%')
                if ($mBase.Success -and -not $DryRun) {
                    $rb = [double]$mBase.Groups[1].Value
                    $kbSav.rates.'12'.base = $rb
                    $kbSav.rates.'12'.max  = $rb
                    Ensure-Prop $kbSav 'scanMode' 'live'
                    Ensure-Prop $kbSav 'lastScannedAt' $nowKst
                    $depositLiveCount++
                }
            }
        } catch {}

        try {
            $kkFreePlain = Strip-Html (Get-Utf8String 'https://www.kakaobank.com/products/savings')
            $kkFree = $depositData.savings | Where-Object { $_.id -eq 'kakaobank-free-saving' } | Select-Object -First 1
            if ($kkFree) {
                $m6  = [regex]::Match($kkFreePlain, '6개월\s*이상\s*12개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m12 = [regex]::Match($kkFreePlain, '12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m24 = [regex]::Match($kkFreePlain, '24개월\s*이상\s*36개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%')
                $m36 = [regex]::Match($kkFreePlain, '36개월\s*연\s*([0-9]+\.[0-9]+)%')
                if ($m12.Success -and -not $DryRun) {
                    if ($m6.Success)  { $r6  = [double]$m6.Groups[1].Value;  $kkFree.rates.'6'.base  = $r6;  $kkFree.rates.'6'.max  = [math]::Round($r6 + 0.2, 2) }
                    $r12 = [double]$m12.Groups[1].Value; $kkFree.rates.'12'.base = $r12; $kkFree.rates.'12'.max = [math]::Round($r12 + 0.2, 2)
                    if ($m24.Success) { $r24 = [double]$m24.Groups[1].Value; $kkFree.rates.'24'.base = $r24; $kkFree.rates.'24'.max = [math]::Round($r24 + 0.2, 2) }
                    if ($m36.Success) { $r36 = [double]$m36.Groups[1].Value; $kkFree.rates.'36'.base = $r36; $kkFree.rates.'36'.max = [math]::Round($r36 + 0.2, 2) }
                    Ensure-Prop $kkFree 'scanMode' 'live'
                    Ensure-Prop $kkFree 'lastScannedAt' $nowKst
                    $depositLiveCount++
                }
            }
        } catch {}

        try {
            $kkM1Plain = Strip-Html (Get-Utf8String 'https://www.kakaobank.com/products/m1savings')
            $kkM1 = $depositData.savings | Where-Object { $_.id -eq 'kakaobank-m1savings' } | Select-Object -First 1
            if ($kkM1) {
                $mMax  = [regex]::Match($kkM1Plain, '최고금리\s*연\s*([0-9]+\.[0-9]+)%')
                $mBase = [regex]::Match($kkM1Plain, '기본\s*연\s*([0-9]+\.[0-9]+)%')
                if ($mMax.Success -and $mBase.Success -and -not $DryRun) {
                    $rb = [double]$mBase.Groups[1].Value
                    $rm = [double]$mMax.Groups[1].Value
                    foreach ($term in @('6','12','24','36')) {
                        $kkM1.rates.$term.base = $rb
                        $kkM1.rates.$term.max  = $rm
                    }
                    Ensure-Prop $kkM1 'scanMode' 'live'
                    Ensure-Prop $kkM1 'lastScannedAt' $nowKst
                    $depositLiveCount++
                }
            }
        } catch {}

        if (-not $DryRun -and $depositLiveCount -gt 0) {
            $depositData.meta.updatedAt = $nowKst
        }
    }

    # E. 실시간 환율 스캔 (open.er-api.com -> 12개 통화 KRW 환산)
    if ($fxData) {
        try {
            $er = (Get-Utf8String 'https://open.er-api.com/v6/latest/USD') | ConvertFrom-Json
            if ($er.result -eq 'success' -and $er.rates.KRW) {
                $krwPerUsd = [double]$er.rates.KRW
                foreach ($cur in $fxData.currencies) {
                    $code = $cur.code
                    if ($er.rates.PSObject.Properties.Match($code).Count -gt 0) {
                        $ratePerUsd = [double]$er.rates.$code
                        if ($ratePerUsd -gt 0) {
                            $krwUnit = [math]::Round(($krwPerUsd / $ratePerUsd) * [double]$cur.unit, 2)
                            if (-not $DryRun) {
                                $cur.krwPerUnit = $krwUnit
                            }
                            $fxLiveCount++
                        }
                    }
                }
                if (-not $DryRun -and $fxLiveCount -gt 0) {
                    $fxData.meta.updatedAt = $nowKst
                    if ($er.time_last_update_utc) {
                        Ensure-Prop $fxData.meta 'sourceUpdatedUtc' $er.time_last_update_utc
                    }
                }
            }
        } catch {
            Write-Warning "실시간 환율 스캔 실패: $($_.Exception.Message)"
        }
    }
}

# 스키마 검증
$validCategories = @('internet_bank', 'tier1_bank', 'savings_bank', 'cma')
$validCycles     = @('daily', 'monthly', 'quarterly', 'yearly')
$seenIds = @{}
$errors = New-Object System.Collections.Generic.List[string]

foreach ($p in $data.products) {
    if ($seenIds.ContainsKey($p.id)) { $errors.Add("[$($p.id)] 중복 상품 ID") }
    $seenIds[$p.id] = $true
    if ($validCategories -notcontains $p.category) { $errors.Add("[$($p.id)] 잘못된 category: $($p.category)") }
    if ($validCycles -notcontains $p.payoutCycle)  { $errors.Add("[$($p.id)] 잘못된 payoutCycle: $($p.payoutCycle)") }

    foreach ($tierName in @('baseTiers', 'maxTiers')) {
        $tiers = $p.$tierName
        if (-not $tiers -or $tiers.Count -eq 0) { $errors.Add("[$($p.id)] $tierName 비어 있음"); continue }
        $prevMax = 0
        for ($i = 0; $i -lt $tiers.Count; $i++) {
            $t = $tiers[$i]
            if ($t.rate -lt 0 -or $t.rate -gt 20) { $errors.Add("[$($p.id)] $tierName[$i] 비정상 금리: $($t.rate)") }
            if ($null -ne $prevMax -and [double]$t.min -ne [double]$prevMax) {
                $errors.Add("[$($p.id)] $tierName[$i] 구간 불연속 (expected $prevMax, got $($t.min))")
            }
            $prevMax = $t.max
        }
    }
}

if ($errors.Count -gt 0) {
    Write-Error ("스키마 검증 실패:`n - " + ($errors -join "`n - "))
    exit 1
}

if (-not $DryRun) {
    if ($FetchLive) {
        if ($data.products | Where-Object { $_.PSObject.Properties['lastScannedAt'] -and $_.lastScannedAt -eq $nowKst }) {
            $data.meta.updatedAt = $nowKst
        }
        if ($livePromos.Count -gt 0) {
            Ensure-Prop $data.meta 'livePromos' $livePromos
        }
    }
    $outProductsJson = $data | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($productsPath, $outProductsJson + "`n", $utf8NoBom)

    $outEtfJson = if ($etfData) { $etfData | ConvertTo-Json -Depth 10 } else { 'null' }
    if ($etfData) {
        [System.IO.File]::WriteAllText($etfsPath, $outEtfJson + "`n", $utf8NoBom)
    }

    $outDepositJson = if ($depositData) { $depositData | ConvertTo-Json -Depth 10 } else { 'null' }
    if ($depositData) {
        [System.IO.File]::WriteAllText($depositsPath, $outDepositJson + "`n", $utf8NoBom)
    }

    $outFxJson = if ($fxData) { $fxData | ConvertTo-Json -Depth 10 } else { 'null' }
    if ($fxData) {
        [System.IO.File]::WriteAllText($fxPath, $outFxJson + "`n", $utf8NoBom)
    }

    $outDivJson = if ($dividendsData) { $dividendsData | ConvertTo-Json -Depth 10 } else { 'null' }
    if ($dividendsData) {
        [System.IO.File]::WriteAllText($dividendsPath, $outDivJson + "`n", $utf8NoBom)
    }

    $carInsPath = Join-Path $root 'data\car-insurance.json'
    $outCarInsJson = if (Test-Path $carInsPath) { [System.IO.File]::ReadAllText($carInsPath, [System.Text.Encoding]::UTF8).Trim() } else { 'null' }

    $statPath = Join-Path $root 'data\statutory-rates.json'
    $outStatJson = if (Test-Path $statPath) { [System.IO.File]::ReadAllText($statPath, [System.Text.Encoding]::UTF8).Trim() } else { 'null' }

    $banner = "// Auto-generated by scanner/scan_rates.ps1 — do not edit manually.`n// Enables zero-CORS file:// execution alongside fetch('data/*.json').`n"
    $bundleContent = $banner +
        "window.__PARKING_DATA__ = " + $outProductsJson.Trim() + ";`n" +
        "window.__PARKING_ETFS__ = " + $outEtfJson.Trim() + ";`n" +
        "window.__PARKING_DEPOSITS__ = " + $outDepositJson.Trim() + ";`n" +
        "window.__PARKING_FX__ = " + $outFxJson.Trim() + ";`n" +
        "window.__PARKING_DIVIDENDS__ = " + $outDivJson.Trim() + ";`n" +
        "window.__PARKING_CAR_INSURANCE__ = " + $outCarInsJson + ";`n" +
        "window.__PARKING_STATUTORY__ = " + $outStatJson + ";`n"
    [System.IO.File]::WriteAllText($bundlePath, $bundleContent, $utf8NoBom)
}

$report = [pscustomobject]@{
    scannedAt    = $nowKst
    productCount = $data.products.Count
    etfCount     = if ($etfData) { $etfData.etfs.Count } else { 0 }
    etfLiveCount = $etfScanCount
    fetchLive    = [bool]$FetchLive
    bankTargets  = $bankScanLogs
    livePromos   = $livePromos
    status       = 'ok'
}
[System.IO.File]::WriteAllText($reportPath, ($report | ConvertTo-Json -Depth 8), $utf8NoBom)

Write-Output "[OK] 파킹통장 $($data.products.Count)개 | 파킹ETF 실시간 ${etfScanCount}건 | 월배당ETF 실시간 ${divEtfLiveCount}건 | 미국ETF 실시간 ${usEtfLiveCount}건 | 예금·적금 실시간 ${depositLiveCount}건 | 환율 실시간 ${fxLiveCount}통화 -> data/products-bundle.js 생성 완료"
foreach ($b in $bankScanLogs) {
    Write-Output "  - [은행] $($b.name): $($b.status) ($($b.detail))"
}
if ($livePromos.Count -gt 0) {
    foreach ($pr in $livePromos) {
        Write-Output "  - [특판감지] $($pr.title) ($($pr.rateText))"
    }
}
