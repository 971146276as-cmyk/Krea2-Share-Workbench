param([string]$ComfyRoot, [ValidateSet('AMD','NVIDIA')][string]$GPU, [switch]$Inpaint)
$ErrorActionPreference='Stop'
if(!$ComfyRoot){ $ComfyRoot=Read-Host 'Enter ComfyUI root (contains main.py and models)' }
$ComfyRoot=$ComfyRoot.Trim('"')
if(!(Test-Path -LiteralPath (Join-Path $ComfyRoot 'main.py')) -and (Test-Path -LiteralPath (Join-Path $ComfyRoot 'ComfyUI\main.py'))){$ComfyRoot=Join-Path $ComfyRoot 'ComfyUI'}
$root=(Resolve-Path -LiteralPath $ComfyRoot).Path
if(!(Test-Path -LiteralPath (Join-Path $root 'main.py')) -or !(Test-Path -LiteralPath (Join-Path $root 'models'))){throw 'Not a ComfyUI directory.'}
if(!$GPU){$GPU=Read-Host 'GPU profile: AMD or NVIDIA'}
if($GPU -notin @('AMD','NVIDIA')){throw 'Choose AMD or NVIDIA.'}
if(!$Inpaint){$Inpaint=(Read-Host 'Install optional hand-repair node (Y/N)') -eq 'Y'}
if(!(Get-Command git -ErrorAction SilentlyContinue)){throw 'Install Git from https://git-scm.com/download/win first.'}
$nodes=Join-Path $root 'custom_nodes'
if(!(Test-Path -LiteralPath $nodes)){New-Item -ItemType Directory -Path $nodes|Out-Null}
$nodes=(Resolve-Path -LiteralPath $nodes).Path
$entries=@()
if($GPU -eq 'AMD'){$entries+=@{name='XB_ToolBox';url='https://github.com/wjluoxiao/XB_ToolBox.git';commit='a3af3bb89e8049fdf5a27200b741f2a243d5bbd9'}}
if($Inpaint){$entries+=@{name='ComfyUI-Inpaint-CropAndStitch';url='https://github.com/lquesada/ComfyUI-Inpaint-CropAndStitch.git';commit='6005efc02f7745649118edd89cdd084c2b9bd3ae'}}
if(!$entries.Count){Write-Host 'No additional nodes required for the NVIDIA native compatible workflow.';exit 0}
$entries|ForEach-Object{Write-Host "$($_.name) $($_.url) $($_.commit)"}
if((Read-Host 'Download these public Git repositories into the selected custom_nodes? Y/N') -ne 'Y'){exit 0}
foreach($e in $entries){
 $target=Join-Path $nodes $e.name
 if(Test-Path -LiteralPath $target){Write-Host "Existing directory kept: $target. Check its version manually.";continue}
 # Git clones into a unique staging directory; failures leave it for inspection and never delete existing files.
 $stage=Join-Path $nodes ('.krea2-node-stage-'+[guid]::NewGuid().ToString('N'))
 if(![IO.Path]::GetFullPath($stage).StartsWith($nodes.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Path outside custom_nodes.'}
 & git clone --no-checkout -- $e.url $stage
 if($LASTEXITCODE){throw "Clone failed; inspect $stage"}
 & git -C $stage checkout --detach $e.commit
 if($LASTEXITCODE){throw "Pinned checkout failed; inspect $stage"}
 $actual=(& git -C $stage rev-parse HEAD).Trim()
 if($actual -ne $e.commit){throw 'Git commit mismatch'}
 if(Test-Path -LiteralPath $target){throw 'Target appeared; no overwrite.'}
 Move-Item -LiteralPath $stage -Destination $target
 Write-Host "Installed source: $($e.name) $actual"
}
Write-Host 'Source installed. Follow each upstream README to install Python dependencies in YOUR ComfyUI Python environment, then restart ComfyUI. This script does not run third-party Python.'
