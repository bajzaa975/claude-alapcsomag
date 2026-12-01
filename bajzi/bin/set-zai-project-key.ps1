# Store a per-project Z.ai key: powershell -File set-zai-project-key.ps1 NAME
# The key is typed with hidden input and goes only to ~\.claude\zai-keys\NAME.key (current user only).
# It is never echoed, logged or passed as an argument. Exit 2 = bad name or key (nothing written), 1 = failure.
param([string]$Name)
$ErrorActionPreference = 'Stop'
if (-not $Name -or $Name -cnotmatch '^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}\z' -or $Name -cmatch '[A-Za-z0-9]{20,}\.[A-Za-z0-9]{10,}' -or $Name -ceq 'shared') {
    [Console]::Error.WriteLine('set-zai-project-key: usage: set-zai-project-key.ps1 NAME  (name: letters, digits, . _ -, 1-40 characters, not starting with a dot, not key-shaped, not a reserved word)')
    exit 2
}
$dir = Join-Path $HOME '.claude\zai-keys'
$dest = Join-Path $dir "$Name.key"
# Windows PowerShell 5.1 has no safe overwriting move, so a stored key is never replaced: the owner deletes it first
if (Test-Path -LiteralPath $dest) {
    [Console]::Error.WriteLine("set-zai-project-key: a key for $Name is already stored; delete ~\.claude\zai-keys\$Name.key first, then run again")
    exit 2
}
$bstr = [IntPtr]::Zero
try {
    $secure = Read-Host -Prompt "Z.ai key for $Name (input hidden)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
} catch {
    [Console]::Error.WriteLine('set-zai-project-key: failed at step: read key')
    exit 1
} finally {
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
if ($key -cnotmatch '^[\x21-\x7E]{20,256}\z') {
    $key = $null
    [Console]::Error.WriteLine('set-zai-project-key: key must be printable ASCII without spaces, 20-256 characters; nothing written')
    exit 2
}
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$script:tmp = $null
function Fail([string]$step) {
    if ($script:tmp -and (Test-Path -LiteralPath $script:tmp)) { Remove-Item -LiteralPath $script:tmp -Force -ErrorAction SilentlyContinue }
    [Console]::Error.WriteLine("set-zai-project-key: failed at step: $step")
    exit 1
}
function Lock([string]$path, $sec) {
    $sec.SetAccessRuleProtection($true, $false)
    $inherit = if ($sec -is [Security.AccessControl.DirectorySecurity]) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($me, 'FullControl', $inherit, 'None', 'Allow')))
    Set-Acl -LiteralPath $path -AclObject $sec
}
function Locked([string]$path) {
    $acl = Get-Acl -LiteralPath $path
    $rules = @($acl.Access)
    return ($acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].AccessControlType -eq 'Allow' -and
        $rules[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $me.Value)
}
try { New-Item -ItemType Directory -Force -Path $dir | Out-Null } catch { Fail 'create directory' }
try { Lock $dir (New-Object Security.AccessControl.DirectorySecurity) } catch { Fail 'set directory ACL' }
try { if (-not (Locked $dir)) { Fail 'verify directory ACL' } } catch { Fail 'verify directory ACL' }
$script:tmp = Join-Path $dir ('.' + $Name + '.' + [Guid]::NewGuid().ToString('N') + '.tmp')
try { [IO.File]::WriteAllBytes($script:tmp, [byte[]]@()) } catch { Fail 'create temp file' }
try { Lock $script:tmp (New-Object Security.AccessControl.FileSecurity) } catch { Fail 'set temp file ACL' }
try { if (-not (Locked $script:tmp)) { Fail 'verify temp file ACL' } } catch { Fail 'verify temp file ACL' }
try { [IO.File]::WriteAllText($script:tmp, $key, (New-Object Text.ASCIIEncoding)) } catch { Fail 'write temp file' }
$key = $null
try { [IO.File]::Move($script:tmp, $dest) } catch { Fail 'rename' }
# re-lock the destination after the move, then verify
try { Lock $dest (New-Object Security.AccessControl.FileSecurity) } catch { Fail 'set key file ACL' }
try { if (-not (Locked $dest)) { Fail 'verify key file ACL' } } catch { Fail 'verify key file ACL' }
[Console]::Out.WriteLine("stored key for $Name")
[Console]::Out.WriteLine("next: in that project folder, run 'worker --status'; it shows 'found (key: $Name)'.")
[Console]::Out.WriteLine("undo: delete ~\.claude\zai-keys\$Name.key and the shared key resumes.")
