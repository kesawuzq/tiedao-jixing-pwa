# 一键发布《铁道纪行》PWA 到 GitHub Pages（无需 Cloudflare / 无需 workflow 权限）
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $RepoRoot

Write-Host "=== 1/3 推送 main 分支 ==="
git push origin main
if ($LASTEXITCODE -ne 0) { throw "推送 main 失败" }

Write-Host "=== 2/3 提取 public/ 目录到 gh-pages 分支 ==="
$tmpBranch = "gh-pages-deploy"
git show-ref --verify --quiet "refs/heads/$tmpBranch"
if ($LASTEXITCODE -eq 0) {
    git branch -D $tmpBranch | Out-Null
}
git subtree split --prefix=public -b $tmpBranch
if ($LASTEXITCODE -ne 0) { throw "git subtree split 失败" }

Write-Host "=== 3/3 推送 gh-pages 分支上线 ==="
git push --force origin "${tmpBranch}:gh-pages"
if ($LASTEXITCODE -ne 0) { throw "推送 gh-pages 失败" }
git branch -D $tmpBranch | Out-Null

Write-Host "[OK] 发布完成！约 30-60 秒后生效：https://kesawuzq.github.io/tiedao-jixing-pwa/"
