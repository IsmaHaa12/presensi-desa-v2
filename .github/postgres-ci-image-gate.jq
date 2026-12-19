def reviewed($policy; $result):
  $policy.image == $image and $today < $policy.expiresOn and (
    ($result.Type == "gobinary" and ($result.Target | endswith("usr/local/bin/gosu"))
     and .PkgName == "stdlib" and .InstalledVersion == "v1.24.6"
     and (.VulnerabilityID as $id | $policy.gosuStdlib | index($id) != null))
    or
    ($result.Type == "alpine" and .VulnerabilityID == $policy.busyboxAdvisory
     and .InstalledVersion == "1.38.0-r9"
     and (.PkgName as $package | $policy.busyboxPackages | index($package) != null))
  );

$review[0] as $policy |
reduce (
  .Results[] as $result | $result.Vulnerabilities[]? |
  select(.Severity == "HIGH" or .Severity == "CRITICAL") |
  {target: $result.Target, type: $result.Type, id: .VulnerabilityID, severity: .Severity,
   package: .PkgName, installed: .InstalledVersion, fixed: .FixedVersion,
   reviewed: reviewed($policy; $result)}
) as $finding ({reviewed: [], blocking: []};
  if $finding.reviewed then .reviewed += [$finding] else .blocking += [$finding] end
)
