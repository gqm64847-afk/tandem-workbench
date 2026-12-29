param([ValidateSet('protect','unprotect')] [string]$Action)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$inputStream=[Console]::OpenStandardInput()
$buffer=New-Object System.IO.MemoryStream
$inputStream.CopyTo($buffer)
$payload=$buffer.ToArray()
try {
  if ($Action -eq 'protect') {
    $out=[System.Security.Cryptography.ProtectedData]::Protect($payload,$null,'CurrentUser')
  } else {
    $out=[System.Security.Cryptography.ProtectedData]::Unprotect($payload,$null,'CurrentUser')
  }
  $stdout=[Console]::OpenStandardOutput()
  $stdout.Write($out,0,$out.Length)
  $stdout.Flush()
} finally {
  [Array]::Clear($payload,0,$payload.Length)
  $buffer.Dispose()
}
